import { NextRequest, NextResponse } from 'next/server';
import { supabase } from '@/lib/supabase';
import { getRfi, getTransfer, verifyWebhookSignature } from '@/lib/airwallex';
import { GATEWAY, applyRfi, applyTransfer, flagUnreadableRfi, logEvent } from '@/lib/payoutGateway';

// Airwallex webhook: transfer status changes and compliance requests (RFI).
//
// Public route (no admin session): the HMAC signature is the authentication.
// The payload is only used to learn WHICH transfer changed. The transfer is
// then re-read from the Airwallex API and that answer is applied, so a forged,
// replayed or out-of-order event can never complete a payout.
// Any failure answers non-200 so Airwallex retries (about three days of back-off).

const MAX_SKEW_MS = 10 * 60 * 1000;

export async function POST(request: NextRequest) {
  const rawBody = await request.text();
  const timestamp = request.headers.get('x-timestamp');
  const signature = request.headers.get('x-signature');

  if (!process.env.AIRWALLEX_WEBHOOK_SECRET) {
    console.error('[airwallex webhook] AIRWALLEX_WEBHOOK_SECRET is not set: rejecting');
    return NextResponse.json({ error: 'not_configured' }, { status: 503 });
  }
  if (!verifyWebhookSignature(rawBody, timestamp, signature)) {
    console.warn('[airwallex webhook] bad signature');
    return NextResponse.json({ error: 'invalid_signature' }, { status: 401 });
  }
  const sentAt = Number(timestamp);
  if (!Number.isFinite(sentAt) || Math.abs(Date.now() - sentAt) > MAX_SKEW_MS) {
    return NextResponse.json({ error: 'stale_timestamp' }, { status: 401 });
  }

  let event: any;
  try {
    event = JSON.parse(rawBody);
  } catch {
    return NextResponse.json({ error: 'invalid_json' }, { status: 400 });
  }
  const name = String(event?.name || '');
  const eventId = event?.id ? String(event.id) : null;
  const object = event?.data?.object ?? event?.data ?? {};

  try {
    // ---- Transfer events ----
    if (name.startsWith('payout.transfer.')) {
      const transferId = object?.id ? String(object.id) : '';
      const requestId = object?.request_id ? String(object.request_id) : '';
      if (!transferId) return NextResponse.json({ received: true, ignored: 'no transfer id' });

      // Ours only: matched by transfer id, or by the request id of the current attempt
      // (covers a create call that was cut off before the id was saved). Transfers made
      // by hand in the Airwallex app match nothing and are ignored.
      let { data: payout } = await supabase.from('publisher_payouts').select('*').eq('gatewayTransferId', transferId).maybeSingle();
      if (!payout && requestId) {
        const byRequest = await supabase
          .from('publisher_payouts')
          .select('*')
          .eq('gatewayProvider', GATEWAY)
          .eq('gatewayRequestId', requestId)
          .is('gatewayTransferId', null)
          .maybeSingle();
        payout = byRequest.data;
      }
      if (!payout) return NextResponse.json({ received: true, ignored: 'not a Linkwatcher payout' });

      const fresh = await getTransfer(transferId);
      if (fresh.kind !== 'ok' || !fresh.data?.id) {
        console.error('[airwallex webhook] could not re-read transfer', transferId, fresh.kind);
        return NextResponse.json({ error: 'transfer_unreadable' }, { status: 502 });
      }
      // The transfer must belong to this payout's current attempt.
      if (payout.gatewayTransferId !== fresh.data.id && fresh.data.request_id !== payout.gatewayRequestId) {
        return NextResponse.json({ received: true, ignored: 'transfer of an earlier attempt' });
      }
      const applied = await applyTransfer(payout, fresh.data, 'webhook');
      await logEvent(payout._id, 'webhook', name, fresh.data.status, { transferId, payoutStatus: applied.payoutStatus }, eventId);
      return NextResponse.json({ received: true, payoutStatus: applied.payoutStatus });
    }

    // ---- Compliance requests ----
    if (name.startsWith('rfi.')) {
      const rfiId = object?.id ? String(object.id) : '';
      if (!rfiId) return NextResponse.json({ received: true, ignored: 'no rfi id' });
      const rfi = await getRfi(rfiId);
      if (rfi.kind === 'ok' && rfi.data) {
        const updated = await applyRfi(rfi.data, 'webhook');
        return NextResponse.json({ received: true, updated });
      }
      if (rfi.kind === 'rejected' && (rfi.status === 401 || rfi.status === 403)) {
        // The API key cannot read RFIs: warn on every payout with a live transfer.
        const flagged = await flagUnreadableRfi(rfiId, name);
        await logEvent(null, 'webhook', name, null, { rfiId, readable: false, flagged }, eventId);
        return NextResponse.json({ received: true, flagged });
      }
      return NextResponse.json({ error: 'rfi_unreadable' }, { status: 502 });
    }

    return NextResponse.json({ received: true, ignored: 'event not handled' });
  } catch (error) {
    console.error('[airwallex webhook] handler failed:', name, error);
    return NextResponse.json({ error: 'handler_failed' }, { status: 500 });
  }
}
