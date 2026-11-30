// Automated publisher payouts through Airwallex.
//
// Lifecycle (publisher_payouts.status stays the existing 4 values):
//   pending     hold period, nothing is ever sent
//   processing  admin pressed "Start processing": the transfer is created here.
//               `gatewayReview` is set whenever the admin has to look at it.
//   completed   Airwallex reported the transfer PAID (webhook or status check)
//   failed      admin rejected the payout (refund to the publisher balance)
//
// Money-safety rules this file enforces:
//   1. Airwallex is called only from startAutomaticPayout, only after an atomic
//      DB claim (pending -> processing, or a retry lock on gatewayAttempt).
//   2. Every attempt carries a request id Airwallex refuses to process twice
//      (7-day window). A new id is used only after the previous attempt is
//      proven dead (rejected before creation, or FAILED / CANCELLED).
//   3. An unclear answer (timeout, 5xx) never becomes "not sent" without asking
//      Airwallex for that request id again.
//   4. Webhooks are never trusted for state: the transfer is re-read from the
//      API and that answer is applied. Applying the same state twice is a no-op.

import { supabase } from '@/lib/supabase';
import {
  airwallexConfigured,
  airwallexIsSandbox,
  createTransfer,
  findTransferByRequestId,
  getAvailableBalance,
  getRfi,
  getTransfer,
  listOpenTransactionRfis,
  transferFailure,
  type AirwallexResult,
  type AirwallexTransfer,
} from '@/lib/airwallex';
import { paypalAutomationEnabled, startPaypalPayout, syncPaypalPayout } from '@/lib/paypalGateway';
import { paypalIsSandbox } from '@/lib/paypalPayouts';

export const GATEWAY = 'airwallex';
export const PAYPAL_GATEWAY = 'paypal';

// Our own markers for attempts that have no Airwallex transfer (yet).
export const STATUS_NOT_SENT = 'NOT_SENT'; // nothing exists at Airwallex for this attempt
export const STATUS_SENDING = 'SENDING'; // claim written, create call in flight
export const STATUS_UNKNOWN = 'UNKNOWN'; // create call gave no usable answer

const DEAD_STATUSES = new Set(['FAILED', 'CANCELLED']);
const PAID_STATUS = 'PAID';

// PayPal payout states in which the money is not (or no longer) with the
// recipient and never will be: the payout is unpaid and safe to retry or pay by hand.
export const PAYPAL_DEAD_STATUSES = new Set(['FAILED', 'RETURNED', 'REFUNDED', 'REVERSED', 'BLOCKED', 'BATCH_DENIED', 'BATCH_CANCELED']);
export const PAYPAL_PAID_STATUS = 'SUCCESS';

/** Statuses of this payout's provider that mean "nothing is, or will be, paid by this attempt". */
export function gatewayIsDead(payout: any): boolean {
  const s = payout?.gatewayStatus;
  if (!s) return false;
  if (s === STATUS_NOT_SENT) return true;
  return payout.gatewayProvider === PAYPAL_GATEWAY ? PAYPAL_DEAD_STATUSES.has(s) : DEAD_STATUSES.has(s);
}
const APPROVAL_STATUSES = new Set(['IN_APPROVAL', 'APPROVAL_RECALLED', 'APPROVAL_REJECTED', 'APPROVAL_BLOCKED']);

// How long an unanswered create call is given before "Airwallex has no such
// transfer" is believed. The call itself times out after a few seconds.
const UNKNOWN_SETTLE_MS = 10 * 60 * 1000;

export interface GatewayReview {
  code: string;
  title: string;
  message: string;
  details: string[];
  /** The admin may pay by hand and complete the payout (no transfer can still pay out). */
  manualAllowed: boolean;
  /** "Retry automatic payout" is offered. */
  canRetry: boolean;
  /** PayPal only: the payout is unclaimed and can be cancelled (money returns to our PayPal). */
  canCancel?: boolean;
  at: string;
}

export function payoutsAutomationEnabled(): boolean {
  return process.env.AIRWALLEX_PAYOUTS_ENABLED === 'true' && airwallexConfigured();
}

export const numEnv = (name: string, fallback: number) => {
  const v = Number(process.env[name]);
  return Number.isFinite(v) && v > 0 ? v : fallback;
};
const maxPayoutUsd = () => numEnv('AIRWALLEX_MAX_PAYOUT_USD', 1500);
const dailyLimitUsd = () => numEnv('AIRWALLEX_DAILY_LIMIT_USD', 5000);

export const nowIso = () => new Date().toISOString();
export const round2 = (n: number) => Math.round(n * 100) / 100;
export const usd = (n: number) => `$${round2(n).toFixed(2)}`;

/**
 * True while a transfer for this payout could still reach the publisher, so
 * paying by hand or refunding the payout would risk paying twice.
 */
export function transferMayStillPay(payout: any): boolean {
  if (!payout || (payout.gatewayProvider !== GATEWAY && payout.gatewayProvider !== PAYPAL_GATEWAY)) return false;
  const s = payout.gatewayStatus;
  if (!s || s === STATUS_NOT_SENT) return false;
  if (s === STATUS_SENDING || s === STATUS_UNKNOWN) return true;
  if (gatewayIsDead(payout)) return false;
  // PAID on a payout that is not completed yet still means money left the wallet.
  return true;
}

async function logEvent(
  payoutId: string | null,
  source: 'admin' | 'api' | 'webhook' | 'sync',
  eventName: string,
  gatewayStatus: string | null,
  detail: Record<string, any> = {},
  eventId: string | null = null,
  provider: string = GATEWAY
) {
  try {
    await supabase.from('payout_gateway_events').insert({
      payoutId,
      provider,
      source,
      eventId,
      eventName,
      gatewayStatus,
      detail,
    });
  } catch (err) {
    console.error('[payout gateway] event log failed:', err);
  }
}

// ---------------------------------------------------------------------------
// Pre-flight (no Airwallex write is made here)
// ---------------------------------------------------------------------------

