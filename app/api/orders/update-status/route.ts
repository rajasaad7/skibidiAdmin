import { NextRequest, NextResponse } from 'next/server';
import { supabase } from '@/lib/supabase';
import { sendTrueEmailer, formatOrderDisputeEmail, formatOrderDisputeResolvedEmail } from '@/lib/email';
import {
  publisherTookOrderOnAt,
  readRefundFeeRuleStart,
  refundFeeRuleApplies,
  readRefundImpact,
  refundFeeAtStake,
  isRefundFeeDecision,
} from '@/lib/orderRefundImpact';

export async function POST(request: NextRequest) {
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
    if (status === 'disputed' || status === 'completed' || status === 'refunded') {
      const { data } = await supabase
        .from('marketplace_orders')
        .select('_id, status, disputeReason, orderNumber, publisherId, buyerId, serviceType, platformFee, totalPrice, statusHistory, orderDetails, domains(domainName)')
        .eq('_id', orderId)
        .single();
      existingOrder = data;
    }

    const updateData: any = { status };

    // Core order fields
    if (serviceType !== undefined) updateData.serviceType = serviceType;
    if (buyerId !== undefined) updateData.buyerId = buyerId;
    if (publisherId !== undefined) updateData.publisherId = publisherId;
    if (domainId !== undefined) updateData.domainId = domainId;

    // Price fields
    if (basePrice !== undefined) updateData.basePrice = basePrice;
    if (platformFee !== undefined) updateData.platformFee = platformFee;
    if (totalPrice !== undefined) updateData.totalPrice = totalPrice;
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

    const { error } = await supabase
      .from('marketplace_orders')
      .update(updateData)
      .eq('_id', orderId);

    if (error) throw error;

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
