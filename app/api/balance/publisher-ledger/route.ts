import { NextRequest, NextResponse } from 'next/server';
import { supabase } from '@/lib/supabase';
import { requireSuperAdmin } from '@/lib/auth';
import {
  sendTrueEmailer,
  formatEarningsRecoveredEmail,
  formatRepaymentReceivedEmail,
} from '@/lib/email';

// Publisher ledger tools for super admins (App-Linkwatcher
// migrations/publisher_ledger_repayment_recovery.sql):
//
//   GET  ?owing=1                       publishers whose balance is below zero
//   GET  ?q=<email or users._id>        one publisher: balance, open payouts, full statement
//   GET  ?q=<...>&order=MP-...          an order of that publisher and what can still be recovered
//   POST { action: 'repayment' | 'recovery' | 'reverse', userId, requestId, ... }
//
// 'reverse' undoes one repayment or recovery entered by mistake, and gives back
// a platform fee that was charged for a refunded order (App-Linkwatcher
// migrations/publisher_ledger_fee_give_back.sql).
//
// Every change goes through one database function that locks the publisher's
// balance and is idempotent on requestId, so a double click never moves money
// twice. Super admins only: this moves money.

const PAGE = 1000;
const ACTIVITY_URL = 'https://app.linkwatcher.io/marketplace/publisher/earnings?activity=1';

const REPAYMENT_METHODS = ['paypal', 'bank_transfer', 'stripe', 'crypto', 'other'] as const;
const REPAYMENT_METHOD_LABELS: Record<string, string> = {
  paypal: 'PayPal',
  bank_transfer: 'bank transfer',
  stripe: 'card (Stripe)',
  crypto: 'crypto',
  other: 'manual payment',
};

const RECOVERY_REASONS: Record<string, string> = {
  link_removed: 'Link removed from the post',
  post_removed: 'Post deleted or unpublished',
  link_changed: 'Link changed after delivery',
  page_unavailable: 'Page no longer available',
  other: 'Other reason',
};

const usd = (n: number) => `${n < 0 ? '-' : ''}$${Math.abs(n).toFixed(2)}`;
const round2 = (n: unknown) => Math.round((Number(n) || 0) * 100) / 100;

function toIsoUtc(value: unknown): string | null {
  if (!value) return null;
  const s = String(value).replace(' ', 'T');
  const zoned = /([zZ]|[+-]\d{2}:?\d{2})$/.test(s) ? s : `${s}Z`;
  const d = new Date(zoned);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

// Database refusals (raise exception 'ledger:<code>' using detail = ...) in words.
function ledgerError(error: { message?: string; details?: string | null }) {
  const code = String(error?.message || '').replace(/^ledger:/, '');
  const detail = error?.details ? String(error.details) : '';
  const amount = detail && !Number.isNaN(Number(detail)) ? usd(Number(detail)) : detail;
  const map: Record<string, [number, string]> = {
    user_required: [400, 'Choose a publisher first.'],
    user_not_found: [404, 'No user found.'],
    no_publisher_balance: [409, 'This user has no publisher balance yet.'],
    request_id_required: [400, 'The request is missing its id. Close the window and try again.'],
    amount_invalid: [400, 'Enter an amount above zero (at most $100,000).'],
    amount_decimals: [400, 'The amount can have at most 2 decimal places.'],
    nothing_owed: [409, 'This publisher does not owe anything: their balance is not below zero.'],
    exceeds_owed: [409, `That is more than they owe (${amount}).`],
    reason_invalid: [400, 'Choose a reason.'],
    note_required: [400, 'Write a note to the publisher when the reason is Other.'],
    order_required: [400, 'Enter the order number this recovery is for.'],
    order_not_found: [404, 'No order with that number.'],
    order_not_publisher: [409, 'That order belongs to another publisher.'],
    order_featured: [409, 'Featured listing orders carry no earnings to recover.'],
    nothing_recoverable: [409, `Nothing left to recover on this order (status: ${detail || 'unknown'}). The earnings were never credited or were already recovered.`],
    exceeds_recoverable: [409, `That is more than they still hold from this order (${amount}).`],
    entry_required: [400, 'Choose the entry to reverse.'],
    entry_not_found: [404, 'That entry was not found for this publisher.'],
    entry_not_reversible: [409, 'Only repayments, recoveries and platform fees charged for a refunded order can be reversed here.'],
    fee_already_returned: [409, 'This platform fee was already returned to the publisher: the order was completed afterwards, or the fee was given back before. Nothing was changed.'],
    entry_already_reversed: [409, 'This entry was already reversed.'],
    reason_required: [400, 'Write why you are reversing it (the publisher sees it).'],
    entry_dispute_open: [409, 'This recovery was taken from a dispute hold and the order is still disputed. Settle the dispute first, then reverse it.'],
  };
  const known = map[code];
  if (known) return NextResponse.json({ success: false, error: known[1], code }, { status: known[0] });
  console.error('[publisher-ledger] database error:', error);
  return NextResponse.json({ success: false, error: 'The change could not be saved. Nothing was changed.' }, { status: 500 });
}

async function resolveUser(input: string) {
  const q = input.trim();
  const query = supabase.from('users').select('_id, email, fullName, isSuspended, suspensionReason, suspendedAt');
  // Emails are stored in lower case and unique on lower(email): an exact match.
  const { data, error } = await (q.includes('@') ? query.eq('email', q.toLowerCase()) : query.eq('_id', q)).limit(1);
  if (error) throw error;
  return data?.[0] || null;
}

async function readLedger(userId: string) {
  const rows: any[] = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await supabase
      .from('publisher_balance_transactions')
      .select('_id, type, amount, "balanceAfter", "relatedOrderId", "relatedPayoutId", description, metadata, "createdAt"')
      .eq('userId', userId)
      .order('createdAt', { ascending: true })
      .order('_id', { ascending: true })
      .range(from, from + PAGE - 1);
    if (error) throw error;
    rows.push(...(data || []));
    if (!data || data.length < PAGE) break;
  }
  return rows;
}