const COUNTRY_NAME_TO_CODE: Record<string, string> = {
  pakistan: 'PK',
  india: 'IN',
  'united states': 'US',
  'united states of america': 'US',
  usa: 'US',
  'united kingdom': 'GB',
  uk: 'GB',
  'united arab emirates': 'AE',
  uae: 'AE',
  bangladesh: 'BD',
  canada: 'CA',
  australia: 'AU',
  germany: 'DE',
  france: 'FR',
  'saudi arabia': 'SA',
  turkey: 'TR',
  indonesia: 'ID',
  philippines: 'PH',
  nigeria: 'NG',
  'sri lanka': 'LK',
  nepal: 'NP',
};

function toCountryCode(value: unknown): string | null {
  const raw = String(value || '').trim();
  if (!raw) return null;
  if (/^[A-Za-z]{2}$/.test(raw)) return raw.toUpperCase();
  return COUNTRY_NAME_TO_CODE[raw.toLowerCase()] || null;
}

/** ISO 13616 mod-97 check. */
function ibanChecksumOk(iban: string): boolean {
  const rearranged = iban.slice(4) + iban.slice(0, 4);
  let remainder = 0;
  for (const ch of rearranged) {
    const code = ch >= 'A' && ch <= 'Z' ? String(ch.charCodeAt(0) - 55) : ch;
    for (const digit of code) remainder = (remainder * 10 + Number(digit)) % 97;
  }
  return remainder === 1;
}

/**
 * Checks that apply to every automatic payout, whatever the provider:
 * the publisher's standing and the automatic limits. Pure (no I/O).
 */
export function publisherAndLimitIssues(input: {
  payoutId: string;
  user: any;
  disputedOrders: any[];
  kycTasks: any[];
  recentAutomatic: any[];
  amount: number;
  maxPayoutUsd: number;
  dailyLimitUsd: number;
}): string[] {
  const issues: string[] = [];
  const today = new Date().toISOString().slice(0, 10);
  const { user, amount } = input;

  if (!user) issues.push('Publisher account not found.');
  if (user?.isSuspended) issues.push('Publisher account is suspended.');
  const disputed = (input.disputedOrders || []).map((o: any) => o.orderNumber);
  if (disputed.length > 0) issues.push(`Publisher has ${disputed.length} disputed order(s): ${disputed.join(', ')}. Resolve them first.`);
  for (const task of input.kycTasks || []) {
    if (task.status !== 'completed') {
      issues.push(`KYC "${task.title || task.taskType || 'task'}" is ${String(task.status || 'pending').replace(/_/g, ' ')}.`);
    } else if (task.submittedDocExpiry && task.submittedDocExpiry < today) {
      issues.push(`KYC identity document expired on ${task.submittedDocExpiry}.`);
    }
  }

  if (!(amount > 0)) issues.push('Payout amount is not positive.');
  if (amount > input.maxPayoutUsd) {
    issues.push(`Amount ${usd(amount)} is above the automatic limit of ${usd(input.maxPayoutUsd)} per payout.`);
  }
  const sentLast24h = (input.recentAutomatic || [])
    .filter((p: any) => p._id !== input.payoutId && !gatewayIsDead(p))
    .reduce((sum: number, p: any) => sum + (Number(p.amountReceived) || Number(p.amount) || 0), 0);
  if (sentLast24h + amount > input.dailyLimitUsd) {
    issues.push(
      `Automatic payouts in the last 24 hours (${usd(sentLast24h)}) plus this one would pass the daily limit of ${usd(input.dailyLimitUsd)}.`
    );
  }
  return issues;
}

interface Preflight {
  /** Automation does not apply at all: behave exactly like the manual flow, no review box. */
  manualOnly: boolean;
  issues: string[];
  /** False when retrying could never help (corridor we do not automate). */
  canRetry: boolean;
  /** What the publisher is sent (payout amount minus the payout fee charged to them). */
  amount: number;
  /** The most the wallet may be charged for this payout: amount + the fee the publisher already paid. */
  walletMax: number;
  payload: Record<string, any> | null;
}

