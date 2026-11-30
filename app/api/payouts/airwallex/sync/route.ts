import { NextRequest, NextResponse } from 'next/server';
import { requireSuperAdmin } from '@/lib/auth';
import { supabase } from '@/lib/supabase';
import { payoutsAutomationEnabled, syncOpenPayouts, syncPayout } from '@/lib/payoutGateway';
import { airwallexConfigured } from '@/lib/airwallex';
import { paypalConfigured } from '@/lib/paypalPayouts';
import { paypalAutomationEnabled } from '@/lib/paypalGateway';

/**
 * Re-read Airwallex and update payouts. With a payoutId: that payout only
 * ("Check Airwallex status" button). Without: every open Airwallex payout
 * (called by the payouts page on load, as a fallback for missed webhooks).
 * Only reads from Airwallex; never creates or cancels a transfer.
 */
export async function POST(request: NextRequest) {
  const admin = await requireSuperAdmin();
  if (!admin.ok) return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 });
  // Which payment methods are sent automatically on "Start Processing".
  const automatic = { bank_transfer: payoutsAutomationEnabled(), paypal: paypalAutomationEnabled() };
  if (!airwallexConfigured() && !paypalConfigured()) {
    return NextResponse.json({ success: true, enabled: false, automatic, checked: 0, changed: 0 });
  }

  try {
    const body = await request.json().catch(() => null);
    const payoutId = typeof body?.payoutId === 'string' ? body.payoutId.trim() : '';

    if (payoutId) {
      const { data: payout, error } = await supabase.from('publisher_payouts').select('*').eq('_id', payoutId).maybeSingle();
      if (error) throw error;
      if (!payout) return NextResponse.json({ success: false, error: 'Payout not found' }, { status: 404 });
      const result = await syncPayout(payout, 'sync');
      return NextResponse.json({ success: true, enabled: automatic.bank_transfer || automatic.paypal, automatic, checked: 1, changed: result.changed ? 1 : 0, note: result.note });
    }

    const result = await syncOpenPayouts();
    return NextResponse.json({ success: true, enabled: automatic.bank_transfer || automatic.paypal, automatic, ...result });
  } catch (error) {
    console.error('Error syncing Airwallex payouts:', error);
    return NextResponse.json({ success: false, error: 'Could not check Airwallex' }, { status: 500 });
  }
}
