// Automated publisher payouts through PayPal Payouts.
//
// Same lifecycle and money-safety rules as the Airwallex pipeline
// (lib/payoutGateway.ts): PayPal is called only from startPaypalPayout, only
// after an atomic DB claim; every attempt carries a sender_batch_id PayPal
// refuses to process twice; webhooks are never trusted for state (the batch is
// re-read from the API and that answer is applied).
//
// One difference: PayPal has no "find by my id" lookup. An unanswered create
// call is settled by sending the SAME request again: PayPal either creates it
// (once) or answers "already exists" with a link to the batch.
//
// gatewayStatus holds the item's transaction_status (PENDING, SUCCESS,
// UNCLAIMED, ONHOLD, FAILED, RETURNED, BLOCKED, REFUNDED, REVERSED) or, before
// an item status exists, BATCH_<batch_status>. gatewayTransferId = payout_batch_id.

import { supabase } from '@/lib/supabase';
import {
  cancelUnclaimedItem,
  createPayout,
  existingBatchIdFromDuplicate,
  getPayoutBatch,
  paypalConfigured,
  type PaypalPayoutBatch,
  type PaypalResult,
} from '@/lib/paypalPayouts';
import {
  PAYPAL_DEAD_STATUSES,
  PAYPAL_GATEWAY,
  PAYPAL_PAID_STATUS,
  STATUS_NOT_SENT,
  STATUS_SENDING,
  STATUS_UNKNOWN,
  gatewayIsDead,
  logEvent,
  nowIso,
  numEnv,
  publisherAndLimitIssues,
  round2,
  setNoTransferState,
  transferMayStillPay,
  usd,
  type GatewayReview,
  type StartOutcome,
} from '@/lib/payoutGateway';

export function paypalAutomationEnabled(): boolean {
  return process.env.PAYPAL_PAYOUTS_ENABLED === 'true' && paypalConfigured();
}

const maxPayoutUsd = () => numEnv('PAYPAL_MAX_PAYOUT_USD', 500);
const dailyLimitUsd = () => numEnv('PAYPAL_DAILY_LIMIT_USD', 2000);

const event = (payoutId: string | null, source: 'admin' | 'api' | 'webhook' | 'sync', name: string, status: string | null, detail: Record<string, any> = {}, eventId: string | null = null) =>
  logEvent(payoutId, source, name, status, detail, eventId, PAYPAL_GATEWAY);

// ---------------------------------------------------------------------------
// Pre-flight (no PayPal write is made here)
// ---------------------------------------------------------------------------

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

interface PaypalPreflight {
  manualOnly: boolean;
  issues: string[];
  amount: number;
  receiver: string | null;
}