async function runPreflight(payout: any): Promise<Preflight> {
  const amount = round2(
    Number(payout.amountReceived) > 0
      ? Number(payout.amountReceived)
      : Number(payout.amount || 0) - Number(payout.payoutFee || 0)
  );
  // A payout that carries a payout fee (charged to the publisher when they
  // requested it) covers the Airwallex transfer fee: we pay it (PAYER) and the
  // recipient gets the full amount. Older fee-less payouts keep the previous
  // behaviour: the transfer fee comes out of what the recipient receives.
  const publisherFee = round2(Math.max(0, Number(payout.payoutFee || 0)));
  const feePaidBy = publisherFee > 0 ? 'PAYER' : 'BENEFICIARY';
  const walletMax = round2(amount + publisherFee);
  const result: Preflight = { manualOnly: false, issues: [], canRetry: true, amount, walletMax, payload: null };

  if (payout.paymentMethod !== 'bank_transfer' || !payoutsAutomationEnabled()) {
    result.manualOnly = true;
    return result;
  }

  const since = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();

  const [methodRes, userRes, disputeRes, kycRes, recentRes, balanceRes] = await Promise.all([
    payout.payoutMethodId
      ? supabase.from('publisher_payout_methods').select('*').eq('_id', payout.payoutMethodId).maybeSingle()
      : Promise.resolve({ data: null, error: null } as any),
    supabase.from('users').select('_id, email, "fullName", "billingInfo", "isSuspended"').eq('_id', payout.userId).maybeSingle(),
    supabase.from('marketplace_orders').select('"orderNumber"').eq('publisherId', payout.userId).eq('status', 'disputed'),
    supabase.from('publisher_kyc_tasks').select('title, status, "taskType", "submittedDocExpiry"').eq('userId', payout.userId),
    supabase
      .from('publisher_payouts')
      .select('_id, amount, "amountReceived", "gatewayProvider", "gatewayStatus", "gatewayUpdatedAt"')
      .eq('gatewayProvider', GATEWAY)
      .not('gatewayTransferId', 'is', null)
      .gte('gatewayUpdatedAt', since),
    getAvailableBalance('USD', 3500),
  ]);

  const method = methodRes?.data;
  const user = userRes?.data;
  const issues = result.issues;

  if (methodRes?.error || userRes?.error || disputeRes?.error || kycRes?.error || recentRes?.error) {
    issues.push('Could not load everything needed to check this payout (database error). Retry in a moment.');
    return result;
  }

  // ---- The publisher and the automatic limits ----
  issues.push(
    ...publisherAndLimitIssues({
      payoutId: payout._id,
      user,
      disputedOrders: disputeRes.data || [],
      kycTasks: kycRes.data || [],
      recentAutomatic: recentRes.data || [],
      amount,
      maxPayoutUsd: maxPayoutUsd(),
      dailyLimitUsd: dailyLimitUsd(),
    })
  );

  // ---- The bank account ----
  if (!method) {
    issues.push('The payout has no saved payout method attached (legacy request).');
    result.canRetry = false;
    return result;
  }
  if (method.status !== 'active') issues.push('The publisher replaced or removed this payout method after requesting the payout.');

  const bankCountry = String(method.bankCountry || '').toUpperCase();
  const currency = String(method.currency || '').toUpperCase();
  const beneficiaryType = String(method.beneficiaryType || '').toLowerCase();
  // Only the corridor proven by the manual payouts is automated: Pakistan, PKR, individual.
  if (!(bankCountry === 'PK' && currency === 'PKR' && beneficiaryType === 'personal')) {
    issues.push(
      `Automatic payouts cover personal PKR accounts in Pakistan only. This one is ${beneficiaryType || 'unknown type'}, ${currency || 'no currency'}, ${bankCountry || 'no country'}.`
    );
    result.canRetry = false;
    return result;
  }

  const iban = String(method.iban || '').replace(/\s+/g, '').toUpperCase();
  if (!/^PK\d{2}[A-Z0-9]{20}$/.test(iban)) issues.push('IBAN is not a valid Pakistani IBAN (24 characters starting with PK).');
  else if (!ibanChecksumOk(iban)) issues.push('IBAN check digits do not match: the IBAN has a typo.');

  const accountName = String(method.accountHolderName || '').trim().replace(/\s+/g, ' ');
  if (accountName.length < 2 || accountName.length > 200 || /^\d+$/.test(accountName)) issues.push('Account holder name is missing or invalid.');

  const billing = user?.billingInfo || {};
  const street = String(billing.address || '').trim().replace(/\s+/g, ' ');
  const city = String(billing.city || '').trim();
  const postcode = String(billing.postalCode || '').trim();
  const addressCountry = toCountryCode(billing.country);
  if (street.length < 5 || street.length > 200 || /^\d+$/.test(street)) issues.push('Billing address (street) is missing or too short.');
  if (!city || city.length > 50) issues.push('Billing city is missing or too long.');
  if (!addressCountry) issues.push(`Billing country "${billing.country || ''}" is not recognised.`);
  if (addressCountry === 'PK' && !/^\d{5}$/.test(postcode)) issues.push('Billing postal code must be 5 digits for Pakistan.');
  if (!postcode) issues.push('Billing postal code is missing.');
  const email = String(user?.email || '').trim();
  if (!/^\S+@\S+$/.test(email)) issues.push('Publisher email is missing.');

  // ---- The wallet ----
  if (balanceRes.kind === 'ok') {
    if (balanceRes.data === null) issues.push('The Airwallex wallet has no USD balance.');
    else if (balanceRes.data < walletMax) {
      issues.push(`Airwallex USD balance is ${usd(balanceRes.data)}, below the ${usd(walletMax)} needed. Top up the wallet, then retry.`);
    }
  } else if (balanceRes.kind === 'rejected' && (balanceRes.status === 401 || balanceRes.status === 403 || balanceRes.code === 'credentials_invalid')) {
    issues.push(`Airwallex refused the API key (${balanceRes.code}): ${balanceRes.message}.`);
  }
  // Any other balance problem is not blocking: the create call checks the balance itself.

  if (issues.length === 0) {
    result.payload = {
      source_currency: 'USD',
      source_amount: amount.toFixed(2),
      transfer_currency: 'PKR',
      transfer_method: 'LOCAL',
      fee_paid_by: feePaidBy,
      reason: 'other_services',
      reference: 'Linkwatcher Payout',
      metadata: { payout_id: String(payout._id) },
      beneficiary: {
        type: 'BANK_ACCOUNT',
        entity_type: 'PERSONAL',
        additional_info: { personal_email: email },
        address: { country_code: addressCountry, city, postcode, street_address: street },
        bank_details: {
          account_currency: 'PKR',
          account_name: accountName,
          bank_country_code: 'PK',
          iban,
        },
      },
    };
  }
  return result;
}

/** Exposed for the dry-run check: the exact create payload (without request id) or the reasons there is none. */
export async function buildTransferPayload(payout: any) {
  return runPreflight(payout);
}

// ---------------------------------------------------------------------------
// Review box builders
// ---------------------------------------------------------------------------

const VALIDATION_CODE_TEXT: Record<string, string> = {
  '001': 'required',
  '010': 'invalid value',
  '011': 'invalid format',
  '016': 'value not allowed',
  '018': 'wrong length',
  '019': 'wrong length',
  '020': 'wrong length',
  '021': 'wrong length',
  '022': 'wrong length',
  '028': 'PO boxes are not accepted',
  '031': 'account currency does not match the transfer currency',
  '036': 'IBAN does not match the bank country',
  '039': 'invalid bank detail',
  '091': 'IBAN or local account details required',
};

function reviewFromRejection(res: Extract<AirwallexResult<any>, { kind: 'rejected' }>): GatewayReview {
  const details: string[] = [];
  let title = 'Airwallex rejected the transfer';
  let message = `${res.message} (${res.code})`;

  if (res.code === 'validation_failed') {
    title = 'Airwallex rejected the bank or address details';
    message = 'Nothing was sent. Fix the details below (the publisher edits them in their payout settings), then retry, or pay manually.';
    for (const e of res.details?.errors || []) {
      const field = String(e.source || '').replace(/^beneficiary\./, '');
      const why = VALIDATION_CODE_TEXT[String(e.code)] || `error ${e.code}`;
      const params = e.params ? ` ${JSON.stringify(e.params)}` : '';
      details.push(`${field || 'field'}: ${why}${params}`);
    }
  } else if (res.code === 'balance_insufficient') {
    title = 'Airwallex wallet balance is too low';
    message = 'Nothing was sent. Top up the USD wallet, then retry, or pay manually.';
  } else if (res.status === 401 || res.status === 403 || res.code === 'unauthorized' || res.code === 'forbidden' || res.code === 'credentials_invalid') {
    title = 'Airwallex refused the API key';
    message = `Nothing was sent. The API key is missing a permission or is no longer valid: ${res.message} (${res.code}).`;
  } else if (res.code === 'login_unreachable') {
    title = 'Could not reach Airwallex';
    message = `Nothing was sent. ${res.message} Retry in a moment, or pay manually.`;
  } else {
    message = `Nothing was sent. Airwallex said: ${res.message} (${res.code}). Retry, or pay manually.`;
    if (res.source) details.push(`Field: ${res.source}`);
    if (res.details && typeof res.details === 'object') details.push(JSON.stringify(res.details).slice(0, 400));
  }
  return { code: `rejected:${res.code}`, title, message, details, manualAllowed: true, canRetry: true, at: nowIso() };
}

