/**
 * What a refund would cost the publisher of an order, said to the admin before
 * the status is saved. The money itself is moved by the database trigger
 * handle_order_dispute_earnings (record: App-Linkwatcher
 * migrations/refund_after_acceptance_charges_platform_fee.sql); the helpers
 * below repeat its reading of the order so the screen, the save route and the
 * emails state the same thing. Change them together with that function.
 *
 * An admin who saves Refunded decides whether the publisher is charged: the
 * choice is saved with the status as "orderDetails".refundFee and the database
 * function reads it (refundFeeAtStake says when there is something to decide).
 */

// Statuses that mean the publisher took the order on.
export const TAKEN_ON_STATUSES = [
  'accepted',
  'article_writing',
  'article_submitted',
  'article_approved',
  'submitted',
];

type HistoryEntry = { status?: string | null; changedAt?: string | null } | null | undefined;

// The entries of the current round that mean the publisher took the order on:
// those after the last time the order was in paid. An order that went back to
// paid starts a new round, so an earlier acceptance no longer counts.
function takenOnEntries(statusHistory: unknown): HistoryEntry[] {
  const list: HistoryEntry[] = Array.isArray(statusHistory) ? statusHistory : [];
  let lastPaid = -1;
  list.forEach((entry, index) => {
    if (entry?.status === 'paid') lastPaid = index;
  });
  return list
    .slice(lastPaid + 1)
    .filter((entry) => !!entry?.status && TAKEN_ON_STATUSES.includes(entry.status));
}

/** True when the publisher took the order on in its current round. */
export function publisherTookOrderOn(statusHistory: unknown): boolean {
  return takenOnEntries(statusHistory).length > 0;
}

/**
 * When the publisher took the order on in its current round (ISO time), or
 * null when they did not, or when one of the times cannot be read (the
 * database then charges nothing either).
 */
export function publisherTookOrderOnAt(statusHistory: unknown): string | null {
  const entries = takenOnEntries(statusHistory);
  if (entries.length === 0) return null;
  let earliest = Infinity;
  for (const entry of entries) {
    const time = Date.parse(String(entry?.changedAt ?? ''));
    if (Number.isNaN(time)) return null;
    earliest = Math.min(earliest, time);
  }
  return new Date(earliest).toISOString();
}

/**
 * The moment from which taking an order on can lead to the charge, read from
 * the database function order_refund_fee_rule_start (the one place that holds
 * it). Null when the rule is not switched on in this database: then nothing
 * is charged and the screens say nothing about a charge.
 */
export async function readRefundFeeRuleStart(
  client: { rpc: (fn: string) => PromiseLike<{ data: unknown; error: unknown }> }
): Promise<string | null> {
  try {
    const { data, error } = await client.rpc('order_refund_fee_rule_start');
    if (error || !data) return null;
    const time = Date.parse(String(data));
    return Number.isNaN(time) ? null : new Date(time).toISOString();
  } catch {
    return null;
  }
}

/** True when an order taken on at that moment falls under the rule. */
export function refundFeeRuleApplies(tookOnAt: string | null, ruleStart: string | null): boolean {
  if (!tookOnAt || !ruleStart) return false;
  return Date.parse(tookOnAt) >= Date.parse(ruleStart);
}

/**
 * The part of the buyer's platform fee that a refund of this amount gives
 * back. A refund of the whole order gives back the whole fee; a refund of the
 * price alone gives back none of it. With no amount the whole order counts,
 * as in the database.
 */
export function platformFeeInRefund(
  order: { platformFee?: number | null; totalPrice?: number | null },
  refund?: number | null
): number {
  const fee = Number(order.platformFee) || 0;
  const total = Number(order.totalPrice) || 0;
  const amount = typeof refund === 'number' && refund > 0 ? refund : total;
  const part = Math.min(fee, Math.max(amount - (total - fee), 0));
  return Math.round(part * 100) / 100;
}

export interface OrderRefundImpact {
  // The publisher took the order on in its current round, and when.
  tookOn: boolean;
  tookOnAt: string | null;
  // From when the rule applies (null = not switched on in the database).
  ruleStart: string | null;
  // The order falls under the rule: taken on at or after the start.
  chargeable: boolean;
  // Earnings credited to the publisher for this order (0 = never completed).
  earned: number;
  // Earnings of this order that a dispute holds back at the moment.
  held: number;
  // Platform fees already charged to the publisher for a refund of this order.
  feeCharged: number;
}