async function runPreflight(payout: any): Promise<PaypalPreflight> {
  // PayPal payouts carry no payout fee: the publisher is sent the full amount
  // and PayPal's own fee is charged to our account on top.
  const amount = round2(
    Number(payout.amountReceived) > 0 ? Number(payout.amountReceived) : Number(payout.amount || 0) - Number(payout.payoutFee || 0)
  );
  const result: PaypalPreflight = { manualOnly: false, issues: [], amount, receiver: null };
  if (!paypalAutomationEnabled()) {
    result.manualOnly = true;
    return result;
  }

  const since = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
  const [methodRes, userRes, disputeRes, kycRes, recentRes] = await Promise.all([
    payout.payoutMethodId
      ? supabase.from('publisher_payout_methods').select('*').eq('_id', payout.payoutMethodId).maybeSingle()
      : Promise.resolve({ data: null, error: null } as any),
    supabase.from('users').select('_id, email, "fullName", "isSuspended"').eq('_id', payout.userId).maybeSingle(),
    supabase.from('marketplace_orders').select('"orderNumber"').eq('publisherId', payout.userId).eq('status', 'disputed'),
    supabase.from('publisher_kyc_tasks').select('title, status, "taskType", "submittedDocExpiry"').eq('userId', payout.userId),
    supabase
      .from('publisher_payouts')
      .select('_id, amount, "amountReceived", "gatewayProvider", "gatewayStatus", "gatewayUpdatedAt"')
      .eq('gatewayProvider', PAYPAL_GATEWAY)
      .not('gatewayTransferId', 'is', null)
      .gte('gatewayUpdatedAt', since),
  ]);
  const issues = result.issues;
  if (methodRes?.error || userRes?.error || disputeRes?.error || kycRes?.error || recentRes?.error) {
    issues.push('Could not load everything needed to check this payout (database error). Retry in a moment.');
    return result;
  }

  issues.push(
    ...publisherAndLimitIssues({
      payoutId: payout._id,
      user: userRes.data,
      disputedOrders: disputeRes.data || [],
      kycTasks: kycRes.data || [],
      recentAutomatic: recentRes.data || [],
      amount,
      maxPayoutUsd: maxPayoutUsd(),
      dailyLimitUsd: dailyLimitUsd(),
    })
  );

  // ---- The PayPal address ----
  // The payout row keeps a snapshot of the email the publisher requested the
  // money to. If a saved method is attached it must still be active and still
  // say the same thing.
  const snapshotEmail = String(payout.paymentDetails?.paypalEmail || '').trim().toLowerCase();
  const method = methodRes?.data;
  let email = snapshotEmail;
  if (payout.payoutMethodId) {
    if (!method) issues.push('The saved PayPal payout method of this payout no longer exists.');
    else {
      if (method.type !== 'paypal') issues.push('The attached payout method is not a PayPal method.');
      if (method.status !== 'active') issues.push('The publisher replaced or removed this payout method after requesting the payout.');
      const methodEmail = String(method.paypalEmail || '').trim().toLowerCase();
      if (snapshotEmail && methodEmail && snapshotEmail !== methodEmail) {
        issues.push(`The PayPal email changed after the payout was requested (requested: ${snapshotEmail}, now: ${methodEmail}). Confirm with the publisher.`);
      }
      email = snapshotEmail || methodEmail;
    }
  }
  if (!email) issues.push('No PayPal email is recorded for this payout.');
  else if (!EMAIL_PATTERN.test(email) || email.length > 127) issues.push(`"${email}" is not a valid PayPal email address.`);

  if (issues.length === 0) result.receiver = email;
  return result;
}

// ---------------------------------------------------------------------------
// Review box builders
// ---------------------------------------------------------------------------

const REJECTION_TEXT: Record<string, string> = {
  INSUFFICIENT_FUNDS: 'The Linkwatcher PayPal balance is too low for this payout. Add funds to the PayPal balance, then retry.',
  SPENDING_LIMIT_EXCEEDED: 'The PayPal account has reached its sending limit.',
  TRANSACTION_LIMIT_EXCEEDED: 'This payout is above the PayPal account transaction limit.',
  SENDER_RESTRICTED: 'The Linkwatcher PayPal account is restricted. Open PayPal and resolve the limitation.',
  SENDER_LOCKED: 'The Linkwatcher PayPal account is locked. Open PayPal and resolve it.',
  SENDER_EMAIL_UNCONFIRMED: 'The Linkwatcher PayPal account email is not confirmed.',
  REQUIRED_SCOPE_MISSING: 'This PayPal app is not allowed to send payouts (the payouts permission is missing).',
  RATE_LIMIT_REACHED: 'PayPal is rate limiting requests. Retry in a minute.',
  ACCOUNT_RESTRICTED: 'The Linkwatcher PayPal account is restricted. Open PayPal and resolve the limitation.',
  AUTHORIZATION_ERROR: 'PayPal refused the request: this PayPal app is not allowed to send payouts (Payouts must be enabled for the account and the app).',
  NOT_AUTHORIZED: 'PayPal refused the request: this PayPal app is not allowed to send payouts.',
  PERMISSION_DENIED: 'PayPal refused the request: this PayPal app is not allowed to send payouts.',
};