function reviewUnknown(reason: string): GatewayReview {
  return {
    code: 'outcome_unknown',
    title: 'No clear answer from Airwallex',
    message:
      'The transfer request was sent but no answer came back, so a transfer may or may not exist. Do NOT pay manually yet. Press "Check Airwallex status": it looks the request up and settles this.',
    details: [reason],
    manualAllowed: false,
    canRetry: false,
    at: nowIso(),
  };
}

function reviewForTransfer(t: AirwallexTransfer, payout: any): GatewayReview | null {
  const ref = t.short_reference_id || t.id;
  const failure = transferFailure(t);

  if (DEAD_STATUSES.has(t.status)) {
    // A payout the admin completed by hand (or rejected) is settled: a dead transfer changes nothing.
    if (payout.status === 'failed') return null;
    if (payout.status === 'completed' && payout.gatewayStatus !== PAID_STATUS) return null;
    const wasCompleted = payout.status === 'completed';
    const details: string[] = [];
    if (failure.message) details.push(`Reason: ${failure.message}${failure.code ? ` (code ${failure.code})` : ''}`);
    if (failure.reasons.length) details.push(`Airwallex notes: ${failure.reasons.join(', ')}`);
    if (failure.reasons.includes('EXPIRED_TRANSACTION_RFI')) {
      details.push('Airwallex asked for information or documents about this transfer and the request expired unanswered.');
    }
    details.push('The money returns to the Airwallex wallet (less any Airwallex fee).');
    return {
      code: `transfer_${t.status.toLowerCase()}`,
      title: wasCompleted
        ? `Transfer ${ref} was reported paid, then ${t.status === 'FAILED' ? 'failed' : 'was cancelled'}`
        : `Airwallex transfer ${ref} ${t.status === 'FAILED' ? 'failed' : 'was cancelled'}`,
      message: wasCompleted
        ? 'The publisher did NOT keep this money. The payout is back in processing: retry the automatic payout or pay manually.'
        : 'The publisher was not paid. Retry the automatic payout, or pay manually and complete the payout yourself.',
      details,
      manualAllowed: true,
      canRetry: true,
      at: nowIso(),
    };
  }

  if (APPROVAL_STATUSES.has(t.status)) {
    const text: Record<string, string> = {
      IN_APPROVAL: 'The transfer is waiting for approval in Airwallex (Transfers > Approvals). It is sent once approved.',
      APPROVAL_REJECTED: 'The transfer was rejected in Airwallex approvals. Resubmit it there, or cancel it in Airwallex before paying manually.',
      APPROVAL_RECALLED: 'The transfer was recalled in Airwallex approvals. Resubmit it there, or cancel it in Airwallex before paying manually.',
      APPROVAL_BLOCKED: 'Airwallex could not find the next approver for this transfer. Fix the approval workflow in Airwallex.',
    };
    return {
      code: `transfer_${t.status.toLowerCase()}`,
      title: `Airwallex transfer ${ref}: ${t.status.replace(/_/g, ' ').toLowerCase()}`,
      message: text[t.status],
      details: ['Do not pay manually while this transfer exists: it could still be sent.'],
      manualAllowed: false,
      canRetry: false,
      at: nowIso(),
    };
  }

  if (t.status === 'OVERDUE') {
    return {
      code: 'transfer_overdue',
      title: `Airwallex transfer ${ref} is not funded`,
      message: 'The wallet did not have enough money when the transfer was due. Top up the wallet: Airwallex retries, and cancels the transfer if it stays unfunded.',
      details: ['Do not pay manually while this transfer exists: it could still be sent.'],
      manualAllowed: false,
      canRetry: false,
      at: nowIso(),
    };
  }

  // The wallet must never be charged more than the publisher's balance was debited.
  const expected = round2(Number(payout.gatewayData?.walletMax) || 0);
  if (expected > 0 && t.source_currency === 'USD' && typeof t.amount_payer_pays === 'number' && t.amount_payer_pays - expected > 0.009) {
    return {
      code: 'amount_mismatch',
      title: `Airwallex transfer ${ref}: the wallet is charged more than the payout`,
      message: `Airwallex is charging the wallet ${usd(t.amount_payer_pays)} for a payout that debited the publisher ${usd(expected)}. The transfer fee is probably higher than the fee charged to the publisher. Check the transfer in Airwallex.`,
      details: ['Do not pay manually: this transfer is on its way.'],
      manualAllowed: false,
      canRetry: false,
      at: nowIso(),
    };
  }
  return null;
}

function snapshot(t: AirwallexTransfer) {
  const failure = transferFailure(t);
  return {
    transferId: t.id,
    shortReference: t.short_reference_id || null,
    status: t.status,
    sourceAmount: t.source_amount ?? null,
    sourceCurrency: t.source_currency ?? null,
    transferAmount: t.transfer_amount ?? null,
    transferCurrency: t.transfer_currency ?? null,
    walletCharged: t.amount_payer_pays ?? null,
    recipientGets: t.amount_beneficiary_receives ?? null,
    feeAmount: t.fee_amount ?? null,
    feeCurrency: t.fee_currency ?? null,
    feePaidBy: t.fee_paid_by ?? null,
    rate: t.conversion?.rate ?? null,
    method: t.transfer_method ?? null,
    fundingStatus: t.funding?.status ?? null,
    failureCode: failure.code,
    failureMessage: failure.message,
    dispatchDate: t.dispatch_date ?? null,
    airwallexUpdatedAt: t.updated_at ?? null,
  };
}

