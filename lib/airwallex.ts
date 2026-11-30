// Airwallex Payouts API client (server only).
//
// Only what the automated publisher payout needs: login, wallet balance,
// create / get / find a transfer, and webhook signature verification.
// Docs: https://www.airwallex.com/docs/api/payouts/transfers
//
// Env:
//   AIRWALLEX_ENV                            'production' (default) or 'sandbox'
//   AIRWALLEX_CLIENT_ID / AIRWALLEX_API_KEY  production scoped key (Transfers write, Beneficiaries write, Balances read)
//   AIRWALLEX_SANDBOX_CLIENT_ID / AIRWALLEX_SANDBOX_API_KEY  sandbox key, used only when AIRWALLEX_ENV=sandbox
//   AIRWALLEX_WEBHOOK_SECRET                 secret of the webhook subscription (of the same environment)

import crypto from 'crypto';

export const airwallexIsSandbox = () => process.env.AIRWALLEX_ENV === 'sandbox';

// Sandbox and production never mix: the environment picks BOTH the host and the key pair.
const apiBase = () => (airwallexIsSandbox() ? 'https://api.sandbox.airwallex.com' : 'https://api.airwallex.com');
const credentials = () =>
  airwallexIsSandbox()
    ? { clientId: process.env.AIRWALLEX_SANDBOX_CLIENT_ID || '', apiKey: process.env.AIRWALLEX_SANDBOX_API_KEY || '' }
    : { clientId: process.env.AIRWALLEX_CLIENT_ID || '', apiKey: process.env.AIRWALLEX_API_KEY || '' };

// Pinned so the request / response contract does not depend on the version
// stored on the Airwallex account. 2026-06-30+ reports failures as a `failure` object.
const API_VERSION = '2026-08-21';

export function airwallexConfigured(): boolean {
  const { clientId, apiKey } = credentials();
  return Boolean(clientId && apiKey);
}

export interface AirwallexTransfer {
  id: string;
  request_id?: string;
  short_reference_id?: string;
  status: string;
  source_amount?: number;
  source_currency?: string;
  transfer_amount?: number;
  transfer_currency?: string;
  amount_payer_pays?: number;
  amount_beneficiary_receives?: number;
  fee_amount?: number;
  fee_currency?: string;
  fee_paid_by?: string;
  transfer_method?: string;
  transfer_date?: string;
  dispatch_date?: string;
  conversion?: { currency_pair?: string; rate?: number } | null;
  funding?: { status?: string; failure_reason?: string; failure_details?: any } | null;
  failure?: { code?: string; message?: string; details?: any } | null;
  failure_reason?: string | null; // API versions before 2026-06-30
  failure_type?: string | null;
  created_at?: string;
  updated_at?: string;
  [key: string]: any;
}

/**
 * Result of one API call.
 *   ok        2xx, `data` is the parsed body
 *   rejected  Airwallex answered with an error (4xx / 5xx): `code`, `message`, `details`
 *   unknown   no usable answer (timeout, network error): the request MAY have been processed
 */
export type AirwallexResult<T> =
  | { kind: 'ok'; status: number; data: T }
  | { kind: 'rejected'; status: number; code: string; message: string; source?: string; details?: any }
  | { kind: 'unknown'; reason: string };

let cachedToken: { token: string; expiresAt: number } | null = null;

async function fetchWithTimeout(url: string, init: RequestInit, timeoutMs: number): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal, cache: 'no-store' });
  } finally {
    clearTimeout(timer);
  }
}

async function getToken(timeoutMs = 4000): Promise<AirwallexResult<string>> {
  if (cachedToken && cachedToken.expiresAt - Date.now() > 60_000) {
    return { kind: 'ok', status: 200, data: cachedToken.token };
  }
  try {
    const res = await fetchWithTimeout(
      `${apiBase()}/api/v1/authentication/login`,
      {
        method: 'POST',
        headers: {
          'x-client-id': credentials().clientId,
          'x-api-key': credentials().apiKey,
          'Content-Type': 'application/json',
        },
      },
      timeoutMs
    );
    const body: any = await res.json().catch(() => null);
    if (!res.ok || !body?.token) {
      return {
        kind: 'rejected',
        status: res.status,
        code: body?.code || 'login_failed',
        message: body?.message || 'Airwallex login failed',
        details: body?.details,
      };
    }
    const expiresAt = Date.parse(body.expires_at || '') || Date.now() + 25 * 60_000;
    cachedToken = { token: body.token, expiresAt };
    return { kind: 'ok', status: res.status, data: body.token };
  } catch (err: any) {
    return { kind: 'unknown', reason: err?.name === 'AbortError' ? 'login timed out' : `login failed: ${err?.message || err}` };
  }
}

