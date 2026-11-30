import { NextRequest, NextResponse } from 'next/server';
import { requireSuperAdmin } from '@/lib/auth';
import { cancelUnclaimedPaypalPayout } from '@/lib/paypalGateway';

/**
 * Cancel a PayPal payout that the recipient has not claimed (no PayPal account
 * for that email). The money returns to the Linkwatcher PayPal balance and the
 * payout stays in processing, ready to retry or to pay manually.
 */
export async function POST(request: NextRequest) {
  const admin = await requireSuperAdmin();
  if (!admin.ok) return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 });

  try {
    const body = await request.json().catch(() => null);
    const payoutId = typeof body?.payoutId === 'string' ? body.payoutId.trim() : '';
    if (!payoutId) return NextResponse.json({ success: false, error: 'payoutId is required' }, { status: 400 });

    const result = await cancelUnclaimedPaypalPayout(payoutId, admin.email);
    if (!result.ok) return NextResponse.json({ success: false, error: result.message }, { status: result.httpStatus });
    return NextResponse.json({ success: true, mode: 'review', message: result.message });
  } catch (error) {
    console.error('Error cancelling unclaimed PayPal payout:', error);
    return NextResponse.json({ success: false, error: 'Could not cancel. Check the payout status before trying again.' }, { status: 500 });
  }
}
