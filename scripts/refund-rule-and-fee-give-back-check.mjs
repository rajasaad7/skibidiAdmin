// Checks of two admin rules, on THIS machine only:
//
//   1. Refunded can only be saved when a dispute is settled
//      (app/api/orders/update-status/route.ts and the status picker of
//      app/orders/page.tsx). Saved from any other status it used to change the
//      status only: the buyer got no money back and nobody was told.
//   2. A platform fee charged for a refunded order can be given back in the
//      publisher ledger (app/api/balance/publisher-ledger/route.ts and
//      components/PublisherLedgerDrawer.tsx; database function
//      admin_reverse_publisher_ledger_entry, record
//      App-Linkwatcher/migrations/publisher_ledger_fee_give_back.sql).
//
// Made-up people and orders are driven through the real database triggers, the
// admin is driven over HTTP and, when Playwright is given, in a browser at
// 1440x900 and 390x844.
//
// The script creates and deletes orders and moves balances, so it REFUSES to
// run unless the database and the admin are on this machine. Build and start
// the admin against the same local database first, then:
//
//   NEXT_PUBLIC_SUPABASE_URL=http://127.0.0.1:<port> SUPABASE_SERVICE_ROLE_KEY=<local key> \
//   SUPER_ADMIN_EMAIL=<the local server's login> SUPER_ADMIN_PASSWORD=<...> \
//     node scripts/refund-rule-and-fee-give-back-check.mjs
//
// Optional (a part without its setting is reported as SKIP, never as passed):
//   ADMIN_BASE              default http://localhost:3001
//   COLLEAGUE_ADMIN_EMAIL / COLLEAGUE_ADMIN_PASSWORD   the limited role's login
//   MAIL_DIR                folder where a local mail stand-in keeps each email as JSON
//   PSQL                    a script that runs psql on the local database (SQL on stdin)
//   PLAYWRIGHT_FROM         package.json of a project that has Playwright installed
//   SHOTS                   folder for screenshots
import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { createClient } from '@supabase/supabase-js';

const DB_URL = process.env.NEXT_PUBLIC_SUPABASE_URL || '';
const BASE = (process.env.ADMIN_BASE || 'http://localhost:3001').replace(/\/$/, '');
const isLocal = (address) => {
  try {
    const u = new URL(address);
    return u.protocol === 'http:' && ['127.0.0.1', 'localhost'].includes(u.hostname);
  } catch {
    return false;
  }
};
if (!isLocal(DB_URL) || !isLocal(BASE)) {
  console.error('Refused: this check creates orders and moves balances, so it only runs against a database and an admin on this machine (NEXT_PUBLIC_SUPABASE_URL and ADMIN_BASE must be http://127.0.0.1 or http://localhost addresses).');
  process.exit(1);
}
const EMAIL = process.env.SUPER_ADMIN_EMAIL || '';
const PASSWORD = process.env.SUPER_ADMIN_PASSWORD || '';
if (!process.env.SUPABASE_SERVICE_ROLE_KEY || !EMAIL || !PASSWORD) {
  console.error('Refused: SUPABASE_SERVICE_ROLE_KEY of the local database and the local admin login (SUPER_ADMIN_EMAIL, SUPER_ADMIN_PASSWORD) are needed.');
  process.exit(1);
}
const MAIL_DIR = process.env.MAIL_DIR || '';
const PSQL = process.env.PSQL || '';
const SHOTS = process.env.SHOTS || '';
if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });

const db = createClient(DB_URL, process.env.SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false } });

let pass = 0;
let skipped = 0;
const failures = [];
const check = (name, ok, detail) => {
  if (ok) pass += 1; else failures.push(name);
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok || detail === undefined ? '' : `  ${typeof detail === 'string' ? detail : JSON.stringify(detail)}`}`);
  return !!ok;
};
const skip = (name, why) => {
  skipped += 1;
  console.log(`SKIP  ${name}  (${why})`);
};
const must = async (promise, what) => {
  const { data, error } = await promise;
  if (error) throw new Error(`${what}: ${error.message}`);
  return data;
};
const money = (n) => Math.round((Number(n) || 0) * 100) / 100;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const requestId = () => `admchk-${randomUUID()}`;

// ----- made-up people and one site (every id starts with admchk-) -----
const P = 'admchk-';
const BUYER = `${P}buyer`;
const PUBLISHER = `${P}publisher`;
const OTHER = `${P}publisher-other`;
const SITE = `${P}site`;
const SITE_NAME = 'admchk-site.example.test';
const USERS = [BUYER, PUBLISHER, OTHER];
const MAIL = { [BUYER]: 'bianca.admchk@example.test', [PUBLISHER]: 'pavel.admchk@example.test', [OTHER]: 'olga.admchk@example.test' };
const PRICE = { basePrice: 50, platformFee: 2.5, totalPrice: 52.5, publisherEarnings: 45 };
const REFUSAL = 'Refunded can only be saved when a dispute is settled. For a duplicate or mistaken order use Cancel & Refund. When the publisher is at fault, set the order to Disputed first, then to Refunded.';

// The admin counts sign-ins per visitor address (10 in 15 minutes). On this
// machine every run comes from the same address, so the count of the local
// database is cleared before and after: otherwise a few runs in a row are
// refused with 429, which is the limiter doing its job, not a failure.
const clearSignInCount = () => must(db.from('marketplace_rate_limits').delete().like('userId', 'adminloginip:%').eq('action', 'admin:login'), 'clear the local sign-in count');

async function cleanUp() {
  await clearSignInCount();
  const ids = (await must(db.from('marketplace_orders').select('_id').like('_id', `${P}%`), 'read test orders')).map((row) => row._id);
  if (ids.length) {
    await must(db.from('publisher_balance_transactions').delete().in('relatedOrderId', ids), 'delete publisher ledger');
    await must(db.from('balance_transactions').delete().in('orderId', ids), 'delete wallet ledger');
    await must(db.from('marketplace_order_events').delete().in('orderId', ids), 'delete order events');
    await must(db.from('order_status_history').delete().in('orderId', ids), 'delete status history');
    await must(db.from('marketplace_orders').delete().in('_id', ids), 'delete orders');
  }
  await must(db.from('marketplace_domain_unlocks').delete().in('userId', USERS), 'delete unlocks');
  await must(db.from('marketplace_notifications').delete().in('userId', USERS), 'delete notifications');
  await must(db.from('email_preferences').delete().in('userId', USERS), 'delete email preferences');
  await must(db.from('balance_transactions').delete().in('userId', USERS), 'delete wallet ledger of the test buyer');
  await must(db.from('publisher_balance_transactions').delete().in('userId', USERS), 'delete ledger of the test publishers');
  await must(db.from('user_balances').delete().in('userId', USERS), 'delete wallets');
  await must(db.from('publisher_balances').delete().in('userId', USERS), 'delete publisher balances');
  await must(db.from('domain_offerings').delete().eq('domainId', SITE), 'delete offering');
  await must(db.from('domains').delete().eq('_id', SITE), 'delete site');
  await must(db.from('users').delete().in('_id', USERS), 'delete users');
}

async function seed() {
  await must(db.from('users').insert([
    { _id: BUYER, fullName: 'Bianca Buyer', email: MAIL[BUYER], apiAccessEnabled: false },
    { _id: PUBLISHER, fullName: 'Pavel Publisher', email: MAIL[PUBLISHER], apiAccessEnabled: false },
    { _id: OTHER, fullName: 'Olga Other', email: MAIL[OTHER], apiAccessEnabled: false },
  ]), 'insert users');
  await must(db.from('domains').insert({ _id: SITE, userId: PUBLISHER, url: `https://${SITE_NAME}`, domainName: SITE_NAME }), 'insert site');
  await must(db.from('user_balances').upsert([{ userId: BUYER, balance: 0, totalAdded: 0, totalSpent: 0, totalRefunded: 0 }], { onConflict: 'userId' }), 'insert wallet');
}

