// SANDBOX end-to-end suite for the PayPal payout automation (fake money).
// Uses temporary payout rows on the publisher TEST account, never touches any
// ledger / balance, and removes everything it created.
// For the webhook checks the local admin must be running (port 3011) behind a
// public tunnel that the sandbox webhook points at; without it those checks fail.
import crypto from 'crypto';
import { supabase } from '@/lib/supabase';
import { paypalIsSandbox, createPayout, getPayoutBatch } from '@/lib/paypalPayouts';
import { startAutomaticPayout, syncPayout, transferMayStillPay } from '@/lib/payoutGateway';
import { cancelUnclaimedPaypalPayout } from '@/lib/paypalGateway';

if (!paypalIsSandbox()) throw new Error('sandbox only');
process.env.PAYPAL_PAYOUTS_ENABLED = 'true';

const TEST_USER = 'e6e1b82b-46e9-4c2d-9557-6fb2da6f2802';
const ADMIN = 'e2e-suite';
const PAYS = 'payouts-simulator-receiver@paypal.com'; // sandbox receiver that is paid instantly
const NOBODY = `lw-e2e-nobody-${Date.now()}@example.com`; // no PayPal account: UNCLAIMED
let pass = 0, fail = 0;
const check = (name: string, ok: any, extra: any = '') => { ok ? pass++ : fail++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok ? '' : `  -> ${typeof extra === 'string' ? extra : JSON.stringify(extra)}`}`); };
const created = { payouts: [] as string[], methods: [] as string[] };
const load = async (id: string) => (await supabase.from('publisher_payouts').select('*').eq('_id', id).single()).data as any;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function makeMethod(email: string) {
  const _id = crypto.randomUUID();
  const { error } = await supabase.from('publisher_payout_methods').insert({ _id, userId: TEST_USER, type: 'paypal', label: 'E2E TEST', isDefault: false, status: 'active', paypalEmail: email });
  if (error) throw error; created.methods.push(_id); return _id;
}
async function makePayout(methodId: string | null, email: string, over: Record<string, any> = {}) {
  const _id = crypto.randomUUID();
  const { error } = await supabase.from('publisher_payouts').insert({ _id, userId: TEST_USER, amount: 12, paymentMethod: 'paypal', status: 'pending', notes: 'E2E TEST', transactionId: `PAY_E2E_${_id.slice(0, 6)}`, payoutFee: 0, amountReceived: 12, payoutMethodId: methodId, paymentDetails: { paypalEmail: email }, ...over });
  if (error) throw error; created.payouts.push(_id); return _id;
}
/** Wait for the row to change WITHOUT calling PayPal ourselves: only a webhook can move it. */
async function waitFor(id: string, done: (row: any) => boolean, seconds = 90) {
  for (let i = 0; i < seconds / 3; i++) { const row = await load(id); if (done(row)) return row; await sleep(3000); }
  return load(id);
}
/** Poll PayPal through the status check until the item settles. */
async function settle(id: string, done: (row: any) => boolean, seconds = 60) {
  for (let i = 0; i < seconds / 4; i++) { await syncPayout(await load(id)); const row = await load(id); if (done(row)) return row; await sleep(4000); }
  return load(id);
}

const main = async () => {
  const { data: kycRows } = await supabase.from('publisher_kyc_tasks').select('_id, status').eq('userId', TEST_USER);
  const setKyc = async (status: string | null) => { for (const k of kycRows || []) await supabase.from('publisher_kyc_tasks').update({ status: status || k.status }).eq('_id', k._id); };
  try {
    const mPays = await makeMethod(PAYS);

    // ---- P1: blocked by an open KYC task ----
    const p1 = await makePayout(mPays, PAYS);
    let r: any = await startAutomaticPayout(p1, ADMIN, false);
    let row = await load(p1);
    check('P1 KYC open: review, nothing sent', r.ok && r.mode === 'review' && row.status === 'processing' && row.gatewayProvider === 'paypal' && row.gatewayStatus === 'NOT_SENT' && !row.gatewayRequestId, [r, row.gatewayStatus]);
    check('P1 review lists KYC, manual + retry allowed', (row.gatewayReview?.details || []).some((d: string) => /KYC/.test(d)) && row.gatewayReview?.manualAllowed && row.gatewayReview?.canRetry, row.gatewayReview);
    check('P1 not live', transferMayStillPay(row) === false);

    // ---- P1b: retry sends ----
    await setKyc('completed');
    r = await startAutomaticPayout(p1, ADMIN, true);
    row = await load(p1);
    check('P1b retry sends', r.ok && r.mode === 'sent', r);
    check('P1b batch id + request id attempt 1', !!row.gatewayTransferId && row.gatewayRequestId === `lwp-${p1}-1` && row.gatewayAttempt === 1, [row.gatewayTransferId, row.gatewayRequestId]);
    check('P1b receiver + amount recorded', row.gatewayData?.receiver === PAYS && row.gatewayData?.amount === 12, row.gatewayData);
    check('P1b live, still processing', row.status !== 'pending' && (row.status === 'completed' || transferMayStillPay(row) === true), [row.status, row.gatewayStatus]);
    r = await startAutomaticPayout(p1, ADMIN, false);
    check('P1b second start refused', r.ok === false && r.httpStatus === 409, r);
    const sentBatch = await getPayoutBatch(row.gatewayTransferId);
    check('P1b PayPal has exactly this payout: 12.00 USD to the receiver', sentBatch.kind === 'ok' && sentBatch.data.items?.[0]?.payout_item?.receiver === PAYS && sentBatch.data.items?.[0]?.payout_item?.amount?.value === '12.00' && sentBatch.data.batch_header?.sender_batch_header?.sender_batch_id === `lwp-${p1}-1`, sentBatch.kind === 'ok' ? sentBatch.data.items?.[0]?.payout_item : sentBatch);

    // ---- P1c: completed by the WEBHOOK alone (no status check from us) ----
    row = await waitFor(p1, (x) => x.status === 'completed');
    check('P1c webhook completed the payout', row.status === 'completed' && row.gatewayStatus === 'SUCCESS' && !!row.processedAt && row.notes === 'PayPal LW (auto)', [row.status, row.gatewayStatus]);
    check('P1c transaction id is the PayPal transaction id', /^[A-Z0-9]{17}$/.test(row.transactionId || ''), row.transactionId);
    check('P1c fee recorded', row.gatewayData?.transfer?.feeAmount != null, row.gatewayData?.transfer);
    await sleep(3000); // the event row is written right after the state change
    const { data: evs } = await supabase.from('payout_gateway_events').select('source, "eventName", provider').eq('payoutId', p1);
    check('P1c webhook events logged under paypal', (evs || []).some((e: any) => e.source === 'webhook' && e.provider === 'paypal' && /^PAYMENT\.PAYOUTS/.test(e.eventName)), evs);
    check('P1c status check on a completed payout is a no-op', (await syncPayout(await load(p1))).changed === false);

    // ---- P2: recipient has no PayPal account ----
    const mNobody = await makeMethod(NOBODY);
    const p2 = await makePayout(mNobody, NOBODY);
    r = await startAutomaticPayout(p2, ADMIN, false);
    check('P2 start sends', r.ok && r.mode === 'sent', r);
    row = await settle(p2, (x) => x.gatewayStatus === 'UNCLAIMED' && x.gatewayData?.transfer?.batchStatus === 'SUCCESS', 120);
    check('P2 unclaimed: stays processing with a review box', row.status === 'processing' && row.gatewayStatus === 'UNCLAIMED' && row.gatewayReview?.code === 'payout_unclaimed', [row.status, row.gatewayStatus, row.gatewayReview?.code]);
    check('P2 review: manual locked, cancel offered', row.gatewayReview?.manualAllowed === false && row.gatewayReview?.canCancel === true && row.gatewayReview?.canRetry === false, row.gatewayReview);
    check('P2 unclaimed counts as live', transferMayStillPay(row) === true);
    r = await startAutomaticPayout(p2, ADMIN, true);
    check('P2 retry refused while unclaimed', r.ok === false && r.httpStatus === 409, r);
    const firstBatch = row.gatewayTransferId;
    const c: any = await cancelUnclaimedPaypalPayout(p2, ADMIN);
    if (!c.ok) console.log('   cancel answer:', JSON.stringify(c));
    row = await load(p2);
    check('P2 cancel returns the money', c.ok && row.gatewayStatus === 'RETURNED' && row.status === 'processing', [c, row.gatewayStatus]);
    check('P2 after cancel: manual + retry allowed, not live', row.gatewayReview?.manualAllowed === true && row.gatewayReview?.canRetry === true && transferMayStillPay(row) === false, row.gatewayReview);
    const c2: any = await cancelUnclaimedPaypalPayout(p2, ADMIN);
    check('P2 cancelling again is refused', c2.ok === false, c2);

    // ---- P2b: retry after a dead payout uses a NEW request id ----
    r = await startAutomaticPayout(p2, ADMIN, true);
    row = await load(p2);
    check('P2b retry sends again under attempt 2', r.ok && row.gatewayRequestId === `lwp-${p2}-2` && row.gatewayTransferId && row.gatewayTransferId !== firstBatch, [r, row.gatewayRequestId]);
    check('P2b first payout kept for audit', (row.gatewayData?.previousTransfers || []).some((x: any) => x.transferId === firstBatch));
    row = await settle(p2, (x) => x.gatewayStatus === 'UNCLAIMED' && x.gatewayData?.transfer?.batchStatus === 'SUCCESS', 120);
    await cancelUnclaimedPaypalPayout(p2, ADMIN); // leave nothing unclaimed in the sandbox

    // ---- P3: two clicks at the same moment ----
    const p3 = await makePayout(mPays, PAYS);
    const both = await Promise.all([startAutomaticPayout(p3, ADMIN, false), startAutomaticPayout(p3, ADMIN, false)]);
    check('P3 concurrent start: one wins, one refused', both.filter((x: any) => x.ok).length === 1 && both.filter((x: any) => !x.ok && x.httpStatus === 409).length === 1, both);

    // ---- P4: address problems ----
    const mBad = await makeMethod('not-an-email');
    const p4 = await makePayout(mBad, 'not-an-email');
    r = await startAutomaticPayout(p4, ADMIN, false);
    row = await load(p4);
    check('P4 invalid email: review, nothing sent', r.mode === 'review' && row.gatewayStatus === 'NOT_SENT' && (row.gatewayReview?.details || []).some((d: string) => /valid PayPal email/.test(d)), row.gatewayReview);
    const p4b = await makePayout(mPays, 'someone-else@example.com');
    r = await startAutomaticPayout(p4b, ADMIN, false);
    row = await load(p4b);
    check('P4 email changed since the request: review, nothing sent', r.mode === 'review' && (row.gatewayReview?.details || []).some((d: string) => /changed after the payout was requested/.test(d)) && !row.gatewayRequestId, row.gatewayReview);
    const p4c = await makePayout(null, PAYS);
    r = await startAutomaticPayout(p4c, ADMIN, false);
    check('P4 legacy payout without a saved method: uses the requested email', r.ok && r.mode === 'sent' && (await load(p4c)).gatewayData?.receiver === PAYS, r);

    // ---- P6: unanswered create, nothing at PayPal -> retry re-sends the SAME id ----
    const p6 = await makePayout(mPays, PAYS);
    const reqA = `lwp-${p6}-1`;
    const unknownState = { status: 'processing', gatewayProvider: 'paypal', gatewayAttempt: 1, gatewayStatus: 'UNKNOWN', gatewayReview: { code: 'outcome_unknown', title: 't', message: 'm', details: [], manualAllowed: false, canRetry: true, at: '' }, gatewayData: { amount: 12, receiver: PAYS, startedAt: new Date().toISOString(), reuseRequestId: true } };
    await supabase.from('publisher_payouts').update({ ...unknownState, gatewayRequestId: reqA }).eq('_id', p6);
    check('P6 unknown counts as live (manual locked)', transferMayStillPay(await load(p6)) === true);
    let s = await syncPayout(await load(p6));
    check('P6 status check cannot settle an unknown, changes nothing', s.changed === false && (await load(p6)).gatewayStatus === 'UNKNOWN', s);
    r = await startAutomaticPayout(p6, ADMIN, true);
    row = await load(p6);
    check('P6 retry re-sends under the same id', r.ok && r.mode === 'sent' && row.gatewayRequestId === reqA && row.gatewayAttempt === 1 && !!row.gatewayTransferId, [r, row.gatewayRequestId, row.gatewayAttempt]);

    // ---- P6b: unanswered create, but the payout DOES exist -> retry attaches it, no second payout ----
    const p7 = await makePayout(mPays, PAYS);
    const reqB = `lwp-${p7}-1`;
    const direct = await createPayout({ senderBatchId: reqB, receiverEmail: PAYS, amountUsd: 12, note: 'Linkwatcher publisher payout', emailSubject: 's', emailMessage: 'm' }, 15000);
    await supabase.from('publisher_payouts').update({ ...unknownState, gatewayRequestId: reqB }).eq('_id', p7);
    r = await startAutomaticPayout(p7, ADMIN, true);
    row = await load(p7);
    check('P6b retry attaches the existing payout instead of paying again', direct.kind === 'ok' && r.ok && row.gatewayTransferId === (direct as any).data.batch_header.payout_batch_id, [r, row.gatewayTransferId]);

    // ---- P6c: an unknown must never be downgraded by a pre-flight problem ----
    const p8 = await makePayout(mPays, PAYS);
    await supabase.from('publisher_payouts').update({ ...unknownState, gatewayRequestId: `lwp-${p8}-1` }).eq('_id', p8);
    await setKyc('active');
    r = await startAutomaticPayout(p8, ADMIN, true);
    row = await load(p8);
    check('P6c retry blocked by KYC keeps the unknown state', r.ok === false && row.gatewayStatus === 'UNKNOWN' && transferMayStillPay(row) === true, [r, row.gatewayStatus]);
    await setKyc('completed');

    // ---- P7: create call cut off ----
    const p9 = await makePayout(mPays, PAYS);
    await supabase.from('publisher_payouts').update({ ...unknownState, gatewayStatus: 'SENDING', gatewayReview: null, gatewayRequestId: `lwp-${p9}-1`, gatewayData: { ...unknownState.gatewayData, startedAt: new Date(Date.now() - 60000).toISOString() } }).eq('_id', p9);
    s = await syncPayout(await load(p9));
    row = await load(p9);
    check('P7 cut-off request becomes "unknown" with a safe retry', s.changed && row.gatewayStatus === 'UNKNOWN' && row.gatewayReview?.canRetry === true && row.gatewayReview?.manualAllowed === false, [row.gatewayStatus, row.gatewayReview]);

    // ---- P8: kill switch ----
    process.env.PAYPAL_PAYOUTS_ENABLED = 'false';
    const p10 = await makePayout(mPays, PAYS);
    r = await startAutomaticPayout(p10, ADMIN, false);
    row = await load(p10);
    check('P8 switch off: plain processing, nothing sent', r.mode === 'manual' && row.status === 'processing' && !row.gatewayProvider && !row.gatewayRequestId, [r, row.gatewayProvider]);
    process.env.PAYPAL_PAYOUTS_ENABLED = 'true';

    // ---- P8b: sandbox guard: a publisher that is not a listed test account is refused ----
    const allowedWas = process.env.PAYOUT_SANDBOX_USER_IDS;
    process.env.PAYOUT_SANDBOX_USER_IDS = 'some-other-user';
    const pg = await makePayout(mPays, PAYS);
    r = await startAutomaticPayout(pg, ADMIN, false);
    row = await load(pg);
    check('P8b sandbox refuses a payout of a non-test account, row untouched', r.ok === false && r.httpStatus === 409 && /SANDBOX/.test(r.error) && row.status === 'pending' && !row.gatewayProvider, [r, row.status]);
    process.env.PAYOUT_SANDBOX_USER_IDS = allowedWas;

    // ---- P9: limit ----
    const p11 = await makePayout(mPays, PAYS, { amount: 600, amountReceived: 600 });
    r = await startAutomaticPayout(p11, ADMIN, false);
    row = await load(p11);
    check('P9 above the limit: review, nothing sent', r.mode === 'review' && (row.gatewayReview?.details || []).some((d: string) => /limit/.test(d)) && !row.gatewayRequestId, row.gatewayReview?.details);

    // ---- P11: the webhook route refuses anything PayPal did not sign ----
    try {
      const w = await fetch('http://localhost:3011/api/webhooks/paypal-payouts', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ event_type: 'PAYMENT.PAYOUTS-ITEM.SUCCEEDED', resource: { payout_batch_id: row.gatewayTransferId || 'X' } }) });
      check('P11 unsigned webhook: 401', w.status === 401, w.status);
      const w2 = await fetch('http://localhost:3011/api/webhooks/paypal-payouts', { method: 'POST', headers: { 'Content-Type': 'application/json', 'paypal-transmission-id': 'x', 'paypal-transmission-time': new Date().toISOString(), 'paypal-transmission-sig': 'AAAA', 'paypal-cert-url': 'https://evil.example.com/cert.pem', 'paypal-auth-algo': 'SHA256withRSA' }, body: JSON.stringify({ event_type: 'PAYMENT.PAYOUTS-ITEM.SUCCEEDED', resource: { payout_batch_id: 'X' } }) });
      check('P11 forged signature headers: 401', w2.status === 401, w2.status);
    } catch (e: any) { check('P11 local admin reachable for the webhook checks', false, e?.message); }
  } finally {
    await sleep(4000); // let late webhooks for the test payouts land before the rows go
    if (created.payouts.length) {
      await supabase.from('payout_gateway_events').delete().in('payoutId', created.payouts);
      await supabase.from('publisher_payouts').delete().in('_id', created.payouts);
    }
    if (created.methods.length) await supabase.from('publisher_payout_methods').delete().in('_id', created.methods);
    await setKyc(null);
    const left = await supabase.from('publisher_payouts').select('_id', { count: 'exact', head: true }).eq('notes', 'E2E TEST');
    console.log(`cleanup: test payouts left ${left.count}`);
  }
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
};
main().catch((e) => { console.error(e); process.exit(1); });