async function orderNumbersFor(ids: string[]) {
  const map = new Map<string, string>();
  for (let i = 0; i < ids.length; i += 100) {
    const { data, error } = await supabase
      .from('marketplace_orders')
      .select('_id, "orderNumber"')
      .in('_id', ids.slice(i, i + 100));
    if (error) throw error;
    (data || []).forEach((o: any) => map.set(o._id, o.orderNumber));
  }
  return map;
}

const TYPE_ORDER: Record<string, number> = {
  earning: 0, adjustment: 1, refund: 2, repayment: 3, chargeback: 4, recovery: 5, payout: 6, fee: 7,
};

const TYPE_LABELS: Record<string, string> = {
  earning: 'Earning',
  payout: 'Payout',
  fee: 'Fee',
  refund: 'Payout returned',
  adjustment: 'Adjustment',
  chargeback: 'Hold / chargeback',
  repayment: 'Repayment',
  recovery: 'Recovery',
};

async function buildAdminStatement(userId: string) {
  const ledger = await readLedger(userId);
  const missingOrderIds = [
    ...new Set(ledger.filter((r) => r.relatedOrderId && !r.metadata?.orderNumber).map((r) => r.relatedOrderId)),
  ] as string[];
  const orderNumbers = await orderNumbersFor(missingOrderIds);
  const timeOf = (r: any) => new Date(toIsoUtc(r.createdAt) || 0).getTime();
  const sorted = [...ledger].sort((a, b) => timeOf(a) - timeOf(b) || (TYPE_ORDER[a.type] ?? 9) - (TYPE_ORDER[b.type] ?? 9));
  // Platform fees charged for a refunded order, per order: what is still
  // charged (charges and returns added up) and when the database last returned
  // a fee by itself (the order was completed after all). A charge can be given
  // back only while its fee is still charged; the database function applies the
  // same two rules and has the last word.
  const feeOpenByOrder = new Map<string, number>();
  const feeReturnedAtByOrder = new Map<string, number>();
  for (const r of ledger) {
    const meta = r.metadata || {};
    if (!r.relatedOrderId || meta.disputeFeeRecovery !== true) continue;
    const amount = round2(r.amount);
    feeOpenByOrder.set(r.relatedOrderId, round2((feeOpenByOrder.get(r.relatedOrderId) || 0) - amount));
    if (amount > 0 && !meta.reversesEntryId) {
      feeReturnedAtByOrder.set(r.relatedOrderId, Math.max(feeReturnedAtByOrder.get(r.relatedOrderId) || 0, timeOf(r)));
    }
  }
  let running = 0;
  const entries = sorted.map((r) => {
    const amount = round2(r.amount);
    running = round2(running + amount);
    const meta = r.metadata || {};
    // A platform fee charged because an order was refunded after the publisher
    // took it on (or after a dispute). It can be charged without an admin
    // choosing it (the buyer claims the refund of a rejected order, a refund is
    // made at the payment provider), so a wrong one can be given back here.
    const feeCharge = r.type === 'chargeback' && meta.disputeFeeRecovery === true && amount < 0;
    const feeStillCharged =
      feeCharge &&
      !!r.relatedOrderId &&
      (feeOpenByOrder.get(r.relatedOrderId) || 0) >= round2(-amount) &&
      !((feeReturnedAtByOrder.get(r.relatedOrderId) || 0) >= timeOf(r));
    const reversible = (r.type === 'repayment' || r.type === 'recovery' || feeStillCharged) && !meta.reversedAt;
    return {
      id: r._id as string,
      date: toIsoUtc(r.createdAt),
      type: r.type as string,
      typeLabel: feeCharge ? 'Platform fee' : TYPE_LABELS[r.type] || r.type,
      feeCharge,
      description: r.description || '',
      amount,
      balanceAfter: running,
      orderNumber: meta.orderNumber || (r.relatedOrderId ? orderNumbers.get(r.relatedOrderId) || null : null),
      reference: meta.reference || null,
      method: meta.method || null,
      reasonLabel: meta.reasonLabel || null,
      publicNote: meta.publicNote || null,
      internalNote: meta.internalNote || meta.note || null,
      recordedBy: meta.recordedBy || null,
      reversedAt: meta.reversedAt || null,
      reversedBy: meta.reversedBy || null,
      reversalReason: meta.reversalReason || null,
      reversible,
    };
  });
  return entries.reverse();
}

