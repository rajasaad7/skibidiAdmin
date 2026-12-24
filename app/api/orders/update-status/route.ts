import { NextRequest, NextResponse } from 'next/server';
import { supabase } from '@/lib/supabase';
import { checkAuth, getUserRole } from '@/lib/auth';
import { sendTrueEmailer, formatOrderDisputeEmail, formatOrderDisputeResolvedEmail } from '@/lib/email';
import {
  publisherTookOrderOnAt,
  readRefundFeeRuleStart,
  refundFeeRuleApplies,
  readRefundImpact,
  refundFeeAtStake,
  isRefundFeeDecision,
} from '@/lib/orderRefundImpact';

// A refund amount must be above 0 and at most the total the order has in the
// database. Answers the sentence for the admin, or null when the amount is fine.
function refundAmountRefusal(typed: unknown, storedTotal: unknown): string | null {
  const amount = Number(typed);
  const orderTotal = Number(storedTotal);
  const hasTotal = Number.isFinite(orderTotal) && orderTotal > 0;
  if (Number.isFinite(amount) && amount > 0 && (!hasTotal || amount <= orderTotal + 0.001)) return null;
  return hasTotal
    ? `The refund amount must be more than 0 and not more than the order total ($${orderTotal.toFixed(2)}). Nothing was saved.`
    : 'The refund amount must be more than 0. Nothing was saved.';
}

// True when a figure sent with a save is not the one the order has in the
// database. Not sent is not a change, empty and null count as 0, and less
// than half a cent apart is the same figure. Anything that is not one number
// (a word, a list, yes or no) counts as a change.
function figureChanged(sent: unknown, stored: unknown): boolean {
  if (sent === undefined) return false;
  if (sent !== null && typeof sent !== 'number' && typeof sent !== 'string') return true;
  const next = sent === null || sent === '' ? 0 : Number(sent);
  const now = stored === null || stored === undefined || stored === '' ? 0 : Number(stored);
  return !(Math.abs(next - now) < 0.005);
}