function reviewFromRejection(res: Extract<PaypalResult<any>, { kind: 'rejected' }>): GatewayReview {
  const details: string[] = [];
  for (const d of res.details || []) {
    const field = String(d?.field || '').replace(/^items\[0\]\./, '');
    const issue = String(d?.issue || d?.description || '');
    if (field || issue) details.push([field, issue].filter(Boolean).join(': '));
  }
  if (res.debugId) details.push(`PayPal debug id: ${res.debugId}`);
  let title = 'PayPal rejected the payout';
  let message = `Nothing was sent. PayPal said: ${res.message} (${res.name}). Retry, or pay manually.`;
  if (REJECTION_TEXT[res.name]) {
    message = `Nothing was sent. ${REJECTION_TEXT[res.name]}`;
    if (res.name === 'INSUFFICIENT_FUNDS') title = 'PayPal balance is too low';
  } else if (res.status === 401 || res.status === 403 || res.name === 'invalid_client' || res.name === 'LOGIN_FAILED') {
    title = 'PayPal refused the API credentials';
    message = `Nothing was sent. The PayPal client id / secret are wrong or not allowed to send payouts: ${res.message} (${res.name}).`;
  } else if (res.name === 'LOGIN_UNREACHABLE') {
    title = 'Could not reach PayPal';
    message = `Nothing was sent. ${res.message} Retry in a moment, or pay manually.`;
  } else if (res.name === 'VALIDATION_ERROR') {
    title = 'PayPal rejected the payout details';
    message = 'Nothing was sent. Fix what is listed below, then retry, or pay manually.';
  }
  return { code: `rejected:${res.name}`, title, message, details, manualAllowed: true, canRetry: true, at: nowIso() };
}

function reviewUnknown(reason: string): GatewayReview {
  return {
    code: 'outcome_unknown',
    title: 'No clear answer from PayPal',
    message:
      'The payout request was sent but no answer came back, so it may or may not exist. Do NOT pay manually. Press "Retry automatic payout": it sends the same request id again, and PayPal either creates the payout once or reports the one that already exists. It cannot pay twice.',
    details: [reason],
    manualAllowed: false,
    canRetry: true,
    at: nowIso(),
  };
}

function statusOf(batch: PaypalPayoutBatch): string {
  const item = batch.items?.[0];
  if (item?.transaction_status) return String(item.transaction_status).toUpperCase();
  return `BATCH_${String(batch.batch_header?.batch_status || 'PENDING').toUpperCase()}`;
}

function reviewForBatch(batch: PaypalPayoutBatch, payout: any, status: string): GatewayReview | null {
  const item = batch.items?.[0];
  const receiver = item?.payout_item?.receiver || payout.gatewayData?.receiver || 'the recipient';
  const err = item?.errors;
  const errLine = err?.message ? `PayPal: ${err.message}${err.name ? ` (${err.name})` : ''}` : null;

  if (PAYPAL_DEAD_STATUSES.has(status)) {
    // Settled by the admin (completed by hand, or rejected): a dead payout changes nothing.
    if (payout.status === 'failed') return null;
    if (payout.status === 'completed' && payout.gatewayStatus !== PAYPAL_PAID_STATUS) return null;
    const wasCompleted = payout.status === 'completed';
    const what: Record<string, string> = {
      FAILED: 'failed',
      RETURNED: 'was returned (not claimed, or cancelled)',
      REFUNDED: 'was refunded by the recipient',
      REVERSED: 'was reversed by PayPal',
      BLOCKED: 'was blocked by PayPal',
      BATCH_DENIED: 'was denied by PayPal',
      BATCH_CANCELED: 'was cancelled',
    };
    const details: string[] = [];
    if (errLine) details.push(errLine);
    details.push('The money is back in (or never left) the Linkwatcher PayPal balance. PayPal may keep its fee.');
    return {
      code: `payout_${status.toLowerCase()}`,
      title: wasCompleted ? `PayPal payout to ${receiver} was reported paid, then ${what[status] || 'failed'}` : `PayPal payout to ${receiver} ${what[status] || 'failed'}`,
      message: wasCompleted
        ? 'The publisher did NOT keep this money. The payout is back in processing: retry the automatic payout or pay manually.'
        : 'The publisher was not paid. Retry the automatic payout, or pay manually and complete the payout yourself.',
      details,
      manualAllowed: true,
      canRetry: true,
      at: nowIso(),
    };
  }

  if (status === 'UNCLAIMED') {
    return {
      code: 'payout_unclaimed',
      title: `${receiver} has no PayPal account to receive this payout`,
      message:
        'The money left the Linkwatcher PayPal balance and is waiting to be claimed. PayPal emailed the recipient a link to sign up. If it is not claimed within 30 days, PayPal returns it.',
      details: [
        ...(errLine ? [errLine] : []),
        'Ask the publisher to claim it, or to give the PayPal email of an existing account.',
        'To stop it now, press "Cancel unclaimed payout": the money returns to your PayPal and you can retry or pay manually.',
        'Do not pay manually while this is unclaimed: the publisher could still claim it.',
      ],
      manualAllowed: false,
      canRetry: false,
      canCancel: true,
      at: nowIso(),
    };
  }

  if (status === 'ONHOLD') {
    return {
      code: 'payout_onhold',
      title: 'PayPal is holding this payout for review',
      message: 'PayPal put this payout on hold. It is released or returned once PayPal finishes its review. Check the PayPal account for a notice or a request for information.',
      details: [...(errLine ? [errLine] : []), 'Do not pay manually while it is on hold: it could still be released.'],
      manualAllowed: false,
      canRetry: false,
      at: nowIso(),
    };
  }

  // What was sent must be what this payout asked for.
  const expected = round2(Number(payout.gatewayData?.amount) || 0);
  const sent = item?.payout_item?.amount?.value != null ? Number(item.payout_item.amount.value) : null;
  const expectedReceiver = String(payout.gatewayData?.receiver || '').toLowerCase();
  const sentReceiver = String(item?.payout_item?.receiver || '').toLowerCase();
  if ((sent != null && expected > 0 && Math.abs(sent - expected) > 0.009) || (sentReceiver && expectedReceiver && sentReceiver !== expectedReceiver)) {
    return {
      code: 'payout_mismatch',
      title: 'PayPal payout differs from this payout',
      message: `PayPal reports ${sent != null ? usd(sent) : 'an unknown amount'} to ${sentReceiver || 'an unknown receiver'}, but this payout is ${usd(expected)} to ${expectedReceiver}. Check the payout in PayPal.`,
      details: ['Do not pay manually until this is understood.'],
      manualAllowed: false,
      canRetry: false,
      at: nowIso(),
    };
  }
  return null;
}