async function publisherSnapshot(userId: string) {
  const [{ data: balance, error: balanceError }, { data: payouts, error: payoutsError }] = await Promise.all([
    supabase
      .from('publisher_balances')
      .select('"currentBalance", "totalEarned", "totalWithdrawn", "totalFees"')
      .eq('userId', userId)
      .maybeSingle(),
    supabase
      .from('publisher_payouts')
      .select('amount, "paymentMethod", status, "createdAt"')
      .eq('userId', userId)
      .in('status', ['pending', 'processing'])
      .order('createdAt', { ascending: false }),
  ]);
  if (balanceError) throw balanceError;
  if (payoutsError) throw payoutsError;
  if (!balance) return null;
  const current = round2(balance.currentBalance);
  return {
    summary: {
      balance: current,
      owed: current < 0 ? round2(-current) : 0,
      totalEarned: round2(balance.totalEarned),
      totalWithdrawn: round2(balance.totalWithdrawn),
      totalFees: round2(balance.totalFees),
    },
    openPayouts: (payouts || []).map((p: any) => ({
      amount: round2(p.amount),
      method: p.paymentMethod,
      status: p.status,
      createdAt: toIsoUtc(p.createdAt),
    })),
  };
}

export async function GET(request: NextRequest) {
  const admin = await requireSuperAdmin();
  if (!admin.ok) {
    return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 });
  }

  try {
    const params = request.nextUrl.searchParams;

    if (params.get('owing')) {
      const { data, error } = await supabase
        .from('publisher_balances')
        .select('"userId", "currentBalance", "updatedAt", user:users!"userId"(_id, email, fullName, isSuspended)')
        .lt('currentBalance', 0)
        .order('currentBalance', { ascending: true })
        .limit(500);
      if (error) throw error;
      const publishers = (data || [])
        .filter((row: any) => row.user)
        .map((row: any) => ({
          userId: row.userId,
          email: row.user.email,
          fullName: row.user.fullName,
          isSuspended: !!row.user.isSuspended,
          balance: round2(row.currentBalance),
          owed: round2(-Number(row.currentBalance)),
          updatedAt: toIsoUtc(row.updatedAt),
        }));
      return NextResponse.json({
        success: true,
        publishers,
        totalOwed: round2(publishers.reduce((sum, p) => sum + p.owed, 0)),
      });
    }

    const q = (params.get('q') || '').trim();
    if (!q) {
      return NextResponse.json({ success: false, error: 'Enter the publisher email or user id.' }, { status: 400 });
    }
    const user = await resolveUser(q);
    if (!user) {
      return NextResponse.json({ success: false, error: q.includes('@') ? 'No user found with that email.' : 'No user found with that id.' }, { status: 404 });
    }

    const orderNumber = (params.get('order') || '').trim().toUpperCase();
    if (orderNumber) {
      const { data: order, error: orderError } = await supabase
        .from('marketplace_orders')
        .select('_id, "orderNumber", "publisherId", status, "serviceType", "publisherEarnings", "completedAt", "publishedUrl", domain:domains!domainId(domainName)')
        .eq('orderNumber', orderNumber)
        .maybeSingle();
      if (orderError) throw orderError;
      if (!order) return NextResponse.json({ success: false, error: 'No order with that number.' }, { status: 404 });
      if (order.publisherId !== user._id) {
        return NextResponse.json({ success: false, error: 'That order belongs to another publisher.' }, { status: 409 });
      }
      const { data: net, error: netError } = await supabase.rpc('publisher_ledger_order_net', {
        p_user_id: user._id,
        p_order_id: order._id,
        p_order_number: order.orderNumber,
      });
      if (netError) throw netError;
      // A disputed order's earnings already left the balance as a dispute hold.
      // Recovering takes from that hold first, so nothing is taken twice.
      let heldForDispute = 0;
      if (order.status === 'disputed' && order.serviceType !== 'featured_domain') {
        const { data: hold, error: holdError } = await supabase.rpc('publisher_ledger_order_dispute_hold', {
          p_user_id: user._id,
          p_order_id: order._id,
        });
        if (holdError) throw holdError;
        heldForDispute = Math.max(0, round2(hold));
      }
      const recoverable = order.serviceType === 'featured_domain' ? 0 : round2(Math.max(0, round2(net)) + heldForDispute);
      return NextResponse.json({
        success: true,
        order: {
          orderNumber: order.orderNumber,
          status: order.status,
          serviceType: order.serviceType,
          domainName: (order as any).domain?.domainName || null,
          publisherEarnings: round2(order.publisherEarnings),
          completedAt: toIsoUtc(order.completedAt),
          publishedUrl: order.publishedUrl || null,
          recoverable,
          heldForDispute,
        },
      });
    }

    const snapshot = await publisherSnapshot(user._id);
    if (!snapshot) {
      return NextResponse.json({ success: false, error: 'This user has no publisher balance yet.' }, { status: 404 });
    }
    const entries = params.get('summary') ? [] : await buildAdminStatement(user._id);
    return NextResponse.json({
      success: true,
      user: {
        _id: user._id,
        email: user.email,
        fullName: user.fullName,
        isSuspended: !!user.isSuspended,
        suspensionReason: user.suspensionReason || null,
      },
      ...snapshot,
      entries,
    });
  } catch (error) {
    console.error('[publisher-ledger] GET failed:', error);
    return NextResponse.json({ success: false, error: 'Could not load the publisher ledger.' }, { status: 500 });
  }
}