async function request<T>(
  method: 'GET' | 'POST',
  path: string,
  body: any,
  timeoutMs: number
): Promise<AirwallexResult<T>> {
  const auth = await getToken();
  // A login problem happens BEFORE the real request: nothing was sent, so it is a clean rejection.
  if (auth.kind === 'unknown') {
    return { kind: 'rejected', status: 0, code: 'login_unreachable', message: `Could not reach Airwallex to log in (${auth.reason}).` };
  }
  if (auth.kind === 'rejected') return auth;

  try {
    const res = await fetchWithTimeout(
      `${apiBase()}${path}`,
      {
        method,
        headers: {
          Authorization: `Bearer ${auth.data}`,
          'Content-Type': 'application/json',
          'x-api-version': API_VERSION,
        },
        body: body === undefined || body === null ? undefined : JSON.stringify(body),
      },
      timeoutMs
    );
    const text = await res.text();
    let parsed: any = null;
    try {
      parsed = text ? JSON.parse(text) : null;
    } catch {
      parsed = null;
    }
    if (res.ok) return { kind: 'ok', status: res.status, data: parsed as T };
    if (res.status === 401) cachedToken = null;
    // A 5xx on a write may or may not have been applied.
    if (method === 'POST' && res.status >= 500) {
      return { kind: 'unknown', reason: `Airwallex answered HTTP ${res.status}` };
    }
    return {
      kind: 'rejected',
      status: res.status,
      code: parsed?.code || `http_${res.status}`,
      message: parsed?.message || `Airwallex answered HTTP ${res.status}`,
      source: parsed?.source,
      details: parsed?.details,
    };
  } catch (err: any) {
    return { kind: 'unknown', reason: err?.name === 'AbortError' ? 'request timed out' : `network error: ${err?.message || err}` };
  }
}

/** Available balance of one wallet currency, or null when the wallet has no such currency. */
export async function getAvailableBalance(currency: string, timeoutMs = 4000): Promise<AirwallexResult<number | null>> {
  const res = await request<any[]>('GET', '/api/v1/balances/current', undefined, timeoutMs);
  if (res.kind !== 'ok') return res;
  const row = (Array.isArray(res.data) ? res.data : []).find((b) => b?.currency === currency);
  return { kind: 'ok', status: res.status, data: row ? Number(row.available_amount) : null };
}

export async function createTransfer(payload: Record<string, any>, timeoutMs = 7000) {
  return request<AirwallexTransfer>('POST', '/api/v1/transfers/create', payload, timeoutMs);
}

/** Checks a create payload without creating anything. */
export async function validateTransfer(payload: Record<string, any>, timeoutMs = 7000) {
  return request<any>('POST', '/api/v1/transfers/validate', payload, timeoutMs);
}

export async function getTransfer(id: string, timeoutMs = 5000) {
  return request<AirwallexTransfer>('GET', `/api/v1/transfers/${encodeURIComponent(id)}`, undefined, timeoutMs);
}

/**
 * Find the transfer created with a given request id (used when a create call
 * gave no usable answer). `data` is null when Airwallex has no such transfer.
 */
export async function findTransferByRequestId(requestId: string, timeoutMs = 5000): Promise<AirwallexResult<AirwallexTransfer | null>> {
  const res = await request<{ items?: AirwallexTransfer[] }>(
    'GET',
    `/api/v1/transfers?request_id=${encodeURIComponent(requestId)}&page=0&page_size=5`,
    undefined,
    timeoutMs
  );
  if (res.kind !== 'ok') return res;
  const match = (res.data?.items || []).find((t) => t?.request_id === requestId) || null;
  return { kind: 'ok', status: res.status, data: match };
}

/** Request for information raised by Airwallex compliance. Needs the RFI read scope. */
/** SANDBOX ONLY: push a transfer to its next status (used by the test suite). */
export async function simulateTransferTransition(id: string, nextStatus: string, failureType?: string) {
  if (!airwallexIsSandbox()) throw new Error('simulateTransferTransition is sandbox only');
  return request<any>(
    'POST',
    `/api/v1/simulation/transfers/${encodeURIComponent(id)}/transition`,
    { next_status: nextStatus, ...(failureType ? { failure_type: failureType } : {}) },
    10000
  );
}

export async function getRfi(id: string, timeoutMs = 5000) {
  return request<any>('GET', `/api/v1/rfis/${encodeURIComponent(id)}`, undefined, timeoutMs);
}

export async function listOpenTransactionRfis(timeoutMs = 5000) {
  return request<any>('GET', '/api/v1/rfis?statuses=ACTION_REQUIRED&types=TRANSACTION', undefined, timeoutMs);
}

/**
 * Verify a webhook: x-signature = hex HMAC-SHA256(secret, x-timestamp + raw body).
 * Fails closed when the secret is not configured.
 */
export function verifyWebhookSignature(rawBody: string, timestamp: string | null, signature: string | null): boolean {
  const secret = process.env.AIRWALLEX_WEBHOOK_SECRET;
  if (!secret || !timestamp || !signature) return false;
  const expected = crypto.createHmac('sha256', secret).update(timestamp + rawBody).digest('hex');
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(signature.trim().toLowerCase(), 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

/** Failure code + message from either the current `failure` object or the legacy string. */
export function transferFailure(t: AirwallexTransfer): { code: string | null; message: string | null; reasons: string[] } {
  if (t.failure && (t.failure.code || t.failure.message)) {
    const reasons = Array.isArray(t.failure.details?.reason_codes) ? t.failure.details.reason_codes.map(String) : [];
    return { code: t.failure.code ? String(t.failure.code) : null, message: t.failure.message || null, reasons };
  }
  if (t.failure_reason) {
    const m = /^(\d{5})\s*:\s*(.*)$/.exec(t.failure_reason);
    return { code: m ? m[1] : null, message: m ? m[2] : t.failure_reason, reasons: t.failure_type ? [String(t.failure_type)] : [] };
  }
  const funding = t.funding?.failure_reason || t.funding?.failure_details?.message;
  if (funding) return { code: null, message: String(funding), reasons: [] };
  return { code: null, message: null, reasons: [] };
}