function snapshot(batch: PaypalPayoutBatch, status: string) {
  const item = batch.items?.[0];
  return {
    provider: 'paypal',
    batchId: batch.batch_header?.payout_batch_id || null,
    batchStatus: batch.batch_header?.batch_status || null,
    itemId: item?.payout_item_id || null,
    shortReference: item?.transaction_id || batch.batch_header?.payout_batch_id || null,
    status,
    receiver: item?.payout_item?.receiver || null,
    walletCharged: item?.payout_item?.amount?.value != null ? Number(item.payout_item.amount.value) : null,
    sourceCurrency: item?.payout_item?.amount?.currency || 'USD',
    feeAmount: item?.payout_item_fee?.value != null ? Number(item.payout_item_fee.value) : null,
    feeCurrency: item?.payout_item_fee?.currency || null,
    feePaidBy: 'PAYER',
    failureCode: item?.errors?.name || null,
    failureMessage: item?.errors?.message || null,
    timeProcessed: item?.time_processed || null,
  };
}

// ---------------------------------------------------------------------------
// Applying PayPal's answer to the payout row (idempotent)
// ---------------------------------------------------------------------------

export async function applyPaypalBatch(payout: any, batch: PaypalPayoutBatch, source: 'api' | 'webhook' | 'sync') {
  const status = statusOf(batch);
  const item = batch.items?.[0];
  const batchId = String(batch.batch_header?.payout_batch_id || payout.gatewayTransferId || '');
  const data: Record<string, any> = { ...(payout.gatewayData || {}), transfer: snapshot(batch, status) };
  // Once the payout is dead, a retry must create a new one under a new request id.
  if (PAYPAL_DEAD_STATUSES.has(status)) data.reuseRequestId = false;

  const patch: Record<string, any> = {
    gatewayProvider: PAYPAL_GATEWAY,
    gatewayTransferId: batchId,
    gatewayStatus: status,
    gatewayData: data,
    gatewayUpdatedAt: nowIso(),
  };
  // The PayPal transaction id once it exists (what the admin used to paste), else the batch id.
  patch.transactionId = item?.transaction_id || batchId;

  let review = reviewForBatch(batch, payout, status);
  let nextStatus: string = payout.status;

  if (status === PAYPAL_PAID_STATUS && !review) {
    if (payout.status === 'processing' || payout.status === 'pending') {
      nextStatus = 'completed';
      patch.status = 'completed';
      patch.processedAt = nowIso();
      patch.notes = 'PayPal LW (auto)';
    } else if (payout.status === 'completed' && payout.gatewayStatus !== PAYPAL_PAID_STATUS) {
      review = {
        code: 'paid_after_manual',
        title: 'The PayPal payout was PAID after this payout was completed manually',
        message: 'If you also paid this publisher by hand, they were paid twice. Check and recover the extra payment.',
        details: [],
        manualAllowed: false,
        canRetry: false,
        at: nowIso(),
      };
    } else if (payout.status === 'failed') {
      review = {
        code: 'paid_after_failed',
        title: 'The PayPal payout was PAID after this payout was rejected',
        message: 'The publisher received the money AND got the payout refunded to their balance. Deduct the refund from their balance.',
        details: [],
        manualAllowed: false,
        canRetry: false,
        at: nowIso(),
      };
    }
  } else if (PAYPAL_DEAD_STATUSES.has(status)) {
    // Reopen ONLY a payout this PayPal payout completed (paid, then refunded / reversed).
    if (payout.status === 'completed' && payout.gatewayStatus === PAYPAL_PAID_STATUS) {
      nextStatus = 'processing';
      patch.status = 'processing';
      patch.processedAt = null;
    }
  }
  patch.gatewayReview = review;

  const { data: rows, error } = await supabase.from('publisher_payouts').update(patch).eq('_id', payout._id).eq('status', payout.status).select('_id');
  if (error) throw error;
  if (!rows || rows.length === 0) {
    // Status changed concurrently (admin acted): store the gateway facts only.
    const { status: _s, processedAt: _p, notes: _n, ...factsOnly } = patch;
    const { error: e2 } = await supabase.from('publisher_payouts').update(factsOnly).eq('_id', payout._id);
    if (e2) throw e2;
    nextStatus = 'changed_concurrently';
  }

  const changed = payout.gatewayStatus !== status || nextStatus !== payout.status;
  if (changed) {
    await event(payout._id, source, 'payout.state', status, {
      batchId,
      transactionId: item?.transaction_id || null,
      payoutStatusBefore: payout.status,
      payoutStatusAfter: nextStatus,
      review: review?.code || null,
    });
  }
  return { payoutStatus: nextStatus, gatewayStatus: status, review, changed };
}