async function notifyPublisher(opts: {
  userId: string;
  email: string;
  fullName: string | null;
  sendEmail: boolean;
  notification: { type: string; title: string; message: string; data: Record<string, unknown> };
  subject: string;
  html: string;
}) {
  const { error: notifyError } = await supabase.from('marketplace_notifications').insert({
    userId: opts.userId,
    type: opts.notification.type,
    title: opts.notification.title,
    message: opts.notification.message,
    data: { role: 'publisher', actionUrl: '/marketplace/publisher/earnings?activity=1', ...opts.notification.data },
    read: false,
  });
  if (notifyError) console.error('[publisher-ledger] notification insert failed:', notifyError);

  if (!opts.sendEmail || !opts.email) return { emailed: false };
  try {
    const result = await sendTrueEmailer({
      kind: 'marketplace.money',
      to: [{ email: opts.email, ...(opts.fullName ? { name: opts.fullName } : {}) }],
      subject: opts.subject,
      senderName: 'Linkwatcher Marketplace',
      senderEmail: 'marketplace@linkwatcher.io',
      replyTo: 'support@linkwatcher.io',
      htmlContent: opts.html,
    });
    return { emailed: !!result?.success };
  } catch (mailError) {
    console.error('[publisher-ledger] email failed (non-blocking):', mailError);
    return { emailed: false };
  }
}