// ---------------------------------------------------------------------------
// Applying Airwallex's answer to the payout row (idempotent)
// ---------------------------------------------------------------------------

/**
 * Write the current state of a transfer onto its payout. Safe to call any
 * number of times with the same or an older/newer state.
 */
export async function applyTransfer(payout: any, t: AirwallexTransfer, source: 'api' | 'webhook' | 'sync') {
  const data = { ...(payout.gatewayData || {}), transfer: snapshot(t) };
  // Once the transfer is dead, a retry must create a new one under a new request id.
  if (DEAD_STATUSES.has(t.status)) data.reuseRequestId = false;
  const patch: Record<string, any> = {
    gatewayProvider: GATEWAY,
    gatewayTransferId: t.id,
    gatewayStatus: t.status,
    gatewayData: data,
    gatewayUpdatedAt: nowIso(),
  };
  // The reference the admin used to paste by hand (P261130-XXXXXXX).
  if (t.short_reference_id) patch.transactionId = t.short_reference_id;

  const existingReview: GatewayReview | null = payout.gatewayReview || null;
  let review = reviewForTransfer(t, payout);
  // A compliance request stays visible until the transfer reaches an end state.
  if (!review && existingReview?.code?.startsWith('rfi') && t.status !== PAID_STATUS) review = existingReview;

  let nextStatus: string = payout.status;

  if (t.status === PAID_STATUS) {
    if (payout.status === 'processing' || payout.status === 'pending') {
      nextStatus = 'completed';
      patch.status = 'completed';
      patch.processedAt = nowIso();
      patch.notes = 'Airwallex LW (auto)';
    } else if (payout.status === 'completed' && payout.gatewayStatus !== PAID_STATUS) {
      // The admin completed it by hand (override) and the transfer went through anyway.
      review = {
        code: 'paid_after_manual',
        title: `Transfer ${t.short_reference_id || t.id} was PAID after this payout was completed manually`,
        message: 'If you also paid this publisher by hand, they were paid twice. Check and recover the extra payment.',
        details: [],
        manualAllowed: false,
        canRetry: false,
        at: nowIso(),
      };
    } else if (payout.status === 'failed') {
      // Cannot happen while the guards in mark-failed hold, but must never be silent.
      review = {
        code: 'paid_after_failed',
        title: `Transfer ${t.short_reference_id || t.id} was PAID after this payout was rejected`,
        message: 'The publisher received the money AND got the payout refunded to their balance. Deduct the refund from their balance.',
        details: [],
        manualAllowed: false,
        canRetry: false,
        at: nowIso(),
      };
    }
  } else if (DEAD_STATUSES.has(t.status)) {
    // Reopen ONLY a payout that this transfer completed (PAID, then returned by
    // the bank): the publisher is unpaid again. A payout the admin completed by
    // hand after the transfer died stays completed.
    if (payout.status === 'completed' && payout.gatewayStatus === PAID_STATUS) {
      nextStatus = 'processing';
      patch.status = 'processing';
      patch.processedAt = null;
    }
  }
  patch.gatewayReview = review;

  let query = supabase.from('publisher_payouts').update(patch).eq('_id', payout._id);
  // Never move a payout whose status changed underneath us (admin acted meanwhile).
  query = query.eq('status', payout.status);
  const { data: rows, error } = await query.select('_id');
  if (error) throw error;
  if (!rows || rows.length === 0) {
    // Status changed concurrently: store the gateway facts only, leave status alone.
    const { status: _s, processedAt: _p, notes: _n, ...factsOnly } = patch;
    const { error: e2 } = await supabase.from('publisher_payouts').update(factsOnly).eq('_id', payout._id);
    if (e2) throw e2;
    nextStatus = 'changed_concurrently';
  }

  const changed = payout.gatewayStatus !== t.status || nextStatus !== payout.status;
  if (changed) {
    await logEvent(payout._id, source, 'transfer.state', t.status, {
      transferId: t.id,
      shortReference: t.short_reference_id || null,
      payoutStatusBefore: payout.status,
      payoutStatusAfter: nextStatus,
      review: review?.code || null,
    });
  }
  return { payoutStatus: nextStatus, gatewayStatus: t.status, review, changed };
}

export async function setNoTransferState(
  payout: any,
  gatewayStatus: string,
  review: GatewayReview | null,
  extraData: Record<string, any> = {},
  provider: string = payout?.gatewayProvider || GATEWAY
) {
  const { error } = await supabase
    .from('publisher_payouts')
    .update({
      gatewayProvider: provider,
      gatewayStatus,
      gatewayReview: review,
      gatewayData: { ...(payout.gatewayData || {}), ...extraData },
      gatewayUpdatedAt: nowIso(),
    })
    .eq('_id', payout._id);
  if (error) throw error;
}

// ---------------------------------------------------------------------------
// Start / retry
// ---------------------------------------------------------------------------

export type StartOutcome =
  | { ok: false; httpStatus: number; error: string }
  | { ok: true; mode: 'manual' | 'review' | 'sent' | 'completed' | 'unknown'; message: string };

/**
 * "Start processing" (retry = false, payout must be pending) or
 * "Retry automatic payout" (retry = true, payout must be processing with a retryable review).
 */