// An order paid by the buyer, then moved the way the apps move it: every
// status change runs the real triggers (history, earnings, dispute and fee).
const move = (id, status, extra = {}) => must(db.from('marketplace_orders').update({ status, ...extra }).eq('_id', id), `move ${id} to ${status}`);
const stamp = () => new Date().toISOString();
const ROUTES = {
  pending_payment: [],
  paid: ['paid'],
  accepted: ['paid', 'accepted'],
  in_progress: ['paid', 'accepted', 'in_progress'],
  clarification_requested: ['paid', 'clarification_requested'],
  submitted: ['paid', 'accepted', 'submitted'],
  revision_requested: ['paid', 'accepted', 'submitted', 'revision_requested'],
  completed: ['paid', 'accepted', 'submitted', 'completed'],
  rejected: ['paid', 'rejected'],
  refund_requested: ['paid', 'rejected', 'refund_requested'],
  cancelled: ['paid', 'cancelled'],
  // Disputed before it was ever delivered: no earnings to hold, but the
  // publisher had accepted it, so a refund can charge them the platform fee.
  disputed: ['paid', 'accepted', 'disputed'],
  // Disputed after completion: the publisher's earnings are held.
  disputed_after_completion: ['paid', 'accepted', 'submitted', 'completed', 'disputed'],
  // The buyer claimed the refund, or it was made at the payment provider: the
  // database charged the platform fee without an admin choosing it.
  refunded_after_acceptance: ['paid', 'accepted', 'refunded'],
};
const EXTRA = {
  paid: () => ({ paymentMethod: 'balance', paymentStatus: 'completed', paidAt: stamp() }),
  accepted: () => ({ acceptedAt: stamp() }),
  completed: () => ({ completedAt: stamp() }),
  refunded: () => ({ refundedAt: stamp() }),
  disputed: () => ({ disputeReason: 'Made-up dispute for the check' }),
};
async function order(name, route, publisher = PUBLISHER) {
  const id = `${P}${name}`;
  await must(db.from('marketplace_orders').insert({
    _id: id, orderNumber: 'set-by-trigger', buyerId: BUYER, publisherId: publisher, domainId: SITE, serviceType: 'link_insertion',
    targetUrl: 'https://buyer-site.example.test/page', anchorText: 'made-up anchor', ...PRICE, status: 'pending_payment',
  }), `insert order ${name}`);
  for (const status of ROUTES[route]) await move(id, status, EXTRA[status] ? EXTRA[status]() : {});
  const row = await must(db.from('marketplace_orders').select('orderNumber, status').eq('_id', id).single(), 'read order number');
  return { id, orderNumber: row.orderNumber, publisher };
}
const readOrder = (id) => must(db.from('marketplace_orders').select('status, "refundedAt", "refundedAmount", "refundReason", "orderDetails", "completedAt"').eq('_id', id).single(), 'read order');
const ledger = (id) => must(db.from('publisher_balance_transactions').select('_id, userId, type, amount, description, metadata, relatedOrderId, createdAt').eq('relatedOrderId', id).order('createdAt'), 'read ledger');
const feeRows = async (id) => (await ledger(id)).filter((row) => row.metadata?.disputeFeeRecovery === true);
const feeOpen = async (id) => money(-(await feeRows(id)).reduce((sum, row) => sum + Number(row.amount), 0));
const balance = async (user = PUBLISHER) => money((await must(db.from('publisher_balances').select('currentBalance').eq('userId', user).maybeSingle(), 'read publisher balance'))?.currentBalance);
const wallet = async () => money((await must(db.from('user_balances').select('balance').eq('userId', BUYER).maybeSingle(), 'read wallet'))?.balance);
const notifications = (user = PUBLISHER) => must(db.from('marketplace_notifications').select('type, title, message, data').eq('userId', user).eq('type', 'balance_corrected'), 'read notifications');
// What a refused save must leave untouched.
const fingerprint = async (o) => JSON.stringify({
  order: await readOrder(o.id),
  ledger: (await ledger(o.id)).length,
  wallet: await wallet(),
  publisher: await balance(o.publisher),
});

// ----- the local mail stand-in (emails kept as files, nothing is sent) -----
const mailsTo = (email, since, subjectPart) => {
  if (!MAIL_DIR) return [];
  const found = [];
  for (const name of fs.readdirSync(MAIL_DIR)) {
    if (!name.endsWith('.json')) continue;
    const file = path.join(MAIL_DIR, name);
    if (fs.statSync(file).mtimeMs < since - 1000) continue;
    try {
      const mail = JSON.parse(fs.readFileSync(file, 'utf8'));
      const to = (mail.recipientDetails || []).map((r) => String(r.email).toLowerCase());
      if (!to.includes(email)) continue;
      if (subjectPart && !String(mail.subject).includes(subjectPart)) continue;
      found.push(mail);
    } catch {
      // A file that is being written: not one of ours yet.
    }
  }
  return found;
};

// ----- the admin over HTTP -----
async function call(pathname, { method = 'GET', cookie = '', body } = {}) {
  const started = Date.now();
  const res = await fetch(`${BASE}${pathname}`, {
    method,
    headers: { ...(cookie ? { cookie } : {}), ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
    redirect: 'manual',
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { json = null; }
  return { status: res.status, json, text, ms: Date.now() - started };
}
async function signIn(email, password) {
  const res = await fetch(`${BASE}/api/auth/login`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password }), redirect: 'manual',
  });
  const cookies = (res.headers.getSetCookie ? res.headers.getSetCookie() : []).map((line) => line.split(';')[0]).join('; ');
  return { status: res.status, cookie: cookies };
}
const statement = async (cookie, user = PUBLISHER) => (await call(`/api/balance/publisher-ledger?q=${encodeURIComponent(user)}`, { cookie }));
const entryOf = (entries, id) => (entries || []).find((entry) => entry.id === id);
const saveStatus = (cookie, o, status, extra = {}) => call('/api/orders/update-status', { method: 'POST', cookie, body: { orderId: o.id, status, ...extra } });
const reverse = (cookie, user, entryId, reason, request = requestId()) => call('/api/balance/publisher-ledger', {
  method: 'POST', cookie, body: { action: 'reverse', userId: user, requestId: request, entryId, ...(reason === undefined ? {} : { reason }) },
});