export async function POST(request: NextRequest) {
  const admin = await requireSuperAdmin();
  if (!admin.ok) {
    return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 });
  }

  let body: any;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ success: false, error: 'Invalid request.' }, { status: 400 });
  }

  const action = String(body?.action || '');
  const userId = typeof body?.userId === 'string' ? body.userId.trim() : '';
  const requestId = typeof body?.requestId === 'string' ? body.requestId.trim() : '';
  if (!userId) return NextResponse.json({ success: false, error: 'Choose a publisher first.' }, { status: 400 });
  if (!/^[A-Za-z0-9_-]{8,64}$/.test(requestId)) {
    return NextResponse.json({ success: false, error: 'The request is missing its id. Close the window and try again.' }, { status: 400 });
  }

  try {
    const user = await resolveUser(userId);
    if (!user) return NextResponse.json({ success: false, error: 'No user found.' }, { status: 404 });
    const adminEmail = admin.email || 'admin';

    if (action === 'repayment') {
      const amount = Number(body.amount);
      const method = (REPAYMENT_METHODS as readonly string[]).includes(body.method) ? body.method : 'other';
      const reference = typeof body.reference === 'string' ? body.reference.trim().slice(0, 200) : '';
      const note = typeof body.note === 'string' ? body.note.trim().slice(0, 1000) : '';
      const { data, error } = await supabase.rpc('admin_record_publisher_repayment', {
        p_user_id: user._id,
        p_amount: amount,
        p_method: method,
        p_reference: reference || null,
        p_note: note || null,
        p_admin: adminEmail,
        p_request_id: requestId,
        p_lift_suspension: !!body.liftSuspension,
      });
      if (error) return ledgerError(error);
      const result = (data || {}) as Record<string, any>;
      let emailed = false;
      if (!result.alreadyApplied) {
        const balanceAfter = round2(result.balanceAfter);
        const sent = await notifyPublisher({
          userId: user._id,
          email: user.email,
          fullName: user.fullName,
          sendEmail: !!body.notify,
          notification: {
            type: 'repayment_received',
            title: 'Payment received',
            message: `We received your payment of ${usd(round2(result.amount))}. Your publisher balance is now ${usd(balanceAfter)}.${result.unsuspended ? ' Your account is active again.' : ''}`,
            data: { amount: round2(result.amount) },
          },
          subject: `We received your payment of ${usd(round2(result.amount))}`,
          html: formatRepaymentReceivedEmail({
            fullName: user.fullName,
            amount: round2(result.amount),
            methodLabel: REPAYMENT_METHOD_LABELS[method],
            reference: reference || null,
            balanceAfter,
            unsuspended: !!result.unsuspended,
            activityUrl: ACTIVITY_URL,
          }),
        });
        emailed = sent.emailed;
      }
      return NextResponse.json({ success: true, action, result, emailed });
    }

    if (action === 'recovery') {
      const amount = Number(body.amount);
      const reason = String(body.reason || '');
      const publicNote = typeof body.publicNote === 'string' ? body.publicNote.trim().slice(0, 500) : '';
      const internalNote = typeof body.internalNote === 'string' ? body.internalNote.trim().slice(0, 1000) : '';
      const orderNumber = typeof body.orderNumber === 'string' ? body.orderNumber.trim().toUpperCase() : '';
      const suspensionReason = typeof body.suspensionReason === 'string' ? body.suspensionReason.trim().slice(0, 1000) : '';
      const { data, error } = await supabase.rpc('admin_recover_publisher_earnings', {
        p_user_id: user._id,
        p_amount: amount,
        p_reason: reason,
        p_public_note: publicNote || null,
        p_internal_note: internalNote || null,
        p_order_number: orderNumber || null,
        p_admin: adminEmail,
        p_request_id: requestId,
        p_suspend: !!body.suspend,
        p_suspension_reason: suspensionReason || null,
      });
      if (error) return ledgerError(error);
      const result = (data || {}) as Record<string, any>;
      let emailed = false;
      if (!result.alreadyApplied) {
        let domainName: string | null = null;
        if (result.orderNumber) {
          const { data: order } = await supabase
            .from('marketplace_orders')
            .select('domain:domains!domainId(domainName)')
            .eq('orderNumber', result.orderNumber)
            .maybeSingle();
          domainName = (order as any)?.domain?.domainName || null;
        }
        const recovered = round2(result.amount);
        const balanceAfter = round2(result.balanceAfter);
        const reasonLabel = RECOVERY_REASONS[reason] || 'Other reason';
        const sent = await notifyPublisher({
          userId: user._id,
          email: user.email,
          fullName: user.fullName,
          sendEmail: !!body.notify,
          notification: {
            type: 'earnings_recovered',
            title: 'Earnings recovered',
            message: `${usd(recovered)} was recovered from your balance${result.orderNumber ? ` for order #${result.orderNumber}` : ''}: ${reason === 'other' ? publicNote : reasonLabel}. Your publisher balance is now ${usd(balanceAfter)}.${balanceAfter < 0 ? ' Contact support@linkwatcher.io for an invoice to settle it (PayPal, Stripe or crypto).' : ''}`,
            data: { amount: recovered, orderNumber: result.orderNumber || null },
          },
          subject: result.orderNumber
            ? `Earnings recovered for order #${result.orderNumber}`
            : 'Earnings recovered from your publisher balance',
          html: formatEarningsRecoveredEmail({
            fullName: user.fullName,
            amount: recovered,
            orderNumber: result.orderNumber || null,
            domainName,
            reasonLabel: reason === 'other' ? null : reasonLabel,
            publicNote: publicNote || null,
            balanceAfter,
            suspended: !!result.suspended || !!result.alreadySuspended,
            activityUrl: ACTIVITY_URL,
          }),
        });
        emailed = sent.emailed;
      }
      return NextResponse.json({ success: true, action, result, emailed });
    }

    if (action === 'reverse') {
      const entryId = typeof body.entryId === 'string' ? body.entryId.trim() : '';
      const reason = typeof body.reason === 'string' ? body.reason.trim().slice(0, 500) : '';
      const { data, error } = await supabase.rpc('admin_reverse_publisher_ledger_entry', {
        p_user_id: user._id,
        p_entry_id: entryId,
        p_reason: reason,
        p_admin: adminEmail,
        p_request_id: requestId,
      });
      if (error) return ledgerError(error);
      const result = (data || {}) as Record<string, any>;
      if (!result.alreadyApplied) {
        const amount = round2(result.amount);
        const balanceAfter = round2(result.balanceAfter);
        const { error: notifyError } = await supabase.from('marketplace_notifications').insert({
          userId: user._id,
          type: 'balance_corrected',
          title: 'Balance corrected',
          message: result.reversedType === 'platform_fee'
            ? `The platform fee of ${usd(amount)} charged${result.orderNumber ? ` for order #${result.orderNumber}` : ' for a refunded order'} was returned to your balance. Your publisher balance is now ${usd(balanceAfter)}.`
            : result.reversedType === 'recovery'
            ? `A recovery of ${usd(amount)} was reversed and added back to your balance. Your publisher balance is now ${usd(balanceAfter)}.`
            : `A repayment of ${usd(-amount)} recorded on your account was corrected. Your publisher balance is now ${usd(balanceAfter)}.`,
          data: { role: 'publisher', actionUrl: '/marketplace/publisher/earnings?activity=1', amount },
          read: false,
        });
        if (notifyError) console.error('[publisher-ledger] notification insert failed:', notifyError);
      }
      return NextResponse.json({ success: true, action, result });
    }

    return NextResponse.json({ success: false, error: 'Unknown action.' }, { status: 400 });
  } catch (error) {
    console.error('[publisher-ledger] POST failed:', error);
    return NextResponse.json({ success: false, error: 'The change could not be saved.' }, { status: 500 });
  }
}