/** The batch must be the one this payout's current attempt created. */
function batchBelongsTo(payout: any, batch: PaypalPayoutBatch): boolean {
  const senderBatchId = batch.batch_header?.sender_batch_header?.sender_batch_id;
  return Boolean(senderBatchId) && senderBatchId === payout.gatewayRequestId;
}

// ---------------------------------------------------------------------------
// Start / retry
// ---------------------------------------------------------------------------

export async function startPaypalPayout(payout: any, adminEmail: string, retry: boolean): Promise<StartOutcome> {
  const payoutId = String(payout._id);
  const unanswered = payout.gatewayProvider === PAYPAL_GATEWAY && (payout.gatewayStatus === STATUS_UNKNOWN || payout.gatewayStatus === STATUS_SENDING);

  if (!retry) {
    if (payout.status !== 'pending') return { ok: false, httpStatus: 409, error: `This payout is already ${payout.status}.` };
  } else {
    if (payout.status !== 'processing') return { ok: false, httpStatus: 409, error: `Cannot retry a ${payout.status} payout.` };
    // An unanswered request is the one live state that may be retried: the same
    // request id is sent again, so PayPal cannot create a second payout.
    if (!unanswered && transferMayStillPay(payout)) {
      return { ok: false, httpStatus: 409, error: 'A PayPal payout for this request may still be paid. Check its status first.' };
    }
    if (payout.gatewayProvider === PAYPAL_GATEWAY && payout.gatewayReview && payout.gatewayReview.canRetry !== true) {
      return { ok: false, httpStatus: 409, error: 'This payout cannot be retried automatically. Pay it manually.' };
    }
    if (!paypalAutomationEnabled()) return { ok: false, httpStatus: 409, error: 'Automatic PayPal payouts are switched off.' };
  }

  const pre = await runPreflight(payout);
  const previousAttempt = Number(payout.gatewayAttempt || 0);

  // ---- Automation off: exactly the old behaviour ----
  if (pre.manualOnly) {
    const { data: rows, error } = await supabase.from('publisher_payouts').update({ status: 'processing' }).eq('_id', payoutId).eq('status', 'pending').select('_id');
    if (error) throw error;
    if (!rows?.length) return { ok: false, httpStatus: 409, error: 'This payout was already picked up.' };
    return { ok: true, mode: 'manual', message: 'Marked as processing. Pay it manually and complete it.' };
  }

  // ---- Not sendable: processing + review box, PayPal is not called ----
  // (Never downgrade an unanswered request to "not sent": it may exist at PayPal.)
  if (!pre.receiver) {
    if (unanswered) return { ok: false, httpStatus: 409, error: `Cannot retry yet: ${pre.issues.join(' ')}` };
    const review: GatewayReview = {
      code: 'preflight',
      title: 'Not sent automatically',
      message: 'Nothing was sent to PayPal. Fix what is listed below and retry, or pay manually and complete the payout yourself.',
      details: pre.issues,
      manualAllowed: true,
      canRetry: true,
      at: nowIso(),
    };
    let claim = supabase
      .from('publisher_payouts')
      .update({
        status: 'processing',
        gatewayProvider: PAYPAL_GATEWAY,
        gatewayStatus: STATUS_NOT_SENT,
        gatewayReview: review,
        gatewayData: { ...(payout.gatewayData || {}), amount: pre.amount, startedBy: adminEmail, startedAt: nowIso() },
        gatewayUpdatedAt: nowIso(),
      })
      .eq('_id', payoutId)
      .eq('status', retry ? 'processing' : 'pending');
    if (retry) claim = claim.eq('gatewayAttempt', previousAttempt);
    const { data: rows, error } = await claim.select('_id');
    if (error) throw error;
    if (!rows?.length) return { ok: false, httpStatus: 409, error: 'This payout was already picked up.' };
    await event(payoutId, 'admin', retry ? 'retry.blocked' : 'start.blocked', STATUS_NOT_SENT, { issues: pre.issues, admin: adminEmail });
    return { ok: true, mode: 'review', message: 'Not sent automatically. See the review box.' };
  }

  // ---- Claim ----
  // A new request id only when the previous attempt is proven dead or was
  // cleanly rejected; an unanswered attempt is re-sent under the SAME id.
  const reuse = retry && !gatewayIsDead(payout) && payout.gatewayData?.reuseRequestId === true && Boolean(payout.gatewayRequestId);
  if (reuse) {
    // Same id means same payout: the receiver and amount must not have changed.
    const before = payout.gatewayData || {};
    if (String(before.receiver || '').toLowerCase() !== pre.receiver || round2(Number(before.amount) || 0) !== pre.amount) {
      return { ok: false, httpStatus: 409, error: 'The payout details changed since the unanswered request. Do not retry: check PayPal for the earlier payout first.' };
    }
  }
  const attempt = reuse ? previousAttempt : previousAttempt + 1;
  const requestId = reuse ? String(payout.gatewayRequestId) : `lwp-${payoutId}-${attempt}`;
  const previousTransfers = [...(payout.gatewayData?.previousTransfers || [])];
  if (payout.gatewayTransferId && !reuse) {
    previousTransfers.push({ transferId: payout.gatewayTransferId, status: payout.gatewayStatus, shortReference: payout.gatewayData?.transfer?.shortReference || null });
  }

  let claim = supabase
    .from('publisher_payouts')
    .update({
      status: 'processing',
      gatewayProvider: PAYPAL_GATEWAY,
      gatewayRequestId: requestId,
      gatewayTransferId: null,
      gatewayAttempt: attempt,
      gatewayStatus: STATUS_SENDING,
      gatewayReview: null,
      gatewayData: { amount: pre.amount, receiver: pre.receiver, startedBy: adminEmail, startedAt: nowIso(), attempt, reuseRequestId: true, previousTransfers },
      gatewayUpdatedAt: nowIso(),
    })
    .eq('_id', payoutId)
    .eq('status', retry ? 'processing' : 'pending');
  if (retry) claim = claim.eq('gatewayAttempt', previousAttempt);
  const { data: claimed, error: claimError } = await claim.select('*');
  if (claimError) throw claimError;
  if (!claimed?.length) return { ok: false, httpStatus: 409, error: 'This payout was already picked up.' };
  const row = claimed[0];

  await event(payoutId, 'admin', retry ? 'retry.sending' : 'start.sending', STATUS_SENDING, { requestId, amount: pre.amount, receiver: pre.receiver, admin: adminEmail });

  // ---- The one and only write to PayPal ----
  const res = await createPayout(
    {
      senderBatchId: requestId,
      receiverEmail: pre.receiver,
      amountUsd: pre.amount,
      note: 'Linkwatcher publisher payout',
      emailSubject: 'You have a payout from Linkwatcher',
      emailMessage: 'Your Linkwatcher publisher payout has been sent to your PayPal account.',
    },
    6500
  );
  return settleCreate(row, res, requestId);
}