// Holds a row lock on one order for a few seconds and then completes it, the
// way a second admin who rules for the publisher at the same moment would.
function lockThenComplete(orderId, holdSeconds) {
  if (!/^[a-z0-9-]+$/.test(orderId)) throw new Error('unexpected order id');
  const sql = [
    'begin;',
    `select "_id" from public.marketplace_orders where "_id" = '${orderId}' for update;`,
    `select pg_sleep(${Number(holdSeconds)});`,
    `update public.marketplace_orders set status = 'completed', "completedAt" = now() where "_id" = '${orderId}';`,
    'commit;',
    '',
  ].join('\n');
  const child = spawn('sh', [PSQL, '-v', 'ON_ERROR_STOP=1', '-f', '-'], { stdio: ['pipe', 'pipe', 'pipe'] });
  child.stdin.end(sql);
  return new Promise((resolve) => {
    let out = '';
    child.stdout.on('data', (chunk) => { out += chunk; });
    child.stderr.on('data', (chunk) => { out += chunk; });
    child.on('close', (code) => resolve({ code, out }));
  });
}

await cleanUp();
await seed();
const startedAt = Date.now();

try {
  // ===== 0. Who may call the two routes =====
  const anonymousLedger = await call(`/api/balance/publisher-ledger?q=${encodeURIComponent(PUBLISHER)}`);
  const anonymousSave = await call('/api/orders/update-status', { method: 'POST', body: { orderId: `${P}nobody`, status: 'refunded' } });
  const anonymousReverse = await call('/api/balance/publisher-ledger', { method: 'POST', body: { action: 'reverse', userId: PUBLISHER, requestId: requestId(), entryId: 'x', reason: 'x' } });
  check('without a session: the ledger, the give-back and the status save all answer 401', anonymousLedger.status === 401 && anonymousSave.status === 401 && anonymousReverse.status === 401, [anonymousLedger.status, anonymousSave.status, anonymousReverse.status]);

  const admin = await signIn(EMAIL, PASSWORD);
  if (!check('the local super admin signs in', admin.status === 200 && admin.cookie.includes('super_admin_auth='), admin.status)) throw new Error('no admin session, nothing else can be checked');
  const cookie = admin.cookie;

  if (process.env.COLLEAGUE_ADMIN_EMAIL && process.env.COLLEAGUE_ADMIN_PASSWORD) {
    const colleague = await signIn(process.env.COLLEAGUE_ADMIN_EMAIL, process.env.COLLEAGUE_ADMIN_PASSWORD);
    const asColleague = [
      await call(`/api/balance/publisher-ledger?q=${encodeURIComponent(PUBLISHER)}`, { cookie: colleague.cookie }),
      await call('/api/balance/publisher-ledger', { method: 'POST', cookie: colleague.cookie, body: { action: 'reverse', userId: PUBLISHER, requestId: requestId(), entryId: 'x', reason: 'x' } }),
      await call('/api/orders/update-status', { method: 'POST', cookie: colleague.cookie, body: { orderId: `${P}nobody`, status: 'refunded' } }),
    ];
    check('the limited colleague role: all three are refused with 403', colleague.status === 200 && asColleague.every((answer) => answer.status === 403), asColleague.map((answer) => answer.status));
  } else {
    skip('the limited colleague role is refused', 'COLLEAGUE_ADMIN_EMAIL / COLLEAGUE_ADMIN_PASSWORD not given');
  }

  // ===== 1. Refunded is refused from every status that is not a dispute =====
  const plainStatuses = ['pending_payment', 'paid', 'accepted', 'in_progress', 'clarification_requested', 'submitted', 'revision_requested', 'completed', 'rejected', 'refund_requested', 'cancelled'];
  const mailMark = Date.now();
  for (const status of plainStatuses) {
    const o = await order(`plain-${status.replace(/_/g, '-')}`, status);
    const before = await fingerprint(o);
    // Everything the admin page sends with a refund: remarks, an amount and a fee decision.
    const answer = await saveStatus(cookie, o, 'refunded', { refundReason: 'Made-up reason', refundedAmount: 52.5, refundFeeDecision: 'charge' });
    const after = await fingerprint(o);
    check(`Refunded from ${status}: refused with 409 and the way out, nothing changed`, answer.status === 409 && answer.json?.code === 'refund_needs_dispute' && answer.json?.error === REFUSAL && answer.json?.success === false && before === after && JSON.parse(after).order.status === status, { status: answer.status, body: answer.json, changed: before !== after });
  }
  if (MAIL_DIR) {
    await sleep(300);
    check('the refused saves sent no email to the buyer or the publisher', mailsTo(MAIL[BUYER], mailMark).length === 0 && mailsTo(MAIL[PUBLISHER], mailMark).length === 0, [mailsTo(MAIL[BUYER], mailMark).length, mailsTo(MAIL[PUBLISHER], mailMark).length]);
  } else {
    skip('the refused saves sent no email', 'MAIL_DIR not given');
  }
  const unknown = await call('/api/orders/update-status', { method: 'POST', cookie, body: { orderId: `${P}no-such-order`, status: 'refunded' } });
  check('Refunded for an order that cannot be read: refused with 409, nothing is saved blind', unknown.status === 409 && unknown.json?.code === 'order_not_read' && unknown.json?.success === false, { status: unknown.status, body: unknown.json });

  // Other statuses save as before.
  {
    const o = await order('still-saves-other-statuses', 'accepted');
    const toSubmitted = await saveStatus(cookie, o, 'submitted');
    const toCompleted = await saveStatus(cookie, o, 'completed');
    const earned = (await ledger(o.id)).filter((row) => row.type === 'earning');
    check('other statuses still save: accepted to submitted to completed, earnings credited once', toSubmitted.status === 200 && toCompleted.status === 200 && (await readOrder(o.id)).status === 'completed' && earned.length === 1 && money(earned[0].amount) === 45, [toSubmitted.status, toCompleted.status, earned.length]);
  }

  // ===== 2. Settling a dispute still refunds =====
  {
    // The dispute itself is opened through the admin route, as on the page.
    const o = await order('dispute-charge', 'accepted');
    const mark = Date.now();
    const opened = await saveStatus(cookie, o, 'disputed', { disputeReason: 'The link was removed after delivery' });
    check('a dispute is opened through the route as before', opened.status === 200 && (await readOrder(o.id)).status === 'disputed', opened.json);

    const noDecision = await saveStatus(cookie, o, 'refunded', { refundReason: 'Ruled for the buyer', refundedAmount: 52.5 });
    check('dispute to Refunded without the fee decision: still refused with 400 until the admin chooses', noDecision.status === 400 && noDecision.json?.code === 'fee_decision_required' && (await readOrder(o.id)).status === 'disputed', { status: noDecision.status, body: noDecision.json });

    const walletBefore = await wallet();
    const publisherBefore = await balance();
    const settled = await saveStatus(cookie, o, 'refunded', { refundReason: 'Ruled for the buyer', refundedAmount: 52.5, refundFeeDecision: 'charge' });
    const row = await readOrder(o.id);
    const fees = await feeRows(o.id);
    check('dispute to Refunded with "charge": saved, the buyer gets the money back, the publisher is charged the fee once', settled.status === 200 && row.status === 'refunded' && (await wallet()) === money(walletBefore + 52.5) && fees.length === 1 && money(fees[0].amount) === -2.5 && (await balance()) === money(publisherBefore - 2.5) && row.orderDetails?.refundFee?.decision === 'charge', { status: settled.status, wallet: [walletBefore, await wallet()], fees: fees.map((f) => f.amount), decision: row.orderDetails?.refundFee });
    if (MAIL_DIR) {
      await sleep(400);
      const subject = `Dispute resolved: order #${o.orderNumber} refunded`;
      const toBuyer = mailsTo(MAIL[BUYER], mark, subject);
      const toPublisher = mailsTo(MAIL[PUBLISHER], mark, subject);
      check('the settlement emails both sides once, from the Marketplace address, without a database id', toBuyer.length === 1 && toPublisher.length === 1 && [...toBuyer, ...toPublisher].every((mail) => mail.sender?.email === 'marketplace@linkwatcher.io' && !String(mail.htmlContent).includes(PUBLISHER) && !String(mail.htmlContent).includes(BUYER)), { buyer: toBuyer.length, publisher: toPublisher.length });
    } else {
      skip('the settlement emails both sides', 'MAIL_DIR not given');
    }

    // An order that is already refunded can still be edited (the page sends its status with every save).
    const mailsBefore = mailsTo(MAIL[BUYER], startedAt).length + mailsTo(MAIL[PUBLISHER], startedAt).length;
    const walletAfter = await wallet();
    const edited = await saveStatus(cookie, o, 'refunded', { refundReason: 'Ruled for the buyer (wording corrected)' });
    const again = await readOrder(o.id);
    check('an order that is already refunded: other fields still save, no second credit, no second fee', edited.status === 200 && again.status === 'refunded' && again.refundReason === 'Ruled for the buyer (wording corrected)' && (await wallet()) === walletAfter && (await feeRows(o.id)).length === 1, { status: edited.status, body: edited.json });
    if (MAIL_DIR) {
      await sleep(600);
      const mailsAfter = mailsTo(MAIL[BUYER], startedAt).length + mailsTo(MAIL[PUBLISHER], startedAt).length;
      check('editing a refunded order emails nobody', mailsAfter === mailsBefore, [mailsBefore, mailsAfter]);
    }
  }
  {
    const o = await order('dispute-waive', 'disputed');
    const walletBefore = await wallet();
    const publisherBefore = await balance();
    const settled = await saveStatus(cookie, o, 'refunded', { refundedAmount: 52.5, refundFeeDecision: 'waive' });
    const row = await readOrder(o.id);
    check('dispute to Refunded with "do not charge": saved, the buyer gets the money back, no fee', settled.status === 200 && row.status === 'refunded' && (await wallet()) === money(walletBefore + 52.5) && (await feeRows(o.id)).length === 0 && (await balance()) === publisherBefore && row.orderDetails?.refundFee?.decision === 'waive', { status: settled.status, fees: (await feeRows(o.id)).length });
  }
  {
    const o = await order('dispute-for-publisher', 'disputed_after_completion');
    const held = await balance();
    const ruled = await saveStatus(cookie, o, 'completed');
    check('ruling for the publisher (Completed) still releases the held earnings', ruled.status === 200 && (await readOrder(o.id)).status === 'completed' && (await balance()) === money(held + 45), { status: ruled.status, balance: [held, await balance()] });
  }

  // ===== 2b. The refund amount of a dispute ruling cannot be more than the order total =====
  {
    const o = await order('dispute-amount', 'disputed');
    const walletBefore = await wallet();
    const untouched = async () => (await readOrder(o.id)).status === 'disputed' && (await wallet()) === walletBefore && (await feeRows(o.id)).length === 0;
    const tooMuch = await saveStatus(cookie, o, 'refunded', { refundedAmount: 525, refundFeeDecision: 'waive' });
    check('a refund amount above the order total (525 typed for 52.50): refused with 400 in words that name the total, nothing saved, the buyer is not credited',
      tooMuch.status === 400 && tooMuch.json?.code === 'refund_amount_invalid' && String(tooMuch.json?.error).includes('$52.50') && (await untouched()), { status: tooMuch.status, body: tooMuch.json });
    const oneCent = await saveStatus(cookie, o, 'refunded', { refundedAmount: 52.51, refundFeeDecision: 'waive' });
    check('one cent above the order total: refused', oneCent.status === 400 && oneCent.json?.code === 'refund_amount_invalid' && (await untouched()), { status: oneCent.status, body: oneCent.json });
    const negative = await saveStatus(cookie, o, 'refunded', { refundedAmount: -5, refundFeeDecision: 'waive' });
    const notANumber = await saveStatus(cookie, o, 'refunded', { refundedAmount: 'abc', refundFeeDecision: 'waive' });
    check('a negative amount and an amount that is not a number: refused', negative.status === 400 && negative.json?.code === 'refund_amount_invalid' && notANumber.status === 400 && notANumber.json?.code === 'refund_amount_invalid' && (await untouched()), [negative.status, notANumber.status]);
    const part = await saveStatus(cookie, o, 'refunded', { refundedAmount: 30 });
    const row = await readOrder(o.id);
    check('a part of the order total: saved, the buyer is credited exactly that amount', part.status === 200 && row.status === 'refunded' && money(row.refundedAmount) === 30 && (await wallet()) === money(walletBefore + 30), { status: part.status, body: part.json, wallet: [walletBefore, await wallet()] });
    // A refund made at the payment provider can include the handling fee, so
    // an order that is already refunded may carry a figure above its total.
    const walletAfter = await wallet();
    const record = await saveStatus(cookie, o, 'refunded', { refundedAmount: 55.63 });
    check('an order that is already refunded: a figure above the total is only a record, it saves and no money moves', record.status === 200 && money((await readOrder(o.id)).refundedAmount) === 55.63 && (await wallet()) === walletAfter, { status: record.status, body: record.json });
  }
  {
    const o = await order('dispute-amount-exact', 'disputed');
    const walletBefore = await wallet();
    const exact = await saveStatus(cookie, o, 'refunded', { refundedAmount: 52.5, refundFeeDecision: 'waive' });
    check('exactly the order total: saved, the buyer is credited the order total', exact.status === 200 && (await readOrder(o.id)).status === 'refunded' && (await wallet()) === money(walletBefore + 52.5), { status: exact.status, body: exact.json });
  }

  // ===== 2c. An amount stored earlier is never credited by itself, and the limit is the stored total =====
  {
    // An order that carries an amount from an earlier refund request, saved before amounts were checked.
    const o = await order('dispute-stored-amount', 'disputed');
    await must(db.from('marketplace_orders').update({ refundedAmount: 525 }).eq('_id', o.id), 'store an old amount');
    const walletBefore = await wallet();
    const ruled = await saveStatus(cookie, o, 'refunded', { refundFeeDecision: 'waive' });
    const row = await readOrder(o.id);
    check('ruled for the buyer with the amount left empty while 525 is stored on a 52.50 order: the order total is credited, not the stored amount',
      ruled.status === 200 && row.status === 'refunded' && (await wallet()) === money(walletBefore + 52.5) && money(row.refundedAmount) === 52.5,
      { status: ruled.status, body: ruled.json, wallet: [walletBefore, await wallet()], stored: row.refundedAmount });
  }
  {
    const o = await order('refund-request-amount', 'disputed');
    const walletBefore = await wallet();
    const high = await saveStatus(cookie, o, 'refund_requested', { refundReason: 'Made-up request', refundedAmount: 525 });
    const still = await readOrder(o.id);
    check('Refund Requested with an amount above the order total: refused with 400 in words that name the total, nothing saved',
      high.status === 400 && high.json?.code === 'refund_amount_invalid' && String(high.json?.error).includes('$52.50') && still.status === 'disputed' && still.refundedAmount == null && (await wallet()) === walletBefore,
      { status: high.status, body: high.json, row: still });
    const raised = await saveStatus(cookie, o, 'refunded', { refundedAmount: 525, totalPrice: 1000, refundFeeDecision: 'waive' });
    const zeroed = await saveStatus(cookie, o, 'refunded', { refundedAmount: 525, totalPrice: 0, refundFeeDecision: 'waive' });
    check('a higher or a zero Total Price sent in the same save does not lift the limit of a ruling',
      raised.status === 400 && raised.json?.code === 'refund_amount_invalid' && zeroed.status === 400 && zeroed.json?.code === 'refund_amount_invalid' && (await readOrder(o.id)).status === 'disputed' && (await wallet()) === walletBefore,
      [raised.status, zeroed.status]);
    const low = await saveStatus(cookie, o, 'refund_requested', { refundReason: 'Made-up request', refundedAmount: 20 });
    const kept = await readOrder(o.id);
    check('Refund Requested with an amount within the order total: saved with the amount, no money moves',
      low.status === 200 && kept.status === 'refund_requested' && money(kept.refundedAmount) === 20 && (await wallet()) === walletBefore, { status: low.status, body: low.json, row: kept });
  }

  // ===== 2d. A ruling pays by the figures the order has in the database, never by one typed in the same save =====
  {
    // The database works out the refund and the platform fee from the total
    // and the fee of the row being saved. With the amount left empty the
    // refund is the total, so a total typed in the same save would be credited.
    const o = await order('dispute-figures-in-same-save', 'disputed');
    const walletBefore = await wallet();
    const balanceBefore = await balance();
    const figures = async () => {
      const row = await must(db.from('marketplace_orders').select('status, "totalPrice", "platformFee", "refundedAmount"').eq('_id', o.id).single(), 'read the figures');
      return { status: row.status, totalPrice: money(row.totalPrice), platformFee: money(row.platformFee), refundedAmount: row.refundedAmount };
    };
    const untouched = async () => {
      const row = await figures();
      return row.status === 'disputed' && row.totalPrice === 52.5 && row.platformFee === 2.5 && row.refundedAmount == null
        && (await wallet()) === walletBefore && (await balance()) === balanceBefore && (await feeRows(o.id)).length === 0;
    };
    const refusedFigures = (answer) => answer.status === 400 && answer.json?.code === 'refund_amount_invalid' && String(answer.json?.error).includes('Total Price');
    const raised = await saveStatus(cookie, o, 'refunded', { totalPrice: 1000, refundFeeDecision: 'waive' });
    check('ruled for the buyer with the amount left empty and Total Price raised to 1,000 in the same save: refused with 400, nothing saved, the buyer is not credited',
      refusedFigures(raised) && (await untouched()), { status: raised.status, body: raised.json, row: await figures(), wallet: [walletBefore, await wallet()] });
    const lowered = await saveStatus(cookie, o, 'refunded', { totalPrice: 10, refundFeeDecision: 'waive' });
    const emptied = await saveStatus(cookie, o, 'refunded', { totalPrice: null, refundFeeDecision: 'waive' });
    const words = await saveStatus(cookie, o, 'refunded', { totalPrice: 'abc', refundFeeDecision: 'waive' });
    const listed = await saveStatus(cookie, o, 'refunded', { totalPrice: [52.5], refundFeeDecision: 'waive' });
    check('a lower total, an emptied total, a total that is not a number and a total that is not a single figure: refused the same way',
      [lowered, emptied, words, listed].every(refusedFigures) && (await untouched()), { answers: [lowered.status, emptied.status, words.status, listed.status], row: await figures() });
    const feeRaised = await saveStatus(cookie, o, 'refunded', { platformFee: 500, refundFeeDecision: 'charge' });
    check('Platform Fee raised to 500 in the same save with "charge": refused, the publisher is not charged',
      refusedFigures(feeRaised) && (await untouched()), { status: feeRaised.status, body: feeRaised.json, row: await figures(), balance: [balanceBefore, await balance()] });
    const withAmount = await saveStatus(cookie, o, 'refunded', { refundedAmount: 30, totalPrice: 1000, refundFeeDecision: 'waive' });
    check('an amount within the stored total does not let a changed Total Price through either',
      refusedFigures(withAmount) && (await untouched()), { status: withAmount.status, body: withAmount.json, row: await figures() });
    // The database also pays by the buyer, the publisher and the service type of the row being saved.
    const refusedParties = (answer) => answer.status === 400 && answer.json?.code === 'refund_amount_invalid' && String(answer.json?.error).includes('Buyer, Publisher and Service Type');
    const otherBuyer = await saveStatus(cookie, o, 'refunded', { buyerId: PUBLISHER, refundFeeDecision: 'waive' });
    const otherPublisher = await saveStatus(cookie, o, 'refunded', { publisherId: BUYER, refundFeeDecision: 'charge' });
    const otherService = await saveStatus(cookie, o, 'refunded', { serviceType: 'featured_domain', refundFeeDecision: 'charge' });
    const completedOther = await saveStatus(cookie, o, 'completed', { publisherId: BUYER });
    const parties = await must(db.from('marketplace_orders').select('"buyerId", "publisherId", "serviceType"').eq('_id', o.id).single(), 'read the parties');
    check('a ruling with another Buyer, another Publisher or another Service Type in the same save, for the buyer or for the publisher: refused with 400, nothing saved, no money moves',
      [otherBuyer, otherPublisher, otherService, completedOther].every(refusedParties) && (await untouched())
        && parties.buyerId === BUYER && parties.publisherId === PUBLISHER && parties.serviceType !== 'featured_domain',
      { answers: [otherBuyer.status, otherPublisher.status, otherService.status, completedOther.status], body: otherBuyer.json, parties });
    const sameFigures = await saveStatus(cookie, o, 'refunded', { totalPrice: '52.50', platformFee: 2.5, buyerId: BUYER, publisherId: PUBLISHER, refundFeeDecision: 'waive' });
    const after = await figures();
    check('the unchanged figures sent along (as text and as a number) do not stop a ruling: saved, the buyer is credited the order total, no fee',
      sameFigures.status === 200 && after.status === 'refunded' && after.totalPrice === 52.5 && after.platformFee === 2.5 && money(after.refundedAmount) === 52.5
        && (await wallet()) === money(walletBefore + 52.5) && (await balance()) === balanceBefore && (await feeRows(o.id)).length === 0,
      { status: sameFigures.status, body: sameFigures.json, row: after, wallet: [walletBefore, await wallet()] });
  }

  // ===== 3. Two admins at the same moment: a refund never overwrites the other ruling =====
  if (PSQL) {
    const o = await order('dispute-race', 'disputed_after_completion');
    const walletBefore = await wallet();
    const other = lockThenComplete(o.id, 4);
    await sleep(1500); // the other admin now holds the order
    const late = await saveStatus(cookie, o, 'refunded', { refundedAmount: 52.5, refundFeeDecision: 'charge' });
    const done = await other;
    const row = await readOrder(o.id);
    check('a refund that arrives while the dispute is being settled the other way: refused with 409, the order stays completed, the buyer is not credited', done.code === 0 && late.status === 409 && late.json?.code === 'order_changed' && row.status === 'completed' && (await wallet()) === walletBefore && (await feeRows(o.id)).length === 0, { other: done, status: late.status, body: late.json, order: row.status, waitedMs: late.ms });
    check('that refund really waited for the other admin (the two saves overlapped)', late.ms >= 1500, late.ms);
  } else {
    skip('two admins at the same moment', 'PSQL not given');
  }

  // ===== 4. The publisher ledger: a charged platform fee can be given back =====
  const charged = await order('fee-charged', 'refunded_after_acceptance');
  const chargedFee = (await feeRows(charged.id))[0];
  check('setup: the database charged the platform fee for a refund after acceptance', Boolean(chargedFee) && chargedFee.type === 'chargeback' && money(chargedFee.amount) === -2.5 && chargedFee.metadata?.afterAcceptance === true, chargedFee);
  const earnedOrder = await order('earned', 'completed');
  const earning = (await ledger(earnedOrder.id)).find((row) => row.type === 'earning');
  const returnedByDatabase = await order('fee-returned-by-database', 'refunded_after_acceptance');
  const returnedFee = (await feeRows(returnedByDatabase.id))[0];
  await move(returnedByDatabase.id, 'completed', { completedAt: stamp() });
  check('setup: the database returned a fee by itself when the refunded order was completed after all', (await feeOpen(returnedByDatabase.id)) === 0 && (await feeRows(returnedByDatabase.id)).length === 2);
  const ofOther = await order('fee-of-another-publisher', 'refunded_after_acceptance', OTHER);
  const otherFee = (await feeRows(ofOther.id))[0];

  let view = await statement(cookie);
  const feeEntry = entryOf(view.json?.entries, chargedFee._id);
  check('the statement marks the fee charge: type "Platform fee", can be given back, names the order by its number', view.status === 200 && feeEntry?.feeCharge === true && feeEntry?.reversible === true && feeEntry?.typeLabel === 'Platform fee' && feeEntry?.orderNumber === charged.orderNumber && money(feeEntry?.amount) === -2.5, feeEntry);
  const earningEntry = entryOf(view.json?.entries, earning._id);
  const returnedEntry = entryOf(view.json?.entries, returnedFee._id);
  check('the statement offers no give-back for earnings or for a fee the database already returned', earningEntry?.reversible === false && earningEntry?.feeCharge === false && returnedEntry?.feeCharge === true && returnedEntry?.reversible === false, { earningEntry, returnedEntry });
  const holdEntries = (view.json?.entries || []).filter((entry) => entry.type === 'chargeback' && !entry.feeCharge);
  check('a dispute hold keeps its own label and cannot be reversed here', holdEntries.length > 0 && holdEntries.every((entry) => entry.typeLabel === 'Hold / chargeback' && entry.reversible === false), holdEntries.map((entry) => [entry.typeLabel, entry.reversible]));

  const noReason = await reverse(cookie, PUBLISHER, chargedFee._id, '');
  check('give back without a reason: refused with 400', noReason.status === 400 && noReason.json?.code === 'reason_required' && (await feeOpen(charged.id)) === 2.5, { status: noReason.status, body: noReason.json });

  const balanceBefore = await balance();
  const request = requestId();
  const reason = 'The refund was our decision, the publisher was not at fault';
  const given = await reverse(cookie, PUBLISHER, chargedFee._id, reason, request);
  const result = given.json?.result || {};
  check('give back: accepted, the answer names the fee and the order by its number, never by a database id', given.status === 200 && given.json?.success === true && result.alreadyApplied === false && result.reversedType === 'platform_fee' && money(result.amount) === 2.5 && result.orderNumber === charged.orderNumber && money(result.balanceAfter) === money(balanceBefore + 2.5) && !given.text.includes(charged.id), given.json);
  check('give back: the publisher has the fee back and nothing is charged for the order any more', (await balance()) === money(balanceBefore + 2.5) && (await feeOpen(charged.id)) === 0);
  let bells = await notifications();
  const bell = bells.find((n) => String(n.message).includes(charged.orderNumber));
  check('give back: the publisher is told in the app, in words, with the order number', bells.length >= 1 && bell?.title === 'Balance corrected' && bell.message === `The platform fee of $2.50 charged for order #${charged.orderNumber} was returned to your balance. Your publisher balance is now $${(balanceBefore + 2.5).toFixed(2)}.` && !bell.message.includes(charged.id) && bell.data?.actionUrl === '/marketplace/publisher/earnings?activity=1', bells);

  const bellsBefore = bells.length;
  const repeated = await reverse(cookie, PUBLISHER, chargedFee._id, reason, request);
  check('the same request sent twice (a double click, a retry): answered as already done, nothing paid twice, no second notice', repeated.status === 200 && repeated.json?.result?.alreadyApplied === true && (await balance()) === money(balanceBefore + 2.5) && (await notifications()).length === bellsBefore, repeated.json);
  const second = await reverse(cookie, PUBLISHER, chargedFee._id, reason);
  check('a second give-back of the same fee: refused with 409, nothing paid twice', second.status === 409 && second.json?.code === 'entry_already_reversed' && (await balance()) === money(balanceBefore + 2.5), { status: second.status, body: second.json });

  view = await statement(cookie);
  const afterEntry = entryOf(view.json?.entries, chargedFee._id);
  const correction = (view.json?.entries || []).find((entry) => entry.type === 'adjustment' && entry.orderNumber === charged.orderNumber && money(entry.amount) === 2.5);
  check('the statement afterwards: the charge reads as returned with the reason, the correction line is there and cannot be reversed itself', afterEntry?.reversible === false && Boolean(afterEntry?.reversedAt) && afterEntry?.reversalReason === reason && Boolean(correction) && correction.reversible === false && correction.feeCharge === false, { afterEntry, correction });
  const ofCorrection = await reverse(cookie, PUBLISHER, correction?.id || 'missing', reason);
  check('the correction line itself: refused with 409', ofCorrection.status === 409 && ofCorrection.json?.code === 'entry_not_reversible', { status: ofCorrection.status, body: ofCorrection.json });

  const before1 = await balance();
  const alreadyBack = await reverse(cookie, PUBLISHER, returnedFee._id, reason);
  check('a fee the database already returned: refused with 409 and a plain explanation, nothing paid twice', alreadyBack.status === 409 && alreadyBack.json?.code === 'fee_already_returned' && String(alreadyBack.json?.error).startsWith('This platform fee was already returned to the publisher') && (await balance()) === before1, { status: alreadyBack.status, body: alreadyBack.json });
  const ofEarning = await reverse(cookie, PUBLISHER, earning._id, reason);
  check('an earnings line: refused with 409, the message names what can be reversed', ofEarning.status === 409 && ofEarning.json?.code === 'entry_not_reversible' && ofEarning.json?.error === 'Only repayments, recoveries and platform fees charged for a refunded order can be reversed here.' && (await balance()) === before1, { status: ofEarning.status, body: ofEarning.json });
  const othersBefore = await balance(OTHER);
  const crossed = await reverse(cookie, PUBLISHER, otherFee._id, reason);
  check('a fee of another publisher under this publisher: refused with 404, neither balance moves', crossed.status === 404 && crossed.json?.code === 'entry_not_found' && (await balance()) === before1 && (await balance(OTHER)) === othersBefore, { status: crossed.status, body: crossed.json });

  // A repayment is still reversed with its own wording.
  {
    const owed = money(-(await balance(OTHER)));
    const paid = await call('/api/balance/publisher-ledger', { method: 'POST', cookie, body: { action: 'repayment', userId: OTHER, requestId: requestId(), amount: owed, method: 'other', note: 'Made-up repayment' } });
    const otherView = await statement(cookie, OTHER);
    const repayment = (otherView.json?.entries || []).find((entry) => entry.type === 'repayment');
    check('a repayment keeps its label and its Reverse action', owed === 2.5 && paid.status === 200 && repayment?.reversible === true && repayment?.feeCharge === false && repayment?.typeLabel !== 'Platform fee', { owed, paid: paid.json, repayment });
    const undone = await reverse(cookie, OTHER, repayment?.id || 'missing', 'Recorded on the wrong account');
    const note = (await notifications(OTHER)).find((n) => String(n.message).startsWith('A repayment of'));
    check('reversing a repayment answers and notifies as before', undone.status === 200 && undone.json?.result?.reversedType === 'repayment' && undone.json?.result?.orderNumber === undefined && Boolean(note) && (await balance(OTHER)) === -2.5, { body: undone.json, note });
  }

  // ===== 5. The screens =====
  if (process.env.PLAYWRIGHT_FROM) {
    const { chromium } = createRequire(process.env.PLAYWRIGHT_FROM)('playwright');
    const browser = await chromium.launch();
    const VIEWPORTS = [{ key: 'desktop', width: 1440, height: 900 }, { key: 'phone', width: 390, height: 844 }];
    const settle = async (page) => {
      await page.waitForLoadState('load').catch(() => {});
      await page.waitForLoadState('networkidle', { timeout: 15000 }).catch(() => {});
      await page.waitForTimeout(500);
    };
    const overflow = (page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    const shot = async (page, name) => { if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `${name}.png`) }); };
    const openOrder = async (page, o) => {
      await page.goto(`${BASE}/orders`);
      await settle(page);
      const row = page.locator('tr', { hasText: o.orderNumber }).first();
      await row.waitFor({ timeout: 20000 });
      await row.locator('button[title="Manage Order"]').click();
      await page.getByText('Status Management').waitFor({ timeout: 20000 });
      await page.getByRole('button', { name: 'Edit', exact: true }).click();
    };
    const picker = (page) => page.locator('label:has-text("Change Status") + div.relative');

    for (const vp of VIEWPORTS) {
      const context = await browser.newContext({ viewport: { width: vp.width, height: vp.height } });
      // The pages may ask for web fonts: nothing outside this machine is fetched.
      await context.route('**/*', (route) => (isLocal(route.request().url()) || /^(data|blob|about):/.test(route.request().url()) ? route.continue() : route.abort()));
      const page = await context.newPage();
      const pageErrors = [];
      page.on('pageerror', (error) => pageErrors.push(String(error?.message || error).slice(0, 300)));
      const worst = { px: 0, where: '' };
      const measure = async (where) => { const px = await overflow(page); if (px > worst.px) { worst.px = px; worst.where = where; } };

      if (vp.key === 'desktop') {
        // Through the sign-in form, as an admin does.
        await page.goto(`${BASE}/login`);
        await page.fill('#email', EMAIL);
        await page.fill('#password', PASSWORD);
        // Only the address matters here: the dashboard's own data may still be loading.
        await Promise.all([page.waitForURL('**/dashboard', { timeout: 90000, waitUntil: 'commit' }), page.click('button[type="submit"]')]);
      } else {
        // The same session as the API checks (one sign-in less against the limiter).
        await context.addCookies(cookie.split('; ').map((pair) => {
          const at = pair.indexOf('=');
          return { name: pair.slice(0, at), value: pair.slice(at + 1), url: BASE };
        }));
      }

      // --- the status picker on an order that is not disputed ---
      const accepted = await order(`screen-${vp.key}-accepted`, 'accepted');
      await openOrder(page, accepted);
      await picker(page).locator('> button').click();
      const refundedOption = picker(page).locator('[role="option"][aria-disabled="true"]');
      const optionText = (await refundedOption.allInnerTexts()).join(' | ');
      await refundedOption.first().scrollIntoViewIfNeeded().catch(() => {});
      await measure('order window, status picker open');
      await shot(page, `${vp.key}-orders-picker-accepted`);
      await refundedOption.first().click({ force: true }).catch(() => {});
      const stillChosen = (await picker(page).locator('> button').innerText()).trim();
      const stillOpenChoices = await picker(page).locator('button:has-text("Disputed")').count();
      check(`${vp.key}: on an accepted order Refunded is shown but cannot be chosen, with the way out under it`, (await refundedOption.count()) === 1 && optionText.includes('Refunded') && optionText.includes('Only when a dispute is settled') && optionText.includes('Cancel & Refund') && stillChosen === 'Accepted' && stillOpenChoices === 1, { optionText, stillChosen });

      // --- a dispute settled for the buyer in the browser ---
      const disputed = await order(`screen-${vp.key}-disputed`, 'disputed');
      const walletBefore = await wallet();
      await openOrder(page, disputed);
      await picker(page).locator('> button').click();
      const enabledRefunded = await picker(page).locator('button:has-text("Refunded")').count();
      const disabledAny = await picker(page).locator('[aria-disabled="true"]').count();
      await page.keyboard.press('Escape');
      await page.getByRole('button', { name: 'Rule for buyer · Refund order' }).click();
      const amountNote = await page.locator('label:has-text("Refund Amount") ~ p').first().innerText().catch(() => '');
      check(`${vp.key}: settling a dispute says what the Refund Amount does, and what to do when the money was already returned outside the wallet`,
        amountNote.includes('at most the order total ($52.50)') && amountNote.includes('Left empty, the order total is refunded') && amountNote.includes('Refund Balance')
          && amountNote.includes('Rule here first') && amountNote.includes('wallet automatically') && amountNote.includes('do not take it out by hand as well')
          && amountNote.includes('their wallet history shows "Balance deducted for PayPal refund"') && amountNote.includes('If that line does not appear') && amountNote.includes('look for the team email about this refund first') && amountNote.includes('then check the PayPal webhook')
          && amountNote.includes('Never refund in Stripe while the order is still Disputed') && !amountNote.includes('take the same amount out of their wallet afterwards'), amountNote);
      const decision = vp.key === 'desktop' ? 'Charge the publisher $2.50' : 'Do not charge the publisher';
      await page.getByRole('button', { name: decision }).click();
      await measure('order window, dispute ruling');
      await shot(page, `${vp.key}-orders-dispute-ruling`);
      await page.getByRole('button', { name: 'Save Changes' }).click();
      await page.getByText('Order updated successfully!').waitFor({ timeout: 20000 });
      const ruled = await readOrder(disputed.id);
      const wantFee = vp.key === 'desktop' ? 2.5 : 0;
      check(`${vp.key}: on a disputed order Refunded can be chosen, and "Rule for buyer" with "${decision}" refunds the buyer`, enabledRefunded === 1 && disabledAny === 0 && ruled.status === 'refunded' && (await wallet()) === money(walletBefore + 52.5) && (await feeOpen(disputed.id)) === wantFee, { enabledRefunded, disabledAny, status: ruled.status, fee: await feeOpen(disputed.id) });

      // --- an amount above the order total is refused in words ---
      const typo = await order(`screen-${vp.key}-typo`, 'disputed');
      const typoWallet = await wallet();
      await openOrder(page, typo);
      await page.getByRole('button', { name: 'Rule for buyer · Refund order' }).click();
      await page.locator('label:has-text("Refund Amount") + input').fill('525');
      await page.getByRole('button', { name: 'Do not charge the publisher' }).click();
      await page.getByRole('button', { name: 'Save Changes' }).click();
      const typoToast = await page.getByText('not more than the order total ($52.50)', { exact: false }).first().waitFor({ timeout: 20000 }).then(() => true, () => false);
      await measure('order window, refund amount refused');
      await page.waitForTimeout(700); // the message fades in
      await shot(page, `${vp.key}-orders-refund-amount-refused`);
      check(`${vp.key}: 525 typed for an order of $52.50 shows the refusal in words, the dispute stays open and the buyer is not credited`, typoToast && (await readOrder(typo.id)).status === 'disputed' && (await wallet()) === typoWallet, { typoToast });
      await page.waitForTimeout(4500); // let the message leave before the next one is looked for

      // --- the page is out of date: the order left the dispute behind its back ---
      const stale = await order(`screen-${vp.key}-stale`, 'disputed');
      await openOrder(page, stale);
      await move(stale.id, 'accepted');
      const staleBefore = await fingerprint(stale);
      await page.getByRole('button', { name: 'Rule for buyer · Refund order' }).click();
      await page.getByRole('button', { name: 'Do not charge the publisher' }).click();
      await page.getByRole('button', { name: 'Save Changes' }).click();
      const toast = page.getByText('Refunded can only be saved when a dispute is settled.', { exact: false });
      const shown = await toast.first().waitFor({ timeout: 20000 }).then(() => true, () => false);
      await measure('order window, refusal message');
      await page.waitForTimeout(700); // the message fades in
      await shot(page, `${vp.key}-orders-refusal-message`);
      check(`${vp.key}: a page that is out of date shows the server's refusal in words, and nothing is saved`, shown && (await fingerprint(stale)) === staleBefore, { shown });

      // --- the ledger drawer: give a fee back ---
      const fee = vp.key === 'desktop' ? disputed : await order(`screen-${vp.key}-fee`, 'refunded_after_acceptance');
      const feeBalance = await balance();
      await page.goto(`${BASE}/balance`);
      await settle(page);
      await page.getByRole('button', { name: 'Publishers', exact: true }).click();
      await page.fill('input[placeholder="Publisher email or user id"]', MAIL[PUBLISHER]);
      await page.getByRole('button', { name: 'Open ledger' }).first().click();
      const feeRow = page.locator('tr', { hasText: fee.orderNumber }).filter({ has: page.getByRole('button', { name: 'Give back' }) }).first();
      await feeRow.waitFor({ timeout: 20000 });
      const rowText = (await feeRow.innerText()).replace(/\s+/g, ' ');
      await measure('ledger drawer');
      await shot(page, `${vp.key}-ledger-fee-row`);
      await feeRow.getByRole('button', { name: 'Give back' }).click();
      await page.getByRole('heading', { name: 'Give back platform fee' }).waitFor({ timeout: 10000 });
      const formText = (await page.locator('div.fixed.inset-0').last().innerText()).replace(/\s+/g, ' ');
      const submit = page.getByRole('button', { name: 'Give back platform fee' });
      const disabledWithoutReason = await submit.isDisabled();
      await page.locator('div.fixed.inset-0').last().locator('textarea').fill('The refund was our decision');
      await measure('give-back form');
      await shot(page, `${vp.key}-ledger-give-back-form`);
      await submit.click();
      await page.getByText('The platform fee was returned to the publisher').waitFor({ timeout: 20000 });
      const resultText = (await page.locator('div.fixed.inset-0').last().innerText()).replace(/\s+/g, ' ');
      await shot(page, `${vp.key}-ledger-give-back-result`);
      await page.getByRole('button', { name: 'Done' }).click();
      const returnedRow = page.locator('tr', { hasText: fee.orderNumber }).filter({ hasText: /Returned/ }).first();
      await returnedRow.waitFor({ timeout: 20000 });
      const giveBackLeft = await page.locator('tr', { hasText: fee.orderNumber }).getByRole('button', { name: 'Give back' }).count();
      await measure('ledger drawer after the give-back');
      await shot(page, `${vp.key}-ledger-after`);
      check(`${vp.key}: the ledger shows the fee as "Platform fee" with a Give back button, and the form says what it does`, rowText.includes('Platform fee') && rowText.includes('-$2.50') && formText.includes('Return a platform fee that was charged for a refunded order by mistake') && formText.includes('shown to the publisher') && disabledWithoutReason, { rowText: rowText.slice(0, 200), formText: formText.slice(0, 300), disabledWithoutReason });
      check(`${vp.key}: giving it back in the browser returns the fee once and the row then reads Returned`, resultText.includes('A correction line was added to the statement') && giveBackLeft === 0 && (await balance()) === money(feeBalance + 2.5) && (await feeOpen(fee.id)) === 0, { resultText: resultText.slice(0, 200), giveBackLeft, balance: [feeBalance, await balance()] });
      check(`${vp.key}: nothing on these screens shows a database id of the order or the people`, ![rowText, formText, resultText].some((text) => text.includes(fee.id) || text.includes(BUYER)), '');

      if (vp.key === 'desktop') {
        await page.goto(`${BASE}/users/${PUBLISHER}`);
        await settle(page);
        await page.getByRole('button', { name: 'Open ledger' }).first().click();
        const opened = await page.locator('tr', { hasText: charged.orderNumber }).first().waitFor({ timeout: 20000 }).then(() => true, () => false);
        await measure('user page with the ledger');
        check('desktop: the same ledger opens from the user page', opened);
      }

      check(`${vp.key}: no sideways scrolling on any of these screens`, worst.px <= 0, worst);
      check(`${vp.key}: no script error on any of these screens`, pageErrors.length === 0, pageErrors);
      await context.close();
    }
    await browser.close();
  } else {
    skip('the screens (status picker, dispute ruling, ledger drawer) at 1440x900 and 390x844', 'PLAYWRIGHT_FROM not given');
  }
} catch (error) {
  check('the check ran to its end', false, String(error?.stack || error).slice(0, 900));
} finally {
  await cleanUp();
  const left = await must(db.from('marketplace_orders').select('_id', { count: 'exact', head: false }).like('_id', `${P}%`), 'count leftovers');
  check('the made-up people and orders are removed again', left.length === 0, left.length);
}

console.log(`\n${pass} passed, ${failures.length} failed, ${skipped} skipped · ${Math.round((Date.now() - startedAt) / 1000)} s`);
if (failures.length) {
  console.log('Failed:');
  for (const name of failures) console.log(`  - ${name}`);
  process.exit(1);
}
