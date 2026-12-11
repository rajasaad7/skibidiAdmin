import { NextRequest, NextResponse } from 'next/server';
import { supabase } from '@/lib/supabase';
import { requireSuperAdmin } from '@/lib/auth';
import { transferMayStillPay, logEvent } from '@/lib/payoutGateway';

/**
 * Mark payout as paid (manual completion by the admin).
 * NOTE: The balance was already deducted when the payout request was created,
 * so we only need to update the payout status here. No balance changes needed.
 *
 * Guard: while an Airwallex transfer for this payout could still be paid,
 * completing it by hand means the admin paid (or is about to pay) a second
 * time. That needs an explicit `confirmNoLiveTransfer: true`.
 */
export async function POST(request: NextRequest) {
  const admin = await requireSuperAdmin();
  if (!admin.ok) return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 });

  try {
    const body = await request.json().catch(() => null);
    const payoutId = typeof body?.payoutId === 'string' ? body.payoutId.trim() : '';
    const transactionId = typeof body?.transactionId === 'string' ? body.transactionId.trim() : '';
    const notes = typeof body?.notes === 'string' ? body.notes.trim() : '';
    if (!payoutId) return NextResponse.json({ success: false, error: 'payoutId is required' }, { status: 400 });

    const { data: payout, error: fetchError } = await supabase.from('publisher_payouts').select('*').eq('_id', payoutId).maybeSingle();
    if (fetchError) throw fetchError;
    if (!payout) return NextResponse.json({ success: false, error: 'Payout not found' }, { status: 404 });
    if (payout.status !== 'pending' && payout.status !== 'processing') {
      return NextResponse.json({ success: false, error: `This payout is already ${payout.status}.` }, { status: 409 });
    }

    // A crypto payout is sent by hand and cannot be reversed: the transaction
    // hash is the only proof of payment, so it is required to complete one.
    if (String(payout.paymentMethod || '').toLowerCase() === 'crypto' && !transactionId) {
      return NextResponse.json(
        { success: false, error: 'Enter the transaction hash of the USDT transfer to complete a crypto payout.' },
        { status: 400 }
      );
    }

    const live = transferMayStillPay(payout);
    if (live && body?.confirmNoLiveTransfer !== true) {
      return NextResponse.json(
        {
          success: false,
          code: 'LIVE_TRANSFER',
          error: 'An automatic payout for this request may still be paid. Completing it manually could pay the publisher twice.',
        },
        { status: 409 }
      );
    }

    const updateData: any = {
      status: 'completed',
      processedAt: new Date().toISOString(),
      gatewayReview: null,
    };
    if (transactionId) updateData.transactionId = transactionId;
    if (notes) updateData.notes = notes;

    const { data: rows, error } = await supabase
      .from('publisher_payouts')
      .update(updateData)
      .eq('_id', payoutId)
      .eq('status', payout.status)
      .select('_id');
    if (error) throw error;
    if (!rows?.length) {
      return NextResponse.json({ success: false, error: 'This payout changed while you were working on it. Reload and check.' }, { status: 409 });
    }

    if (payout.gatewayProvider) {
      await logEvent(payoutId, 'admin', 'manual.completed', payout.gatewayStatus || null, {
        admin: admin.email,
        overrodeLiveTransfer: live,
        transactionId: transactionId || null,
      });
    }
    return NextResponse.json({ success: true });
  } catch (error) {
    console.error('Error marking payout as paid:', error);
    return NextResponse.json({ success: false, error: 'Failed to mark payout as paid' }, { status: 500 });
  }
}
