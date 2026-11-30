import { NextRequest, NextResponse } from 'next/server';
import { requireSuperAdmin } from '@/lib/auth';
import { startAutomaticPayout } from '@/lib/payoutGateway';

/**
 * "Retry automatic payout" on a payout that is in processing with a review box
 * marked retryable (nothing was sent, or the transfer failed / was cancelled).
 * Refused while a transfer could still be paid.
 */
export async function POST(request: NextRequest) {
  const admin = await requireSuperAdmin();
  if (!admin.ok) return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 });

  try {
    const body = await request.json().catch(() => null);
    const payoutId = typeof body?.payoutId === 'string' ? body.payoutId.trim() : '';
    if (!payoutId) return NextResponse.json({ success: false, error: 'payoutId is required' }, { status: 400 });

    const outcome = await startAutomaticPayout(payoutId, admin.email, true);
    if (!outcome.ok) return NextResponse.json({ success: false, error: outcome.error }, { status: outcome.httpStatus });
    return NextResponse.json({ success: true, mode: outcome.mode, message: outcome.message });
  } catch (error) {
    console.error('Error retrying automatic payout:', error);
    return NextResponse.json(
      { success: false, error: 'Something went wrong while retrying. Reload and check the status before retrying again.' },
      { status: 500 }
    );
  }
}
