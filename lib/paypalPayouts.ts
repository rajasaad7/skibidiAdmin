// PayPal Payouts API client (server only).
//
// Sends money from the Linkwatcher PayPal business account to a PayPal email.
// Docs: https://developer.paypal.com/docs/api/payments.payouts-batch/v1/
//
// Env:
//   PAYPAL_ENV                                         'live' (default) or 'sandbox'
//   PAYPAL_PAYOUT_CLIENT_ID / PAYPAL_PAYOUT_CLIENT_SECRET      live REST app with Payouts enabled
//   PAYPAL_SANDBOX_CLIENT_ID / PAYPAL_SANDBOX_CLIENT_SECRET    sandbox app, used only when PAYPAL_ENV=sandbox
//   PAYPAL_PAYOUT_WEBHOOK_ID                           id of the webhook subscription (same environment)

export const paypalIsSandbox = () => process.env.PAYPAL_ENV === 'sandbox';

// Sandbox and live never mix: the environment picks BOTH the host and the key pair.
const apiBase = () => (paypalIsSandbox() ? 'https://api-m.sandbox.paypal.com' : 'https://api-m.paypal.com');
const credentials = () =>
  paypalIsSandbox()
    ? { clientId: process.env.PAYPAL_SANDBOX_CLIENT_ID || '', secret: process.env.PAYPAL_SANDBOX_CLIENT_SECRET || '' }
    : { clientId: process.env.PAYPAL_PAYOUT_CLIENT_ID || '', secret: process.env.PAYPAL_PAYOUT_CLIENT_SECRET || '' };

export function paypalConfigured(): boolean {
  const { clientId, secret } = credentials();
  return Boolean(clientId && secret);
}

export interface PaypalPayoutItem {
  payout_item_id?: string;
  transaction_id?: string;
  transaction_status?: string;
  payout_item_fee?: { currency?: string; value?: string };
  payout_batch_id?: string;
  payout_item?: { receiver?: string; amount?: { currency?: string; value?: string }; sender_item_id?: string };
  time_processed?: string;
  errors?: { name?: string; message?: string } | null;
  [key: string]: any;
}

export interface PaypalPayoutBatch {
  batch_header?: {
    payout_batch_id?: string;
    batch_status?: string;
    sender_batch_header?: { sender_batch_id?: string };
    amount?: { currency?: string; value?: string };
    fees?: { currency?: string; value?: string };
    time_completed?: string;
  };
  items?: PaypalPayoutItem[];
  [key: string]: any;
}

/**
 *   ok        2xx, `data` is the parsed body
 *   rejected  PayPal answered with an error: `name`, `message`, `details`
 *   unknown   no usable answer (timeout, network, 5xx on a write): the request MAY have been processed
 */
export type PaypalResult<T> =
  | { kind: 'ok'; status: number; data: T }
  | { kind: 'rejected'; status: number; name: string; message: string; details: any[]; debugId?: string }
  | { kind: 'unknown'; reason: string };

let cachedToken: { token: string; expiresAt: number; env: string } | null = null;

async function fetchWithTimeout(url: string, init: RequestInit, timeoutMs: number): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal, cache: 'no-store' });
  } finally {
    clearTimeout(timer);
  }
}