async function settleCreate(row: any, res: PaypalResult<PaypalPayoutBatch>, requestId: string): Promise<StartOutcome> {
  if (res.kind === 'ok' && res.data?.batch_header?.payout_batch_id) {
    const applied = await applyPaypalBatch(row, res.data, 'api');
    if (applied.review) return { ok: true, mode: 'review', message: applied.review.title };
    return { ok: true, mode: 'sent', message: `Sent through PayPal (${res.data.batch_header.payout_batch_id}). It completes on its own once PayPal confirms it is paid.` };
  }

  if (res.kind === 'rejected') {
    // The request id was already used: the payout exists. Attach it.
    const existingId = existingBatchIdFromDuplicate(res);
    if (existingId) {
      const existing = await getPayoutBatch(existingId);
      if (existing.kind === 'ok' && existing.data?.batch_header?.payout_batch_id && batchBelongsTo(row, existing.data)) {
        const applied = await applyPaypalBatch(row, existing.data, 'api');
        if (applied.payoutStatus === 'completed') return { ok: true, mode: 'completed', message: 'Already paid by the earlier request. Completed.' };
        return { ok: true, mode: applied.review ? 'review' : 'sent', message: `Attached to the existing PayPal payout ${existingId}.` };
      }
      // It exists but could not be read: keep the id so the status check can.
      await supabase.from('publisher_payouts').update({ gatewayTransferId: existingId }).eq('_id', row._id);
      await setNoTransferState({ ...row, gatewayTransferId: existingId }, 'BATCH_PENDING', null, {}, PAYPAL_GATEWAY);
      return { ok: true, mode: 'sent', message: `A PayPal payout already exists for this request (${existingId}). Check its status.` };
    }
    // Clean rejection: nothing was created, so the next attempt gets a new request id.
    const review = reviewFromRejection(res);
    await setNoTransferState(row, STATUS_NOT_SENT, review, { reuseRequestId: false }, PAYPAL_GATEWAY);
    await event(row._id, 'api', 'create.rejected', STATUS_NOT_SENT, { name: res.name, message: res.message, status: res.status });
    return { ok: true, mode: 'review', message: review.title };
  }

  const reason = res.kind === 'unknown' ? res.reason : 'PayPal returned an empty answer';
  await setNoTransferState(row, STATUS_UNKNOWN, reviewUnknown(reason), {}, PAYPAL_GATEWAY);
  await event(row._id, 'api', 'create.unknown', STATUS_UNKNOWN, { reason, requestId });
  return { ok: true, mode: 'unknown', message: 'No clear answer from PayPal. Press Retry: it is safe, the same request id is used.' };
}

