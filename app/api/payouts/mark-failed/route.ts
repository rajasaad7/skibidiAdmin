import { NextRequest, NextResponse } from 'next/server';
import { supabase } from '@/lib/supabase';
import { refundPayout } from '@/lib/publisherBalanceHelper';
import { requireSuperAdmin } from '@/lib/auth';
import { transferMayStillPay, logEvent } from '@/lib/payoutGateway';

/**
 * Mark a payout as failed and refund the deducted amount (payout + fee)
 * back to the publisher's balance.
 *
 * Order of operations: claim the payout (status -> 'failed', only one request
 * can win), then refund what the ledger shows was deducted. If the refund
 * fails the status is put back so an admin can retry.
 */
export async function POST(request: NextRequest) {
  const admin = await requireSuperAdmin();
  if (!admin.ok) return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 });

  try {
    const body = await request.json().catch(() => null);
    const payoutId = typeof body?.payoutId === 'string' ? body.payoutId.trim() : '';
    const reason = typeof body?.reason === 'string' ? body.reason.trim() : '';

    if (!payoutId) {
      return NextResponse.json(
        { success: false, error: 'payoutId is required' },
        { status: 400 }
      );
    }
    if (!reason) {
      return NextResponse.json(
        { success: false, error: 'reason is required' },
        { status: 400 }
      );
    }

    const { data: payout, error: fetchError } = await supabase
      .from('publisher_payouts')
      .select('"userId", amount, "payoutFee", status, "payoutTransactionId", "feeTransactionId", "gatewayProvider", "gatewayStatus", "gatewayTransferId"')
      .eq('_id', payoutId)
      .single();

    if (fetchError) throw fetchError;
    if (!payout) {
      return NextResponse.json(
        { success: false, error: 'Payout not found' },
        { status: 404 }
      );
    }

    if (payout.status === 'failed') {
      return NextResponse.json(
        { success: false, error: 'Payout is already marked as failed' },
        { status: 400 }
      );
    }
    if (payout.status === 'completed') {
      return NextResponse.json(
        { success: false, error: 'Cannot fail a completed payout' },
        { status: 400 }
      );
    }

    // Rejecting refunds the publisher's balance. While an Airwallex transfer
    // could still be paid, that would hand the money over twice (transfer +
    // refund), so it is refused outright: cancel the transfer in Airwallex first.
    if (transferMayStillPay(payout)) {
      return NextResponse.json(
        {
          success: false,
          code: 'LIVE_TRANSFER',
          error:
            'An automatic payout for this request may still be paid, so it cannot be rejected and refunded. Cancel it at the provider (Airwallex or PayPal), press "Check status", then reject.',
        },
        { status: 409 }
      );
    }

    // Source of truth for what was actually deducted is the ledger, read by
    // payout id: every payout / fee debit and every refund already written
    // for this payout. Nothing deducted (a request whose debit never
    // happened) or already refunded means there is nothing to give back.
    const { data: txs, error: txError } = await supabase
      .from('publisher_balance_transactions')
      .select('type, amount')
      .eq('relatedPayoutId', payoutId);

    if (txError) throw txError;

    let actualPayoutDeducted = 0;
    let actualFeeDeducted = 0;
    let alreadyRefunded = 0;
    for (const tx of txs || []) {
      const amount = Number(tx.amount || 0);
      if (tx.type === 'payout') actualPayoutDeducted += -amount;
      else if (tx.type === 'fee') actualFeeDeducted += -amount;
      else if (tx.type === 'refund') alreadyRefunded += amount;
    }

    const round2 = (n: number) => Math.round(n * 100) / 100;
    const totalToRefund = Math.max(round2(actualPayoutDeducted + actualFeeDeducted - alreadyRefunded), 0);

    // Claim the payout first: only ONE request can move it from its current
    // status to 'failed', so a double click or a retry can never refund twice.
    const previousStatus = payout.status;
    const { data: claimed, error: claimError } = await supabase
      .from('publisher_payouts')
      .update({
        status: 'failed',
        notes: reason,
        processedAt: new Date().toISOString(),
        gatewayReview: null
      })
      .eq('_id', payoutId)
      .eq('status', previousStatus)
      .select('_id');

    if (claimError) throw claimError;
    if (!claimed || claimed.length === 0) {
      return NextResponse.json(
        { success: false, error: 'This payout was just updated by another request. Refresh and check its status.' },
        { status: 409 }
      );
    }

    if (totalToRefund > 0) {
      try {
        await refundPayout(
          payout.userId,
          totalToRefund,
          actualFeeDeducted,
          payoutId,
          `Payout failed: ${reason}`,
          {
            failureReason: reason,
            refundedTotal: totalToRefund,
            refundedPayoutPortion: actualPayoutDeducted,
            refundedFeePortion: actualFeeDeducted,
            source: 'ledger'
          }
        );
      } catch (refundError) {
        // Nothing was returned to the publisher: put the payout back so the
        // rejection can be retried.
        console.error('Payout refund failed, restoring status:', { payoutId, previousStatus, refundError });
        await supabase
          .from('publisher_payouts')
          .update({ status: previousStatus, processedAt: null })
          .eq('_id', payoutId)
          .eq('status', 'failed');
        throw refundError;
      }
    }

    if (payout.gatewayProvider) {
      await logEvent(payoutId, 'admin', 'manual.rejected', payout.gatewayStatus || null, { admin: admin.email, reason });
    }

    return NextResponse.json({ success: true });
  } catch (error) {
    console.error('Error marking payout as failed:', error);
    return NextResponse.json(
      { success: false, error: 'Failed to mark payout as failed' },
      { status: 500 }
    );
  }
}