export async function startAutomaticPayout(payoutId: string, adminEmail: string, retry: boolean): Promise<StartOutcome> {
  const { data: payout, error: loadError } = await supabase.from('publisher_payouts').select('*').eq('_id', payoutId).maybeSingle();
  if (loadError) throw loadError;
  if (!payout) return { ok: false, httpStatus: 404, error: 'Payout not found' };

  // SANDBOX GUARD. This admin reads the real payouts table. When a provider is
  // connected to its sandbox (fake money), processing a real publisher's payout
  // would mark it paid without paying anyone. Sandbox mode therefore only works
  // on the test accounts listed in PAYOUT_SANDBOX_USER_IDS.
  const sandboxProvider =
    payout.paymentMethod === 'paypal' ? paypalIsSandbox() && paypalAutomationEnabled()
    : payout.paymentMethod === 'bank_transfer' ? airwallexIsSandbox() && payoutsAutomationEnabled()
    : false;
  if (sandboxProvider) {
    const allowed = String(process.env.PAYOUT_SANDBOX_USER_IDS || '').split(',').map((x) => x.trim()).filter(Boolean);
    if (!allowed.includes(String(payout.userId))) {
      return {
        ok: false,
        httpStatus: 409,
        error: 'This admin is connected to the payment SANDBOX (fake money). It refuses to process a real publisher payout. Use the live admin, or a test account listed in PAYOUT_SANDBOX_USER_IDS.',
      };
    }
  }

  // PayPal payouts have their own pipeline (same rules, different provider).
  if (payout.paymentMethod === 'paypal') return startPaypalPayout(payout, adminEmail, retry);

  if (!retry) {
    if (payout.status !== 'pending') {
      return { ok: false, httpStatus: 409, error: `This payout is already ${payout.status}.` };
    }
  } else {
    if (payout.status !== 'processing') return { ok: false, httpStatus: 409, error: `Cannot retry a ${payout.status} payout.` };
    if (transferMayStillPay(payout)) {
      return { ok: false, httpStatus: 409, error: 'A transfer for this payout may still be paid. Check its status in Airwallex first.' };
    }
    if (payout.gatewayProvider === GATEWAY && payout.gatewayReview && payout.gatewayReview.canRetry !== true) {
      return { ok: false, httpStatus: 409, error: 'This payout cannot be retried automatically. Pay it manually.' };
    }
    if (!payoutsAutomationEnabled()) return { ok: false, httpStatus: 409, error: 'Automatic Airwallex payouts are switched off.' };
    if (payout.paymentMethod !== 'bank_transfer') return { ok: false, httpStatus: 409, error: 'Only bank payouts are sent through Airwallex.' };
  }

  const pre = await runPreflight(payout);
  const previousAttempt = Number(payout.gatewayAttempt || 0);

  // ---- Manual method / automation off: exactly the old behaviour ----
  if (pre.manualOnly) {
    const { data: rows, error } = await supabase
      .from('publisher_payouts')
      .update({ status: 'processing' })
      .eq('_id', payoutId)
      .eq('status', 'pending')
      .select('_id');
    if (error) throw error;
    if (!rows?.length) return { ok: false, httpStatus: 409, error: 'This payout was already picked up.' };
    return { ok: true, mode: 'manual', message: 'Marked as processing. Pay it manually and complete it.' };
  }

  // ---- Not sendable: processing + review box, Airwallex is not called ----
  if (!pre.payload) {
    const review: GatewayReview = {
      code: 'preflight',
      title: 'Not sent automatically',
      message: pre.canRetry
        ? 'Nothing was sent to Airwallex. Fix what is listed below and retry, or pay manually and complete the payout yourself.'
        : 'Nothing was sent to Airwallex. Pay this payout manually and complete it yourself.',
      details: pre.issues,
      manualAllowed: true,
      canRetry: pre.canRetry,
      at: nowIso(),
    };
    let claim = supabase
      .from('publisher_payouts')
      .update({
        status: 'processing',
        gatewayProvider: GATEWAY,
        gatewayStatus: STATUS_NOT_SENT,
        gatewayReview: review,
        gatewayData: { ...(payout.gatewayData || {}), amount: pre.amount, walletMax: pre.walletMax, startedBy: adminEmail, startedAt: nowIso() },
        gatewayUpdatedAt: nowIso(),
      })
      .eq('_id', payoutId)
      .eq('status', retry ? 'processing' : 'pending');
    if (retry) claim = claim.eq('gatewayAttempt', previousAttempt);
    const { data: rows, error } = await claim.select('_id');
    if (error) throw error;
    if (!rows?.length) return { ok: false, httpStatus: 409, error: 'This payout was already picked up.' };
    await logEvent(payoutId, 'admin', retry ? 'retry.blocked' : 'start.blocked', STATUS_NOT_SENT, { issues: pre.issues, admin: adminEmail });
    return { ok: true, mode: 'review', message: 'Not sent automatically. See the review box.' };
  }

  // ---- Claim: after this UPDATE succeeds, exactly one caller may talk to Airwallex ----
  // A new request id is used only when the previous attempt is proven dead;
  // otherwise the same id is reused so Airwallex itself refuses a duplicate.
  // A transfer that FAILED / was CANCELLED is proven dead: its request id is spent.
  const previousDead = DEAD_STATUSES.has(payout.gatewayStatus);
  const reuse = retry && !previousDead && payout.gatewayData?.reuseRequestId === true && Boolean(payout.gatewayRequestId);
  const attempt = reuse ? previousAttempt : previousAttempt + 1;
  const requestId = reuse ? String(payout.gatewayRequestId) : `lwp-${payoutId}-${attempt}`;
  const previousTransfers = [...(payout.gatewayData?.previousTransfers || [])];
  if (payout.gatewayTransferId && !reuse) {
    previousTransfers.push({ transferId: payout.gatewayTransferId, status: payout.gatewayStatus, shortReference: payout.gatewayData?.transfer?.shortReference || null });
  }
  const claimedData = {
    amount: pre.amount,
    walletMax: pre.walletMax,
    startedBy: adminEmail,
    startedAt: nowIso(),
    attempt,
    reuseRequestId: true, // until proven otherwise, a retry must reuse this id
    previousTransfers,
  };

  let claim = supabase
    .from('publisher_payouts')
    .update({
      status: 'processing',
      gatewayProvider: GATEWAY,
      gatewayRequestId: requestId,
      gatewayTransferId: null,
      gatewayAttempt: attempt,
      gatewayStatus: STATUS_SENDING,
      gatewayReview: null,
      gatewayData: claimedData,
      gatewayUpdatedAt: nowIso(),
    })
    .eq('_id', payoutId)
    .eq('status', retry ? 'processing' : 'pending');
  if (retry) claim = claim.eq('gatewayAttempt', previousAttempt);
  const { data: claimed, error: claimError } = await claim.select('*');
  if (claimError) throw claimError;
  if (!claimed?.length) return { ok: false, httpStatus: 409, error: 'This payout was already picked up.' };
  const row = claimed[0];

  await logEvent(payoutId, 'admin', retry ? 'retry.sending' : 'start.sending', STATUS_SENDING, { requestId, amount: pre.amount, admin: adminEmail });

  // ---- The one and only write to Airwallex ----
  const res = await createTransfer({ request_id: requestId, ...pre.payload }, 6500);
  return settleCreateResult(row, res, requestId);
}