// ---------------------------------------------------------------------------
// Status check (button, page load, webhook) and cancel
// ---------------------------------------------------------------------------

export async function syncPaypalPayout(payout: any, source: 'sync' | 'webhook' = 'sync'): Promise<{ changed: boolean; note: string }> {
  if (payout.gatewayTransferId) {
    const res = await getPayoutBatch(payout.gatewayTransferId);
    if (res.kind !== 'ok' || !res.data?.batch_header) {
      return { changed: false, note: res.kind === 'rejected' ? `PayPal: ${res.message}` : 'PayPal did not answer' };
    }
    if (!batchBelongsTo(payout, res.data)) return { changed: false, note: 'That PayPal payout belongs to an earlier attempt' };
    const applied = await applyPaypalBatch(payout, res.data, source);
    return { changed: applied.changed, note: `PayPal status: ${applied.gatewayStatus.replace(/^BATCH_/, '').toLowerCase()}` };
  }
  // The create call was cut off before any answer was stored.
  if (payout.gatewayStatus === STATUS_SENDING) {
    const age = Date.now() - (Date.parse(payout.gatewayData?.startedAt || '') || 0);
    if (age > 30_000) {
      await setNoTransferState(payout, STATUS_UNKNOWN, reviewUnknown('The request to PayPal was cut off before an answer arrived.'), {}, PAYPAL_GATEWAY);
      return { changed: true, note: 'No answer was received. Press Retry (safe).' };
    }
    return { changed: false, note: 'The request is still being sent.' };
  }
  if (payout.gatewayStatus === STATUS_UNKNOWN) {
    return { changed: false, note: 'PayPal cannot be asked about an unanswered request. Press "Retry automatic payout": it is safe.' };
  }
  return { changed: false, note: 'nothing to check' };
}