async function getToken(timeoutMs = 4000): Promise<PaypalResult<string>> {
  const env = paypalIsSandbox() ? 'sandbox' : 'live';
  if (cachedToken && cachedToken.env === env && cachedToken.expiresAt - Date.now() > 60_000) {
    return { kind: 'ok', status: 200, data: cachedToken.token };
  }
  const { clientId, secret } = credentials();
  try {
    const res = await fetchWithTimeout(
      `${apiBase()}/v1/oauth2/token`,
      {
        method: 'POST',
        headers: {
          Authorization: `Basic ${Buffer.from(`${clientId}:${secret}`).toString('base64')}`,
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: 'grant_type=client_credentials',
      },
      timeoutMs
    );
    const body: any = await res.json().catch(() => null);
    if (!res.ok || !body?.access_token) {
      return {
        kind: 'rejected',
        status: res.status,
        name: body?.error || 'LOGIN_FAILED',
        message: body?.error_description || 'PayPal login failed',
        details: [],
      };
    }
    cachedToken = { token: body.access_token, expiresAt: Date.now() + Number(body.expires_in || 600) * 1000, env };
    return { kind: 'ok', status: res.status, data: body.access_token };
  } catch (err: any) {
    return { kind: 'unknown', reason: err?.name === 'AbortError' ? 'login timed out' : `login failed: ${err?.message || err}` };
  }
}

async function request<T>(method: 'GET' | 'POST', path: string, body: any, timeoutMs: number, rawBody?: string): Promise<PaypalResult<T>> {
  const auth = await getToken();
  // A login problem happens BEFORE the real request: nothing was sent.
  if (auth.kind === 'unknown') {
    return { kind: 'rejected', status: 0, name: 'LOGIN_UNREACHABLE', message: `Could not reach PayPal to log in (${auth.reason}).`, details: [] };
  }
  if (auth.kind === 'rejected') return auth;

  try {
    const res = await fetchWithTimeout(
      `${apiBase()}${path}`,
      {
        method,
        headers: { Authorization: `Bearer ${auth.data}`, 'Content-Type': 'application/json' },
        body: rawBody !== undefined ? rawBody : body === undefined || body === null ? undefined : JSON.stringify(body),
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
    if (method === 'POST' && res.status >= 500) return { kind: 'unknown', reason: `PayPal answered HTTP ${res.status}` };
    return {
      kind: 'rejected',
      status: res.status,
      name: parsed?.name || parsed?.error || `HTTP_${res.status}`,
      message: parsed?.message || parsed?.error_description || `PayPal answered HTTP ${res.status}`,
      details: Array.isArray(parsed?.details) ? parsed.details : [],
      debugId: parsed?.debug_id,
    };
  } catch (err: any) {
    return { kind: 'unknown', reason: err?.name === 'AbortError' ? 'request timed out' : `network error: ${err?.message || err}` };
  }
}

/**
 * Create a payout of ONE item. `senderBatchId` is the idempotency key: PayPal
 * refuses a second batch with the same id (HTTP 400, with a link to the first).
 */
export async function createPayout(
  input: { senderBatchId: string; receiverEmail: string; amountUsd: number; note: string; emailSubject: string; emailMessage: string },
  timeoutMs = 7000
) {
  return request<PaypalPayoutBatch>(
    'POST',
    '/v1/payments/payouts',
    {
      sender_batch_header: {
        sender_batch_id: input.senderBatchId,
        email_subject: input.emailSubject,
        email_message: input.emailMessage,
      },
      items: [
        {
          recipient_type: 'EMAIL',
          amount: { value: input.amountUsd.toFixed(2), currency: 'USD' },
          receiver: input.receiverEmail,
          note: input.note,
          sender_item_id: input.senderBatchId,
        },
      ],
    },
    timeoutMs
  );
}

/**
 * When PayPal rejects a create because the sender_batch_id was already used,
 * the error links to the batch that exists. Returns that batch id, else null.
 */
export function existingBatchIdFromDuplicate(res: Extract<PaypalResult<any>, { kind: 'rejected' }>): string | null {
  for (const d of res.details || []) {
    const issue = String(d?.issue || '');
    if (String(d?.field || '').toUpperCase() !== 'SENDER_BATCH_ID' && !/already exists/i.test(issue)) continue;
    for (const l of d?.link || d?.links || []) {
      const m = /\/v1\/payments\/payouts\/([A-Z0-9]+)(?:$|[/?])/i.exec(String(l?.href || ''));
      if (m) return m[1];
    }
  }
  return null;
}

export async function getPayoutBatch(batchId: string, timeoutMs = 5000) {
  return request<PaypalPayoutBatch>('GET', `/v1/payments/payouts/${encodeURIComponent(batchId)}`, undefined, timeoutMs);
}

/** Cancel an UNCLAIMED item: the money returns to the sender, the item becomes RETURNED. */
export async function cancelUnclaimedItem(itemId: string, timeoutMs = 7000) {
  return request<PaypalPayoutItem>('POST', `/v1/payments/payouts-item/${encodeURIComponent(itemId)}/cancel`, undefined, timeoutMs);
}

/**
 * Verify a webhook with PayPal's verify-webhook-signature API. The received
 * body is passed through byte for byte. Fails closed on any missing piece.
 */
export async function verifyPaypalWebhook(headers: Headers, rawBody: string): Promise<boolean> {
  const webhookId = process.env.PAYPAL_PAYOUT_WEBHOOK_ID;
  if (!webhookId || !paypalConfigured()) return false;
  const fields = {
    transmission_id: headers.get('paypal-transmission-id'),
    transmission_time: headers.get('paypal-transmission-time'),
    cert_url: headers.get('paypal-cert-url'),
    auth_algo: headers.get('paypal-auth-algo'),
    transmission_sig: headers.get('paypal-transmission-sig'),
  };
  if (Object.values(fields).some((v) => !v)) return false;
  // The signing certificate must come from PayPal.
  try {
    const host = new URL(String(fields.cert_url)).hostname.toLowerCase();
    if (!(host === 'paypal.com' || host.endsWith('.paypal.com'))) return false;
    JSON.parse(rawBody);
  } catch {
    return false;
  }
  const head = JSON.stringify({ ...fields, webhook_id: webhookId });
  const body = `${head.slice(0, -1)},"webhook_event":${rawBody}}`;
  const res = await request<{ verification_status?: string }>('POST', '/v1/notifications/verify-webhook-signature', undefined, 6000, body);
  return res.kind === 'ok' && res.data?.verification_status === 'SUCCESS';
}