async function settleCreateResult(row: any, res: AirwallexResult<AirwallexTransfer>, requestId: string): Promise<StartOutcome> {
  if (res.kind === 'ok' && res.data?.id) {
    const applied = await applyTransfer(row, res.data, 'api');
    if (applied.payoutStatus === 'completed') return { ok: true, mode: 'completed', message: 'Paid and completed.' };
    if (applied.review) return { ok: true, mode: 'review', message: applied.review.title };
    return { ok: true, mode: 'sent', message: `Sent through Airwallex (${res.data.short_reference_id || res.data.id}). It completes on its own once Airwallex confirms it is paid.` };
  }

  if (res.kind === 'rejected') {
    // The request id was already used: a transfer exists for it. Attach it.
    if ((res.code === 'duplicate_request_id' || res.code === 'request_id_duplicate') && res.details?.id) {
      const existing = await getTransfer(String(res.details.id));
      if (existing.kind === 'ok' && existing.data?.id) {
        const applied = await applyTransfer(row, existing.data, 'api');
        return { ok: true, mode: applied.review ? 'review' : 'sent', message: `Attached to the existing Airwallex transfer ${existing.data.short_reference_id || existing.data.id}.` };
      }
      await setNoTransferState(row, STATUS_UNKNOWN, reviewUnknown(`Airwallex says request ${requestId} already created transfer ${res.details.id}, but it could not be read.`));
      return { ok: true, mode: 'unknown', message: 'A transfer already exists for this payout. Check its status.' };
    }
    if (res.code === 'request_pending') {
      await setNoTransferState(row, STATUS_UNKNOWN, reviewUnknown('Airwallex is still processing the same request.'));
      return { ok: true, mode: 'unknown', message: 'Airwallex is still processing the request. Check its status in a minute.' };
    }
    // Clean rejection: nothing was created, so the next attempt gets a new request id.
    const review = reviewFromRejection(res);
    await setNoTransferState(row, STATUS_NOT_SENT, review, { reuseRequestId: false });
    await logEvent(row._id, 'api', 'create.rejected', STATUS_NOT_SENT, { code: res.code, message: res.message, status: res.status });
    return { ok: true, mode: 'review', message: review.title };
  }

  // No usable answer: ask Airwallex whether the request arrived.
  const reason = res.kind === 'unknown' ? res.reason : 'Airwallex returned an empty answer';
  const lookup = await findTransferByRequestId(requestId, 3000);
  if (lookup.kind === 'ok' && lookup.data?.id) {
    const applied = await applyTransfer(row, lookup.data, 'api');
    return { ok: true, mode: applied.review ? 'review' : 'sent', message: `Sent through Airwallex (${lookup.data.short_reference_id || lookup.data.id}).` };
  }
  await setNoTransferState(row, STATUS_UNKNOWN, reviewUnknown(reason));
  await logEvent(row._id, 'api', 'create.unknown', STATUS_UNKNOWN, { reason, requestId });
  return { ok: true, mode: 'unknown', message: 'No clear answer from Airwallex. Check the status before doing anything else.' };
}

// ---------------------------------------------------------------------------
// Status check (button, page load, webhook)
// ---------------------------------------------------------------------------

/** Re-read one payout's transfer from Airwallex and apply it. */
export async function syncPayout(payout: any, source: 'sync' | 'webhook' = 'sync'): Promise<{ changed: boolean; note: string }> {
  if (payout.gatewayProvider === PAYPAL_GATEWAY) return syncPaypalPayout(payout, source);
  if (payout.gatewayProvider !== GATEWAY) return { changed: false, note: 'not an automatic payout' };

  if (payout.gatewayTransferId) {
    const res = await getTransfer(payout.gatewayTransferId);
    if (res.kind !== 'ok' || !res.data?.id) {
      return { changed: false, note: res.kind === 'rejected' ? `Airwallex: ${res.message}` : 'Airwallex did not answer' };
    }
    const applied = await applyTransfer(payout, res.data, source);
    return { changed: applied.changed, note: `Airwallex status: ${res.data.status}` };
  }

  // No transfer id: the create call was cut off (SENDING) or unanswered (UNKNOWN).
  if ((payout.gatewayStatus === STATUS_SENDING || payout.gatewayStatus === STATUS_UNKNOWN) && payout.gatewayRequestId) {
    const lookup = await findTransferByRequestId(payout.gatewayRequestId);
    if (lookup.kind !== 'ok') return { changed: false, note: 'Airwallex did not answer' };
    if (lookup.data?.id) {
      const applied = await applyTransfer(payout, lookup.data, source);
      return { changed: true, note: `Found the transfer: ${applied.gatewayStatus}` };
    }
    const startedAt = Date.parse(payout.gatewayData?.startedAt || '') || 0;
    const age = Date.now() - startedAt;
    if (age < UNKNOWN_SETTLE_MS) {
      if (payout.gatewayStatus === STATUS_SENDING && age > 30_000) {
        await setNoTransferState(payout, STATUS_UNKNOWN, reviewUnknown('The request to Airwallex was cut off before an answer arrived.'));
        return { changed: true, note: 'No transfer found yet' };
      }
      return { changed: false, note: 'No transfer found yet. Check again in a few minutes.' };
    }
    // Airwallex has no transfer for this request id well after the call ended.
    // The retry still reuses the same request id, so even a late arrival cannot pay twice.
    await setNoTransferState(payout, STATUS_NOT_SENT, {
      code: 'not_created',
      title: 'Airwallex has no transfer for this payout',
      message: 'The request did not go through: nothing was sent. Retry the automatic payout, or pay manually.',
      details: [`Looked up request ${payout.gatewayRequestId} ${Math.round(age / 60000)} minutes after it was sent.`],
      manualAllowed: true,
      canRetry: true,
      at: nowIso(),
    });
    await logEvent(payout._id, source, 'create.not_found', STATUS_NOT_SENT, { requestId: payout.gatewayRequestId });
    return { changed: true, note: 'Airwallex has no transfer for this payout' };
  }
  return { changed: false, note: 'nothing to check' };
}

