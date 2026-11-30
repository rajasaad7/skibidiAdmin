// SANDBOX end-to-end suite for the Airwallex payout automation (fake money).
// Uses temporary payout rows on the publisher TEST account, never touches any
// ledger / balance, and removes everything it created.
import crypto from 'crypto';
import { supabase } from '@/lib/supabase';
import { airwallexIsSandbox, createTransfer, findTransferByRequestId, getTransfer, simulateTransferTransition, verifyWebhookSignature } from '@/lib/airwallex';
import { startAutomaticPayout, syncPayout, syncOpenPayouts, transferMayStillPay, buildTransferPayload } from '@/lib/payoutGateway';

if (!airwallexIsSandbox()) throw new Error('sandbox only');
process.env.AIRWALLEX_PAYOUTS_ENABLED = 'true';

const TEST_USER = 'e6e1b82b-46e9-4c2d-9557-6fb2da6f2802';
const ADMIN = 'e2e-suite';
let pass = 0;
let fail = 0;
const check = (name: string, ok: any, extra: any = '') => {
  if (ok) pass += 1;
  else fail += 1;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok ? '' : `  -> ${typeof extra === 'string' ? extra : JSON.stringify(extra)}`}`);
};

function pkIban(account: string, bank = 'MEZN') {
  const bban = bank + account;
  const n = (bban + 'PK00').split('').map((c) => (c >= 'A' && c <= 'Z' ? String(c.charCodeAt(0) - 55) : c)).join('');
  let r = 0;
  for (const d of n) r = (r * 10 + Number(d)) % 97;
  return `PK${String(98 - r).padStart(2, '0')}${bban}`;
}

const created = { payouts: [] as string[], methods: [] as string[] };
const load = async (id: string) => (await supabase.from('publisher_payouts').select('*').eq('_id', id).single()).data as any;

async function makeMethod(over: Record<string, any> = {}) {
  const _id = crypto.randomUUID();
  const { error } = await supabase.from('publisher_payout_methods').insert({
    _id, userId: TEST_USER, type: 'bank', label: 'E2E TEST', isDefault: false, status: 'active', beneficiaryType: 'personal',
    accountHolderName: 'Test Publisher', currency: 'PKR', bankCountry: 'PK', iban: pkIban('0001234567890123'), bankName: 'Meezan Bank', ...over,
  });
  if (error) throw error;
  created.methods.push(_id);
  return _id;
}
async function makePayout(methodId: string | null, over: Record<string, any> = {}) {
  const _id = crypto.randomUUID();
  const { error } = await supabase.from('publisher_payouts').insert({
    _id, userId: TEST_USER, amount: 25, paymentMethod: 'bank_transfer', status: 'pending', notes: 'E2E TEST', transactionId: `PAY_E2E_${_id.slice(0, 6)}`,
    payoutFee: 0, amountReceived: 25, payoutMethodId: methodId, ...over,
  });
  if (error) throw error;
  created.payouts.push(_id);
  return _id;
}
async function walkTo(transferId: string, target: 'PAID' | 'SENT') {
  for (const next of ['PROCESSING', 'SENT', 'PAID']) {
    const now = await getTransfer(transferId);
    if (now.kind !== 'ok') throw new Error('cannot read transfer');
    const order = ['SCHEDULED', 'PROCESSING', 'SENT', 'PAID'];
    if (order.indexOf(now.data.status) >= order.indexOf(next)) { if (next === target) return; continue; }
    const r = await simulateTransferTransition(transferId, next);
    if (r.kind !== 'ok') throw new Error(`simulate ${next}: ${JSON.stringify(r)}`);
    if (next === target) return;
  }
}
async function failTransfer(transferId: string, type: string) {
  for (let i = 0; i < 3; i += 1) {
    const r = await simulateTransferTransition(transferId, 'FAILED', type);
    if (r.kind === 'ok') return true;
    const now = await getTransfer(transferId);
    if (now.kind === 'ok' && ['FAILED', 'CANCELLED'].includes(now.data.status)) return true;
    if (now.kind === 'ok' && now.data.status === 'PROCESSING') await simulateTransferTransition(transferId, 'SENT');
  }
  return false;
}
const waitDead = async (transferId: string) => {
  for (let i = 0; i < 10; i += 1) {
    const now = await getTransfer(transferId);
    if (now.kind === 'ok' && ['FAILED', 'CANCELLED'].includes(now.data.status)) return now.data.status;
    await new Promise((r) => setTimeout(r, 1500));
  }
  return 'timeout';
};

const main = async () => {
  const { data: user } = await supabase.from('users').select('"billingInfo"').eq('_id', TEST_USER).single();
  const originalBilling = user?.billingInfo;
  const { data: kycRows } = await supabase.from('publisher_kyc_tasks').select('_id, status').eq('userId', TEST_USER);
  const setKyc = async (status: string | null) => {
    for (const k of kycRows || []) await supabase.from('publisher_kyc_tasks').update({ status: status || k.status }).eq('_id', k._id);
  };

  try {
    await supabase.from('users').update({ billingInfo: { ...originalBilling, address: 'House 12 Street 4 Gulberg', city: 'Lahore', postalCode: '54000', country: 'PK', state: 'Punjab' } }).eq('_id', TEST_USER);
    const mOk = await makeMethod();

    // ---- S1: blocked by an open KYC task -> review box, nothing sent ----
    const p1 = await makePayout(mOk);
    let r: any = await startAutomaticPayout(p1, ADMIN, false);
    let row = await load(p1);
    check('S1 KYC open: goes to review', r.ok && r.mode === 'review', r);
    check('S1 status processing + NOT_SENT', row.status === 'processing' && row.gatewayStatus === 'NOT_SENT', [row.status, row.gatewayStatus]);
    check('S1 review lists the KYC problem', (row.gatewayReview?.details || []).some((d: string) => /KYC/.test(d)), row.gatewayReview);
    check('S1 review allows manual + retry', row.gatewayReview?.manualAllowed === true && row.gatewayReview?.canRetry === true);
    check('S1 no request id / no transfer', !row.gatewayRequestId && !row.gatewayTransferId);
    check('S1 not a live transfer', transferMayStillPay(row) === false);

    // ---- S1b: KYC done, retry -> sent ----
    await setKyc('completed');
    r = await startAutomaticPayout(p1, ADMIN, true);
    row = await load(p1);
    check('S1b retry sends', r.ok && r.mode === 'sent', r);
    check('S1b transfer id + request id attempt 1', !!row.gatewayTransferId && row.gatewayRequestId === `lwp-${p1}-1` && row.gatewayAttempt === 1, [row.gatewayRequestId, row.gatewayAttempt]);
    check('S1b transaction id is the Airwallex reference', /^P\d{6}-/.test(row.transactionId || ''), row.transactionId);
    check('S1b review cleared, still processing', row.status === 'processing' && row.gatewayReview === null);
    check('S1b live transfer', transferMayStillPay(row) === true);
    const t1 = await getTransfer(row.gatewayTransferId);
    check('S1b wallet charged exactly 25 USD, fee by recipient', t1.kind === 'ok' && t1.data.amount_payer_pays === 25 && t1.data.fee_paid_by === 'BENEFICIARY' && t1.data.transfer_currency === 'PKR', t1.kind === 'ok' ? [t1.data.amount_payer_pays, t1.data.fee_paid_by] : t1);

    // second start on a processing payout
    r = await startAutomaticPayout(p1, ADMIN, false);
    check('S1b second start refused', r.ok === false && r.httpStatus === 409, r);
    r = await startAutomaticPayout(p1, ADMIN, true);
    check('S1b retry refused while transfer is live', r.ok === false && r.httpStatus === 409, r);

    // ---- S1c: paid -> completed ----
    await walkTo(row.gatewayTransferId, 'SENT');
    await syncPayout(await load(p1));
    row = await load(p1);
    check('S1c SENT keeps processing, no review', row.status === 'processing' && row.gatewayStatus === 'SENT' && !row.gatewayReview, [row.status, row.gatewayStatus]);
    await walkTo(row.gatewayTransferId, 'PAID');
    await syncPayout(await load(p1));
    row = await load(p1);
    check('S1c PAID completes the payout', row.status === 'completed' && !!row.processedAt && row.gatewayStatus === 'PAID', [row.status, row.gatewayStatus]);
    check('S1c applying PAID again is a no-op', (await syncPayout(await load(p1))).changed === false);

    // ---- S1d: returned after PAID -> back to processing with review ----
    const firstTransfer = row.gatewayTransferId;
    check('S1d simulate bank return', await failTransfer(firstTransfer, 'BENEFICIARY_BANK_RETURNED'));
    await waitDead(firstTransfer);
    const sweep = await syncOpenPayouts();
    row = await load(p1);
    check('S1d sweep picked it up', sweep.changed >= 1, sweep);
    check('S1d back to processing', row.status === 'processing' && row.processedAt === null, [row.status, row.gatewayStatus]);
    check('S1d review explains + retryable', /reported paid/.test(row.gatewayReview?.title || '') && row.gatewayReview?.canRetry && row.gatewayReview?.manualAllowed, row.gatewayReview);
    check('S1d dead transfer is not live', transferMayStillPay(row) === false);

    // ---- S1e: retry after a dead transfer uses a NEW request id ----
    r = await startAutomaticPayout(p1, ADMIN, true);
    row = await load(p1);
    check('S1e retry sends again', r.ok && r.mode === 'sent', r);
    check('S1e new request id (attempt 2) and new transfer', row.gatewayRequestId === `lwp-${p1}-2` && row.gatewayTransferId && row.gatewayTransferId !== firstTransfer, [row.gatewayRequestId]);
    check('S1e previous transfer kept for audit', (row.gatewayData?.previousTransfers || []).some((x: any) => x.transferId === firstTransfer));
    await walkTo(row.gatewayTransferId, 'PAID');
    await syncPayout(await load(p1));
    row = await load(p1);
    check('S1e completes', row.status === 'completed');

    // ---- S2: two clicks at the same moment -> exactly one transfer ----
    const p2 = await makePayout(mOk);
    const both = await Promise.all([startAutomaticPayout(p2, ADMIN, false), startAutomaticPayout(p2, ADMIN, false)]);
    const sent = both.filter((x: any) => x.ok).length;
    const refused = both.filter((x: any) => !x.ok && x.httpStatus === 409).length;
    check('S2 concurrent start: one wins, one refused', sent === 1 && refused === 1, both);
    row = await load(p2);
    const dup = await createTransfer({ request_id: row.gatewayRequestId, source_currency: 'USD', source_amount: '25.00', transfer_currency: 'PKR', reason: 'other_services', reference: 'x', beneficiary_id: 'x' });
    check('S2 Airwallex refuses the same request id', dup.kind === 'rejected' && /duplicate|validation/.test(dup.code), dup);

    // ---- S7: fails before being paid ----
    check('S7 simulate failure', await failTransfer(row.gatewayTransferId, 'INVALID_ACCOUNT_NAME_OR_NUMBER'));
    await waitDead(row.gatewayTransferId);
    await syncPayout(await load(p2));
    row = await load(p2);
    check('S7 stays processing with review', row.status === 'processing' && !!row.gatewayReview && row.gatewayReview.manualAllowed && row.gatewayReview.canRetry, [row.status, row.gatewayReview]);
    check('S7 review carries the Airwallex reason', (row.gatewayReview?.details || []).some((d: string) => /Reason:/.test(d)), row.gatewayReview?.details);

    // ---- S3: bad IBAN ----
    const mBad = await makeMethod({ iban: 'PK00MEZN0001234567890123' });
    const p3 = await makePayout(mBad);
    r = await startAutomaticPayout(p3, ADMIN, false);
    row = await load(p3);
    check('S3 bad IBAN: review, nothing sent', r.mode === 'review' && row.gatewayStatus === 'NOT_SENT' && (row.gatewayReview?.details || []).some((d: string) => /IBAN/.test(d)) && !row.gatewayRequestId, row.gatewayReview);

    // ---- S4: corridor not automated ----
    const mUs = await makeMethod({ bankCountry: 'US', currency: 'USD', iban: null, accountNumber: '123456789', routingNumber: '021000021' });
    const p4 = await makePayout(mUs);
    r = await startAutomaticPayout(p4, ADMIN, false);
    row = await load(p4);
    check('S4 US account: review, manual only, no retry', r.mode === 'review' && row.gatewayReview?.canRetry === false && row.gatewayReview?.manualAllowed === true, row.gatewayReview);
    r = await startAutomaticPayout(p4, ADMIN, true);
    check('S4 retry refused', r.ok === false, r);

    // ---- S5: payout that carries the 2 USD payout fee -> we pay the transfer fee ----
    const p5 = await makePayout(mOk, { amount: 27, payoutFee: 2, amountReceived: 25 });
    const pre5 = await buildTransferPayload(await load(p5));
    check('S5 payload: sends 25, fee paid by us', pre5.payload?.source_amount === '25.00' && pre5.payload?.fee_paid_by === 'PAYER' && pre5.walletMax === 27, pre5.payload);
    r = await startAutomaticPayout(p5, ADMIN, false);
    row = await load(p5);
    check('S5 sent, wallet charge within the publisher debit', r.mode === 'sent' && row.gatewayData?.transfer?.walletCharged <= 27 && row.gatewayData?.transfer?.feePaidBy === 'PAYER', row.gatewayData?.transfer);

    // ---- S6: create call cut off (SENDING) but the transfer exists -> attached ----
    const p6 = await makePayout(mOk);
    const reqA = `lwp-${p6}-1`;
    const direct = await createTransfer({ request_id: reqA, ...(await buildTransferPayload(await load(p6))).payload }, 15000);
    await supabase.from('publisher_payouts').update({ status: 'processing', gatewayProvider: 'airwallex', gatewayRequestId: reqA, gatewayAttempt: 1, gatewayStatus: 'SENDING', gatewayData: { amount: 25, walletMax: 25, startedAt: new Date().toISOString(), reuseRequestId: true } }).eq('_id', p6);
    check('S6 SENDING counts as live', transferMayStillPay(await load(p6)) === true);
    await syncPayout(await load(p6));
    row = await load(p6);
    check('S6 cut-off call: transfer found and attached', direct.kind === 'ok' && row.gatewayTransferId === (direct as any).data.id && /^P\d{6}-/.test(row.transactionId), [row.gatewayStatus, row.gatewayTransferId]);

    // ---- S6b: unanswered call, nothing at Airwallex ----
    const p7 = await makePayout(mOk);
    const reqB = `lwp-${p7}-1`;
    await supabase.from('publisher_payouts').update({ status: 'processing', gatewayProvider: 'airwallex', gatewayRequestId: reqB, gatewayAttempt: 1, gatewayStatus: 'UNKNOWN', gatewayReview: { code: 'outcome_unknown', title: 't', message: 'm', details: [], manualAllowed: false, canRetry: false, at: '' }, gatewayData: { amount: 25, walletMax: 25, startedAt: new Date().toISOString(), reuseRequestId: true } }).eq('_id', p7);
    let s = await syncPayout(await load(p7));
    row = await load(p7);
    check('S6b fresh unknown: stays unknown, manual locked', row.gatewayStatus === 'UNKNOWN' && row.gatewayReview?.manualAllowed === false && s.changed === false, [row.gatewayStatus, s]);
    r = await startAutomaticPayout(p7, ADMIN, true);
    check('S6b retry refused while unknown', r.ok === false && r.httpStatus === 409, r);
    await supabase.from('publisher_payouts').update({ gatewayData: { ...row.gatewayData, startedAt: new Date(Date.now() - 11 * 60 * 1000).toISOString() } }).eq('_id', p7);
    s = await syncPayout(await load(p7));
    row = await load(p7);
    check('S6b after 10 min with no transfer: not sent, retryable', row.gatewayStatus === 'NOT_SENT' && row.gatewayReview?.code === 'not_created' && row.gatewayReview?.canRetry, [row.gatewayStatus, row.gatewayReview?.code]);
    r = await startAutomaticPayout(p7, ADMIN, true);
    row = await load(p7);
    check('S6b retry REUSES the same request id', r.ok && row.gatewayRequestId === reqB && row.gatewayAttempt === 1 && !!row.gatewayTransferId, [row.gatewayRequestId, row.gatewayAttempt]);
    const onlyOne = await findTransferByRequestId(reqB);
    check('S6b exactly that one transfer exists for the id', onlyOne.kind === 'ok' && onlyOne.data?.id === row.gatewayTransferId);

    // ---- S9: a PayPal payout never goes to Airwallex (PayPal automation off here; it has its own suite) ----
    const paypalWas = process.env.PAYPAL_PAYOUTS_ENABLED;
    process.env.PAYPAL_PAYOUTS_ENABLED = 'false';
    const p9 = await makePayout(null, { paymentMethod: 'paypal' });
    r = await startAutomaticPayout(p9, ADMIN, false);
    row = await load(p9);
    check('S9 PayPal payout: plain processing, no gateway fields', r.mode === 'manual' && row.status === 'processing' && !row.gatewayProvider && !row.gatewayReview, [r, row.gatewayProvider]);
    process.env.PAYPAL_PAYOUTS_ENABLED = paypalWas;

    // ---- S10: kill switch off -> bank payout behaves as before ----
    process.env.AIRWALLEX_PAYOUTS_ENABLED = 'false';
    const p10 = await makePayout(mOk);
    r = await startAutomaticPayout(p10, ADMIN, false);
    row = await load(p10);
    check('S10 switch off: manual processing, nothing sent', r.mode === 'manual' && row.status === 'processing' && !row.gatewayProvider && !row.gatewayRequestId, [r, row.gatewayProvider]);
    process.env.AIRWALLEX_PAYOUTS_ENABLED = 'true';

    // ---- S11: per-payout limit ----
    const p11 = await makePayout(mOk, { amount: 1600, amountReceived: 1600 });
    r = await startAutomaticPayout(p11, ADMIN, false);
    row = await load(p11);
    check('S11 above the limit: review, nothing sent', r.mode === 'review' && (row.gatewayReview?.details || []).some((d: string) => /limit/.test(d)) && !row.gatewayRequestId, row.gatewayReview?.details);

    // ---- S12: webhook signature ----
    process.env.AIRWALLEX_WEBHOOK_SECRET = 'whsec_test';
    const bodyText = JSON.stringify({ id: 'evt_1', name: 'payout.transfer.paid', data: { id: 'x' } });
    const ts = String(Date.now());
    const sig = crypto.createHmac('sha256', 'whsec_test').update(ts + bodyText).digest('hex');
    check('S12 valid signature accepted', verifyWebhookSignature(bodyText, ts, sig) === true);
    check('S12 tampered body rejected', verifyWebhookSignature(bodyText + ' ', ts, sig) === false);
    check('S12 wrong secret rejected', verifyWebhookSignature(bodyText, ts, crypto.createHmac('sha256', 'other').update(ts + bodyText).digest('hex')) === false);
    delete process.env.AIRWALLEX_WEBHOOK_SECRET;
    check('S12 no secret configured: rejected', verifyWebhookSignature(bodyText, ts, sig) === false);
  } finally {
    // ---- cleanup ----
    if (created.payouts.length) {
      await supabase.from('payout_gateway_events').delete().in('payoutId', created.payouts);
      await supabase.from('publisher_payouts').delete().in('_id', created.payouts);
    }
    if (created.methods.length) await supabase.from('publisher_payout_methods').delete().in('_id', created.methods);
    await supabase.from('users').update({ billingInfo: originalBilling }).eq('_id', TEST_USER);
    await setKyc(null);
    const left = await supabase.from('publisher_payouts').select('_id', { count: 'exact', head: true }).eq('notes', 'E2E TEST');
    console.log(`cleanup: test payouts left ${left.count}`);
  }
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
};
main().catch((e) => { console.error(e); process.exit(1); });
