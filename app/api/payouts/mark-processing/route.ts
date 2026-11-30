import { NextRequest, NextResponse } from 'next/server';
import { requireSuperAdmin } from '@/lib/auth';
import { startAutomaticPayout } from '@/lib/payoutGateway';

/**
 * "Start processing": move a payout from pending to processing.
 *
 * The balance was already deducted when the publisher requested the payout.
 * For a bank payout (when Airwallex automation is on) this is the ONLY place
 * that creates the Airwallex transfer, so nothing is ever sent during the hold
 * period. Anything that cannot be sent leaves the payout in processing with a
 * review box telling the admin what to do. PayPal / Payoneer payouts just move
 * to processing, as before.
 */
export async function POST(request: NextRequest) {
  const admin = await requireSuperAdmin();
  if (!admin.ok) return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 });

  try {
    const body = await request.json().catch(() => null);
    const payoutId = typeof body?.payoutId === 'string' ? body.payoutId.trim() : '';
    if (!payoutId) {
      return NextResponse.json({ success: false, error: 'payoutId is required' }, { status: 400 });
    }

    const outcome = await startAutomaticPayout(payoutId, admin.email, false);
    if (!outcome.ok) {
      return NextResponse.json({ success: false, error: outcome.error }, { status: outcome.httpStatus });
    }
    return NextResponse.json({ success: true, mode: outcome.mode, message: outcome.message });
  } catch (error) {
    console.error('Error starting payout processing:', error);
    // The payout may already be in processing: the page reloads it and shows its real state.
    return NextResponse.json(
      { success: false, error: 'Something went wrong while starting the payout. Reload and check its status before retrying.' },
      { status: 500 }
    );
  }
}