/**
 * Check every open Airwallex payout: those in processing, plus recently
 * completed ones (a transfer can still be returned after PAID).
 */
export async function syncOpenPayouts(limit = 12) {
  const recent = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();
  const [openRes, doneRes] = await Promise.all([
    supabase.from('publisher_payouts').select('*').in('gatewayProvider', [GATEWAY, PAYPAL_GATEWAY]).eq('status', 'processing').neq('gatewayStatus', STATUS_NOT_SENT).limit(limit),
    supabase.from('publisher_payouts').select('*').in('gatewayProvider', [GATEWAY, PAYPAL_GATEWAY]).eq('status', 'completed').not('gatewayTransferId', 'is', null).gte('processedAt', recent).limit(limit),
  ]);
  const rows = [...(openRes.data || []), ...(doneRes.data || [])].filter((p) => !gatewayIsDead(p)).slice(0, limit);
  const results = await Promise.allSettled(rows.map((p) => syncPayout(p, 'sync')));
  let changed = results.filter((r) => r.status === 'fulfilled' && r.value.changed).length;

  // Compliance requests (needs the RFI read permission on the API key; skipped silently without it).
  const live = rows.filter((p) => p.status === 'processing' && p.gatewayTransferId && p.gatewayProvider === GATEWAY);
  if (live.length > 0) {
    const rfis = await listOpenTransactionRfis(3000);
    if (rfis.kind === 'ok') {
      for (const rfi of rfis.data?.items || []) {
        if (await applyRfi(rfi, 'sync')) changed += 1;
      }
    }
  }
  return { checked: rows.length, changed };
}

// ---------------------------------------------------------------------------
// Requests for information (Airwallex compliance asking for details / documents)
// ---------------------------------------------------------------------------

function rfiSourceIds(rfi: any): string[] {
  const ids = new Set<string>();
  for (const s of rfi?.sources || []) if (s?.id) ids.add(String(s.id));
  for (const q of rfi?.active_request?.questions || []) for (const s of q?.sources || []) if (s?.id) ids.add(String(s.id));
  for (const q of rfi?.questions || []) for (const s of q?.sources || []) if (s?.id) ids.add(String(s.id));
  return [...ids];
}

/** Put (or clear) the RFI box on the payout an RFI belongs to. Returns true when a payout was updated. */
export async function applyRfi(rfi: any, source: 'webhook' | 'sync'): Promise<boolean> {
  const transferIds = rfiSourceIds(rfi);
  if (transferIds.length === 0) return false;
  const { data: payouts } = await supabase.from('publisher_payouts').select('*').in('gatewayTransferId', transferIds);
  if (!payouts?.length) return false;

  const status = String(rfi.status || '').toUpperCase();
  let updated = false;
  for (const payout of payouts) {
    let review: GatewayReview | null;
    if (status === 'CLOSED') {
      if (!payout.gatewayReview?.code?.startsWith('rfi')) continue;
      review = null;
    } else {
      const questions = (rfi.active_request?.questions || rfi.questions || []).map((q: any) => {
        const kind = q?.answer?.type === 'ATTACHMENT' ? 'document upload' : 'written answer';
        return `${q.title || 'Question'}${q.description ? `: ${q.description}` : ''} (${kind})`;
      });
      review = {
        code: status === 'ANSWERED' ? 'rfi_answered' : 'rfi_action_required',
        title: status === 'ANSWERED' ? 'Airwallex is reviewing your answer' : 'Airwallex is asking for information or documents',
        message:
          status === 'ANSWERED'
            ? 'You answered the request. The transfer is on hold until Airwallex finishes its review.'
            : 'The transfer is on hold until you answer the request in Airwallex. An unanswered request expires and the transfer fails.',
        details: [...questions, 'Do not pay manually: this transfer is still alive and is released once the review passes.'],
        manualAllowed: false,
        canRetry: false,
        at: nowIso(),
      };
      if (payout.gatewayReview?.code === review.code && JSON.stringify(payout.gatewayReview.details) === JSON.stringify(review.details)) continue;
    }
    await supabase
      .from('publisher_payouts')
      .update({ gatewayReview: review, gatewayData: { ...(payout.gatewayData || {}), rfi: { id: rfi.id, status } }, gatewayUpdatedAt: nowIso() })
      .eq('_id', payout._id);
    await logEvent(payout._id, source, 'rfi.state', payout.gatewayStatus, { rfiId: rfi.id, status });
    updated = true;
  }
  return updated;
}

/**
 * An RFI event arrived but the API key cannot read RFIs: flag every payout
 * with a live transfer, since we cannot tell which one it concerns.
 */
export async function flagUnreadableRfi(rfiId: string, eventName: string) {
  if (eventName !== 'rfi.action_required') return 0;
  const { data: payouts } = await supabase
    .from('publisher_payouts')
    .select('*')
    .eq('gatewayProvider', GATEWAY)
    .eq('status', 'processing')
    .not('gatewayTransferId', 'is', null);
  let n = 0;
  for (const payout of payouts || []) {
    if (DEAD_STATUSES.has(payout.gatewayStatus) || payout.gatewayReview) continue;
    await supabase
      .from('publisher_payouts')
      .update({
        gatewayReview: {
          code: 'rfi_action_required',
          title: 'Airwallex is asking for information or documents',
          message: 'Airwallex raised a request for information on one of your transfers. Open Airwallex to see which transfer it concerns and answer it.',
          details: [
            'The details cannot be shown here because the API key has no "Request for Information" read permission.',
            'Do not pay manually while a transfer is on hold: it is released once the review passes.',
          ],
          manualAllowed: false,
          canRetry: false,
          at: nowIso(),
        } satisfies GatewayReview,
        gatewayData: { ...(payout.gatewayData || {}), rfi: { id: rfiId, status: 'ACTION_REQUIRED', unreadable: true } },
        gatewayUpdatedAt: nowIso(),
      })
      .eq('_id', payout._id);
    n += 1;
  }
  return n;
}

export { getRfi, logEvent };