type LedgerRow = { type?: string | null; amount?: number | string | null; metadata?: any };

/** Reads the facts above from the order's history, its ledger rows and the rule's start. */
export function readRefundImpact(
  statusHistory: unknown,
  ledgerRows: LedgerRow[],
  ruleStart: string | null
): OrderRefundImpact {
  let earned = 0;
  let feeCharged = 0;
  let disputeHold = 0;
  let recoveredFromHold = 0;
  for (const row of ledgerRows) {
    const amount = Number(row.amount) || 0;
    const meta = row.metadata || {};
    if (row.type === 'earning') earned += amount;
    if (meta.disputeFeeRecovery === true) feeCharged -= amount;
    if (meta.dispute === true && (row.type === 'chargeback' || row.type === 'adjustment')) disputeHold -= amount;
    if (row.type === 'recovery' && 'fromDisputeHold' in meta && !('reversedAt' in meta)) {
      recoveredFromHold += Number(meta.fromDisputeHold) || 0;
    }
  }
  const tookOnAt = publisherTookOrderOnAt(statusHistory);
  return {
    tookOn: publisherTookOrderOn(statusHistory),
    tookOnAt,
    ruleStart,
    chargeable: refundFeeRuleApplies(tookOnAt, ruleStart),
    earned: Math.round(earned * 100) / 100,
    held: Math.round((Math.max(disputeHold, 0) + recoveredFromHold) * 100) / 100,
    feeCharged: Math.round(feeCharged * 100) / 100,
  };
}

// The admin's choice when saving Refunded: charge the publisher the platform
// fees that go back to the buyer, or not.
export type RefundFeeDecision = 'charge' | 'waive';

export function isRefundFeeDecision(value: unknown): value is RefundFeeDecision {
  return value === 'charge' || value === 'waive';
}

/**
 * What saving Refunded on this order would charge the publisher in platform
 * fees if nobody decided otherwise: the same reading as the database
 * function. Above zero means the admin has to choose (charge or waive) before
 * the refund is saved; the order window shows the choice and the save route
 * refuses a refund without it, both from this one function.
 *   - An order the publisher was paid for (earnings credited): only when a
 *     dispute is settled for the buyer and the earnings are held; the amount
 *     is the refund minus those earnings.
 *   - An order never paid out: the buyer platform fee inside the refund, when
 *     the publisher took the order on at or after the rule's start.
 * Never for featured placements, a refund of a cancelled order, or an order
 * that was already charged.
 */
export function refundFeeAtStake(
  order: {
    status?: string | null;
    serviceType?: string | null;
    publisherId?: string | null;
    buyerId?: string | null;
    platformFee?: number | null;
    totalPrice?: number | null;
  },
  impact: OrderRefundImpact | null | undefined,
  refund?: number | null
): number {
  if (!impact || !order.publisherId) return 0;
  if (order.status === 'refunded') return 0;
  if (impact.feeCharged > 0) return 0;
  const total = Number(order.totalPrice) || 0;
  const amount = typeof refund === 'number' && refund > 0 ? refund : total;

  if (impact.earned > 0) {
    if (order.status !== 'disputed' || !order.buyerId) return 0;
    if (impact.held < impact.earned) return 0;
    const fees = Math.round((Math.min(amount, total) - impact.earned) * 100) / 100;
    return fees > 0 ? fees : 0;
  }

  if (order.status === 'cancelled' || order.serviceType === 'featured_domain') return 0;
  if (!impact.chargeable) return 0;
  return platformFeeInRefund(order, amount);
}

/** The decision an admin left on a refunded order, if any. */
export function readRefundFeeDecision(
  orderDetails: unknown
): { decision: RefundFeeDecision; decidedAt: string | null } | null {
  if (!orderDetails || typeof orderDetails !== 'object' || Array.isArray(orderDetails)) return null;
  const stored = (orderDetails as Record<string, any>).refundFee;
  if (!stored || typeof stored !== 'object' || !isRefundFeeDecision(stored.decision)) return null;
  return {
    decision: stored.decision,
    decidedAt: typeof stored.decidedAt === 'string' ? stored.decidedAt : null,
  };
}