/** Cancel an UNCLAIMED payout: the money returns to our PayPal and the payout becomes retryable. */
export async function cancelUnclaimedPaypalPayout(payoutId: string, adminEmail: string): Promise<{ ok: boolean; httpStatus: number; message: string }> {
  const { data: payout, error } = await supabase.from('publisher_payouts').select('*').eq('_id', payoutId).maybeSingle();
  if (error) throw error;
  if (!payout) return { ok: false, httpStatus: 404, message: 'Payout not found' };
  if (payout.gatewayProvider !== PAYPAL_GATEWAY || !payout.gatewayTransferId) return { ok: false, httpStatus: 409, message: 'This payout has no PayPal payout to cancel.' };

  // Decide from PayPal's current answer, not from what we stored.
  const fresh = await getPayoutBatch(payout.gatewayTransferId);
  if (fresh.kind !== 'ok' || !batchBelongsTo(payout, fresh.data)) return { ok: false, httpStatus: 502, message: 'Could not read the payout from PayPal. Try again.' };
  const item = fresh.data.items?.[0];
  if (statusOf(fresh.data) !== 'UNCLAIMED' || !item?.payout_item_id) {
    await applyPaypalBatch(payout, fresh.data, 'sync');
    return { ok: false, httpStatus: 409, message: 'This payout is no longer unclaimed, so it cannot be cancelled.' };
  }
  // PayPal only accepts a cancel once it has finished processing the batch.
  if (String(fresh.data.batch_header?.batch_status || '').toUpperCase() !== 'SUCCESS') {
    return { ok: false, httpStatus: 409, message: 'PayPal is still processing this payout. Try the cancel again in a minute.' };
  }

  const res = await cancelUnclaimedItem(item.payout_item_id);
  await event(payoutId, 'admin', 'cancel.unclaimed', 'UNCLAIMED', { admin: adminEmail, result: res.kind, itemId: item.payout_item_id });
  // Whatever the answer, read the truth back.
  const after = await getPayoutBatch(payout.gatewayTransferId);
  if (after.kind === 'ok' && batchBelongsTo(payout, after.data)) {
    const { data: current } = await supabase.from('publisher_payouts').select('*').eq('_id', payoutId).maybeSingle();
    const applied = await applyPaypalBatch(current || payout, after.data, 'sync');
    if (PAYPAL_DEAD_STATUSES.has(applied.gatewayStatus)) return { ok: true, httpStatus: 200, message: 'Cancelled. The money returns to your PayPal balance. Retry or pay manually.' };
  }
  if (res.kind === 'rejected' && res.name === 'BATCH_NOT_COMPLETED') {
    return { ok: false, httpStatus: 409, message: 'PayPal is still processing this payout. Try the cancel again in a minute.' };
  }
  if (res.kind === 'rejected') return { ok: false, httpStatus: 409, message: `PayPal refused the cancel: ${res.message} (${res.name})` };
  return { ok: false, httpStatus: 502, message: 'PayPal did not confirm the cancel yet. Check the status in a minute.' };
}