export async function POST(request: NextRequest) {
  // The middleware lets only a signed-in super admin reach this path. The
  // route asks again by itself: saving a status can move money (a dispute
  // settled as refunded credits the buyer's wallet), so it does not depend on
  // the middleware alone.
  if (!(await checkAuth())) {
    return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 });
  }
  if ((await getUserRole()) !== 'super_admin') {
    return NextResponse.json({ success: false, error: 'Forbidden' }, { status: 403 });
  }

  try {
    const {
      orderId,
      status,
      // Core order fields
      serviceType,
      buyerId,
      publisherId,
      domainId,
      // Price fields
      basePrice,
      platformFee,
      totalPrice,
      publisherEarnings,
      contentWritingFee,
      requestContentWriting,
      // Payment fields
      paymentMethod,
      paymentStatus,
      paddleTransactionId,
      stripeTransactionId,
      stripeSessionId,
      // Buyer content fields
      articleTitle,
      articleContent,
      specialRequirements,
      targetUrl,
      anchorText,
      googleDocsLink,
      // Seller fields
      publishedUrl,
      completionNotes,
      // Admin remarks
      rejectionReason,
      refundReason,
      refundedAmount,
      disputeReason,
      // The admin's choice when saving Refunded: 'charge' or 'waive' the
      // platform fees the publisher would be charged for this refund.
      refundFeeDecision
    } = await request.json();

    // Snapshot the current state before writing so we can detect a fresh
    // dispute transition (email + history stamping happen only then) and a
    // dispute settlement (disputed -> completed/refunded, emails both parties).
    let existingOrder: any = null;
    if (status === 'disputed' || status === 'completed' || status === 'refunded' || status === 'refund_requested') {
      const { data } = await supabase
        .from('marketplace_orders')
        .select('_id, status, disputeReason, orderNumber, publisherId, buyerId, serviceType, platformFee, totalPrice, statusHistory, orderDetails, domains(domainName)')
        .eq('_id', orderId)
        .single();
      existingOrder = data;
    }

    // Refunded is the outcome of a dispute. Only then does the database credit
    // the buyer's wallet (handle_order_dispute_earnings) and do both sides get
    // an email. Saved from any other status it only changed the status: the
    // buyer got no money back and nobody was told. So it is refused here, and
    // the message names the two ways that do refund: Cancel & Refund (the
    // publisher is not charged) and a dispute settled for the buyer. An order
    // that is already refunded can still be edited. Refunds made by the buyer's
    // own claim or at the payment provider do not pass through this route.
    if (status === 'refunded') {
      if (!existingOrder) {
        return NextResponse.json(
          { success: false, code: 'order_not_read', error: 'The order could not be read, so nothing was saved. Reload the page and try again.' },
          { status: 409 }
        );
      }
      if (existingOrder.status !== 'disputed' && existingOrder.status !== 'refunded') {
        return NextResponse.json(
          {
            success: false,
            code: 'refund_needs_dispute',
            error: 'Refunded can only be saved when a dispute is settled. For a duplicate or mistaken order use Cancel & Refund. When the publisher is at fault, set the order to Disputed first, then to Refunded.',
          },
          { status: 409 }
        );
      }
      // Settling a dispute as refunded credits the buyer's wallet with the
      // refund amount, and the database sets no upper limit. An amount above
      // the order total (525 typed for 52.50) would credit more than the buyer
      // paid, so it is refused here. The limit is the total the order has in
      // the database, never a total sent in the same save. Left empty, the
      // order total is refunded (an amount stored earlier is cleared further
      // down). An order that is already refunded only keeps the figure as a
      // record (a refund made at the payment provider can include the handling
      // fee), so nothing is checked there.
      if (existingOrder.status === 'disputed' && refundedAmount !== undefined && refundedAmount !== null && refundedAmount !== '') {
        const refusal = refundAmountRefusal(refundedAmount, existingOrder.totalPrice);
        if (refusal) {
          return NextResponse.json({ success: false, code: 'refund_amount_invalid', error: refusal }, { status: 400 });
        }
      }
      // A ruling pays by the order's own figures: the database works out the
      // refund and the platform fee from the total and the fee of the row
      // being saved (handle_order_dispute_earnings). A figure changed in the
      // same save would be paid by before anybody saw it stored: with the
      // amount left empty the refund is the total, so 1000 typed into Total
      // Price on a 52.50 order credited 1000. So the save that rules a dispute
      // for the buyer may not change them. The figures are saved first, in a
      // save of their own, and the dispute is ruled after that. (The page shows
      // the sentence of this code; it only sends a figure that was changed.)
      if (existingOrder.status === 'disputed' && (figureChanged(totalPrice, existingOrder.totalPrice) || figureChanged(platformFee, existingOrder.platformFee))) {
        return NextResponse.json(
          {
            success: false,
            code: 'refund_amount_invalid',
            error: 'Total Price and Platform Fee cannot be changed in the save that rules a dispute for the buyer, because the refund and the fee are worked out from them. Save the new figures first, then rule. Nothing was saved.',
          },
          { status: 400 }
        );
      }
    }

    // An amount saved with Refund Requested stays on the order, so it gets the
    // same limits as the amount of a ruling.
    if (status === 'refund_requested' && refundedAmount !== undefined && refundedAmount !== null && refundedAmount !== '') {
      if (!existingOrder) {
        return NextResponse.json(
          { success: false, code: 'order_not_read', error: 'The order could not be read, so nothing was saved. Reload the page and try again.' },
          { status: 409 }
        );
      }
      const refusal = refundAmountRefusal(refundedAmount, existingOrder.totalPrice);
      if (refusal) {
        return NextResponse.json({ success: false, code: 'refund_amount_invalid', error: refusal }, { status: 400 });
      }
    }

    // The database pays a ruling to the buyer, charges or credits the publisher
    // and decides on the fee by the service type of the row being saved. So the
    // save that rules a dispute, either way, may not move the order to another
    // buyer, publisher or service type: that is a save of its own.
    const rulingADispute = existingOrder?.status === 'disputed' && (status === 'refunded' || status === 'completed');
    const partyChanged = (sent: unknown, stored: unknown) => sent !== undefined && String(sent ?? '') !== String(stored ?? '');
    if (rulingADispute && (partyChanged(buyerId, existingOrder.buyerId) || partyChanged(publisherId, existingOrder.publisherId) || partyChanged(serviceType, existingOrder.serviceType))) {
      return NextResponse.json(
        {
          success: false,
          code: 'refund_amount_invalid',
          error: 'Buyer, Publisher and Service Type cannot be changed in the save that rules a dispute, because the money goes by them. Save that change first, then rule. Nothing was saved.',
        },
        { status: 400 }
      );
    }

    const updateData: any = { status };
    // In the save that rules a dispute for the buyer the two figures the
    // database pays by were just checked to be the stored ones, so they are
    // not written again: the database then reads exactly what is stored.
    const rulingForBuyer = status === 'refunded' && existingOrder?.status === 'disputed';

    // Core order fields
    if (serviceType !== undefined && !rulingADispute) updateData.serviceType = serviceType;
    if (buyerId !== undefined && !rulingADispute) updateData.buyerId = buyerId;
    if (publisherId !== undefined && !rulingADispute) updateData.publisherId = publisherId;
    if (domainId !== undefined) updateData.domainId = domainId;

    // Price fields
    if (basePrice !== undefined) updateData.basePrice = basePrice;
    if (platformFee !== undefined && !rulingForBuyer) updateData.platformFee = platformFee;
    if (totalPrice !== undefined && !rulingForBuyer) updateData.totalPrice = totalPrice;
    if (publisherEarnings !== undefined) updateData.publisherEarnings = publisherEarnings;
    if (contentWritingFee !== undefined) updateData.contentWritingFee = contentWritingFee;
    if (requestContentWriting !== undefined) updateData.requestContentWriting = requestContentWriting;

    // Payment fields
    if (paymentMethod !== undefined) updateData.paymentMethod = paymentMethod;
    if (paymentStatus !== undefined) updateData.paymentStatus = paymentStatus;
    if (paddleTransactionId !== undefined) updateData.paddleTransactionId = paddleTransactionId;
    if (stripeTransactionId !== undefined) updateData.stripeTransactionId = stripeTransactionId;
    if (stripeSessionId !== undefined) updateData.stripeSessionId = stripeSessionId;

    // Buyer content fields
    if (articleTitle !== undefined) updateData.articleTitle = articleTitle;
    if (articleContent !== undefined) updateData.articleContent = articleContent;
    if (specialRequirements !== undefined) updateData.specialRequirements = specialRequirements;
    if (targetUrl !== undefined) updateData.targetUrl = targetUrl;
    if (anchorText !== undefined) updateData.anchorText = anchorText;
    if (googleDocsLink !== undefined) updateData.googleDocsLink = googleDocsLink;

    // Seller fields
    if (publishedUrl !== undefined) updateData.publishedUrl = publishedUrl;
    if (completionNotes !== undefined) updateData.completionNotes = completionNotes;

    // Status-specific fields
    if ((status === 'revision_requested' || status === 'rejected') && rejectionReason) {
      updateData.rejectionReason = rejectionReason;
    }

    if (status === 'refunded' || status === 'refund_requested') {
      if (refundReason) updateData.refundReason = refundReason;
      // The amount is saved with or without remarks: the database refunds and
      // charges by it, so an amount typed without remarks must not be dropped.
      if (refundedAmount) updateData.refundedAmount = refundedAmount;
      // A dispute ruled for the buyer with the amount left empty refunds the
      // order total. An amount stored earlier (typed with a refund request)
      // must not be credited in its place, so it is cleared in the same write
      // and the database fills in the total it refunded.
      else if (status === 'refunded' && existingOrder && existingOrder.status === 'disputed') updateData.refundedAmount = null;
    }

    // Saving Refunded on an order whose refund would charge the publisher
    // platform fees: the admin decides, and the decision is saved in the same
    // update so the database function reads it (handle_order_dispute_earnings;
    // 'waive' = no fee charged). Without a decision the refund is refused, so
    // a fee is never charged or waived by accident. Nothing to decide (no fee
    // at stake, or the facts cannot be read) = the refund is saved as before.
    let feeAtStake = 0;
    if (status === 'refunded' && existingOrder && existingOrder.status !== 'refunded') {
      try {
        const [{ data: ledgerRows, error: ledgerError }, ruleStart] = await Promise.all([
          supabase
            .from('publisher_balance_transactions')
            .select('type, amount, metadata')
            .eq('relatedOrderId', orderId),
          readRefundFeeRuleStart(supabase),
        ]);
        if (!ledgerError) {
          const typedRefund = Number(refundedAmount);
          feeAtStake = refundFeeAtStake(
            existingOrder,
            readRefundImpact(existingOrder.statusHistory, ledgerRows || [], ruleStart),
            typedRefund > 0 ? typedRefund : null
          );
        }
      } catch (stakeError) {
        console.error('Refund fee check failed:', stakeError);
      }
      if (feeAtStake > 0) {
        if (!isRefundFeeDecision(refundFeeDecision)) {
          return NextResponse.json(
            {
              success: false,
              code: 'fee_decision_required',
              error: 'Choose whether the publisher is charged the platform fee, then save again. Reload the page if you do not see the choice.',
            },
            { status: 400 }
          );
        }
        const details =
          existingOrder.orderDetails && typeof existingOrder.orderDetails === 'object' && !Array.isArray(existingOrder.orderDetails)
            ? existingOrder.orderDetails
            : {};
        updateData.orderDetails = {
          ...details,
          refundFee: { decision: refundFeeDecision, decidedAt: new Date().toISOString() },
        };
      }
    }
    const feeWaived = feeAtStake > 0 && refundFeeDecision === 'waive';

    if (status === 'disputed' && disputeReason) {
      updateData.disputeReason = disputeReason;
    }

    if (status === 'refunded') {
      // The write only lands while the order is still in the status that was
      // just checked, so a change made by somebody else in between (the dispute
      // settled the other way, for example) is never overwritten by a refund.
      const { data: written, error } = await supabase
        .from('marketplace_orders')
        .update(updateData)
        .eq('_id', orderId)
        .eq('status', existingOrder.status)
        .select('_id');
      if (error) throw error;
      if (!written || written.length === 0) {
        return NextResponse.json(
          { success: false, code: 'order_changed', error: 'The order changed while you were saving, so nothing was saved. Reload the page and try again.' },
          { status: 409 }
        );
      }
    } else {
      const { error } = await supabase
        .from('marketplace_orders')
        .update(updateData)
        .eq('_id', orderId);

      if (error) throw error;
    }

    // On a fresh dispute (or a changed dispute reason): stamp the status-history
    // row with the reason and notify BOTH the publisher and the buyer by email
    // (same template, role-specific copy: publisher must fix the issue or the
    // order is refunded to the buyer). The DB trigger
    // (order_dispute_earnings_trigger) holds the credited earnings on its own.
    if (
      status === 'disputed' &&
      disputeReason &&
      existingOrder &&
      (existingOrder.status !== 'disputed' || existingOrder.disputeReason !== disputeReason)
    ) {
      try {
        const { data: histRows } = await supabase
          .from('order_status_history')
          .select('_id')
          .eq('orderId', orderId)
          .eq('newStatus', 'disputed')
          .is('reason', null)
          .order('createdAt', { ascending: false })
          .limit(1);
        if (histRows?.[0]) {
          await supabase
            .from('order_status_history')
            .update({ reason: disputeReason })
            .eq('_id', histRows[0]._id);
        }

        // What the publisher is told depends on the order: earnings are on
        // hold only when the order had been completed (the database trigger
        // holds them when the status is saved), and a refund charges the
        // platform fee only when the publisher had accepted the order at or
        // after the start of that rule. Read after the update; a failed read
        // keeps the copy for a completed order.
        let earningsHeld: boolean | null = null;
        let feeAtRisk: boolean | null = null;
        try {
          const { data: ledgerRows, error: ledgerError } = await supabase
            .from('publisher_balance_transactions')
            .select('type, amount, metadata')
            .eq('relatedOrderId', orderId);
          if (!ledgerError && ledgerRows) {
            let held = 0;
            for (const row of ledgerRows as any[]) {
              const meta = row.metadata || {};
              if (meta.dispute === true && (row.type === 'chargeback' || row.type === 'adjustment')) {
                held -= Number(row.amount) || 0;
              }
            }
            earningsHeld = Math.round(held * 100) / 100 > 0;
            feeAtRisk =
              existingOrder.serviceType !== 'featured_domain' &&
              (Number(existingOrder.platformFee) || 0) > 0 &&
              refundFeeRuleApplies(
                publisherTookOrderOnAt(existingOrder.statusHistory),
                await readRefundFeeRuleStart(supabase)
              );
          }
        } catch (ledgerErr) {
          console.error('Dispute ledger lookup failed:', ledgerErr);
        }

        const recipients: { role: 'publisher' | 'buyer'; userId: string | null }[] = [
          { role: 'publisher', userId: existingOrder.publisherId },
          { role: 'buyer', userId: existingOrder.buyerId },
        ];

        for (const recipient of recipients) {
          if (!recipient.userId) continue;
          try {
            const { data: user } = await supabase
              .from('users')
              .select('email, fullName')
              .eq('_id', recipient.userId)
              .single();

            if (user?.email) {
              await sendTrueEmailer({
                kind: 'marketplace.money',
                to: [{ email: user.email, ...(user.fullName ? { name: user.fullName } : {}) }],
                subject: `Dispute opened on order #${existingOrder.orderNumber}`,
                htmlContent: formatOrderDisputeEmail({
                  role: recipient.role,
                  fullName: user.fullName,
                  orderNumber: existingOrder.orderNumber,
                  orderId,
                  domainName: existingOrder.domains?.domainName || null,
                  disputeReason,
                  ...(recipient.role === 'publisher' ? { earningsHeld, feeAtRisk } : {}),
                }),
                senderName: 'Linkwatcher Marketplace',
                senderEmail: 'marketplace@linkwatcher.io',
              });
            }
          } catch (recipientError) {
            // One recipient failing must not block the other.
            console.error(`Dispute email to ${recipient.role} failed:`, recipientError);
          }
        }
      } catch (notifyError) {
        // Never fail the status update because the notification side failed.
        console.error('Dispute notification failed:', notifyError);
      }
    }

    // Dispute settled (disputed -> completed or refunded): notify BOTH parties
    // with the same template. The DB trigger handles the money on its own
    // (completed releases the held earnings, refunded credits the buyer wallet
    // and charges the publisher the platform fees that go back to the buyer,
    // unless the admin chose not to charge them).
    if (
      (status === 'completed' || status === 'refunded') &&
      existingOrder &&
      existingOrder.status === 'disputed'
    ) {
      try {
        const resolution = status as 'completed' | 'refunded';

        // On a refund the DB trigger may also debit the publisher the platform
        // fees returned to the buyer. Read the exact figures back from the
        // ledger so the publisher email states real amounts. Any failure here
        // falls back to the generic wording (never blocks the notification).
        let earningsWithheld: number | null = null;
        let feesRecovered: number | null = null;
        // True when the fee was charged for a refund after acceptance (the order
        // was never completed), not on top of held earnings.
        let feeAfterAcceptance = false;
        if (resolution === 'refunded') {
          try {
            const { data: ledgerRows, error: ledgerError } = await supabase
              .from('publisher_balance_transactions')
              .select('type, amount, metadata')
              .eq('relatedOrderId', orderId);
            if (!ledgerError && ledgerRows) {
              let held = 0;
              let fees = 0;
              for (const row of ledgerRows as any[]) {
                const amount = Number(row.amount) || 0;
                const meta = row.metadata || {};
                if (meta.disputeFeeRecovery === true) {
                  fees -= amount;
                  if (meta.afterAcceptance === true) feeAfterAcceptance = true;
                } else if (meta.dispute === true && (row.type === 'chargeback' || row.type === 'adjustment')) held -= amount;
              }
              earningsWithheld = Math.round(held * 100) / 100;
              feesRecovered = Math.round(fees * 100) / 100;
            }
          } catch (ledgerErr) {
            console.error('Dispute settlement ledger lookup failed:', ledgerErr);
          }
        }

        const recipients: { role: 'publisher' | 'buyer'; userId: string | null }[] = [
          { role: 'publisher', userId: existingOrder.publisherId },
          { role: 'buyer', userId: existingOrder.buyerId },
        ];

        for (const recipient of recipients) {
          if (!recipient.userId) continue;
          try {
            const { data: user } = await supabase
              .from('users')
              .select('email, fullName')
              .eq('_id', recipient.userId)
              .single();

            if (user?.email) {
              await sendTrueEmailer({
                kind: 'marketplace.money',
                to: [{ email: user.email, ...(user.fullName ? { name: user.fullName } : {}) }],
                subject:
                  resolution === 'completed'
                    ? `Dispute resolved on order #${existingOrder.orderNumber}`
                    : `Dispute resolved: order #${existingOrder.orderNumber} refunded`,
                htmlContent: formatOrderDisputeResolvedEmail({
                  role: recipient.role,
                  resolution,
                  fullName: user.fullName,
                  orderNumber: existingOrder.orderNumber,
                  orderId,
                  domainName: existingOrder.domains?.domainName || null,
                  disputeReason: existingOrder.disputeReason,
                  ...(recipient.role === 'publisher' ? { earningsWithheld, feesRecovered, feeAfterAcceptance, feeWaived } : {}),
                }),
                senderName: 'Linkwatcher Marketplace',
                senderEmail: 'marketplace@linkwatcher.io',
              });
            }
          } catch (recipientError) {
            // One recipient failing must not block the other.
            console.error(`Dispute resolution email to ${recipient.role} failed:`, recipientError);
          }
        }
      } catch (notifyError) {
        // Never fail the status update because the notification side failed.
        console.error('Dispute resolution notification failed:', notifyError);
      }
    }

    return NextResponse.json({ success: true });
  } catch (error) {
    console.error('Error updating order:', error);
    return NextResponse.json(
      { success: false, error: 'Failed to update order' },
      { status: 500 }
    );
  }
}
