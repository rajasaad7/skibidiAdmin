import { NextRequest, NextResponse } from 'next/server';
import { supabase } from '@/lib/supabase';
import { getPayoutBatch, verifyPaypalWebhook } from '@/lib/paypalPayouts';
import { PAYPAL_GATEWAY, logEvent } from '@/lib/payoutGateway';
import { applyPaypalBatch } from '@/lib/paypalGateway';

// PayPal Payouts webhook: payout batch / item status changes.
//
// Public route (no admin session): PayPal's signature, checked through
// PayPal's own verify-webhook-signature API, is the authentication.
// The payload is only used to learn WHICH payout changed. The batch is then
// re-read from the PayPal API and that answer is applied, so a forged,
// replayed or out-of-order event can never complete a payout.
// Any failure answers non-200 so PayPal retries (up to 25 times over 3 days).

export async function POST(request: NextRequest) {
  const rawBody = await request.text();

  if (!process.env.PAYPAL_PAYOUT_WEBHOOK_ID) {
    console.error('[paypal payouts webhook] PAYPAL_PAYOUT_WEBHOOK_ID is not set: rejecting');
    return NextResponse.json({ error: 'not_configured' }, { status: 503 });
  }
  if (!(await verifyPaypalWebhook(request.headers, rawBody))) {
    console.warn('[paypal payouts webhook] signature not verified');
    return NextResponse.json({ error: 'invalid_signature' }, { status: 401 });
  }

  let event: any;
  try {
    event = JSON.parse(rawBody);
  } catch {
    return NextResponse.json({ error: 'invalid_json' }, { status: 400 });
  }
  const name = String(event?.event_type || '');
  const eventId = event?.id ? String(event.id) : null;
  const resource = event?.resource || {};

  if (!name.startsWith('PAYMENT.PAYOUTS')) {
    return NextResponse.json({ received: true, ignored: 'event not handled' });
  }

  try {
    // Item events carry payout_batch_id; batch events carry it under batch_header.
    const batchId = String(resource?.payout_batch_id || resource?.batch_header?.payout_batch_id || '');
    if (!batchId) return NextResponse.json({ received: true, ignored: 'no batch id' });

    // Ours only. A payout sent by hand in PayPal matches nothing and is ignored.
    let { data: payout } = await supabase
      .from('publisher_payouts')
      .select('*')
      .eq('gatewayProvider', PAYPAL_GATEWAY)
      .eq('gatewayTransferId', batchId)
      .maybeSingle();

    const fresh = await getPayoutBatch(batchId);
    if (fresh.kind !== 'ok' || !fresh.data?.batch_header) {
      if (!payout) return NextResponse.json({ received: true, ignored: 'not a Linkwatcher payout' });
      console.error('[paypal payouts webhook] could not re-read batch', batchId, fresh.kind);
      return NextResponse.json({ error: 'batch_unreadable' }, { status: 502 });
    }

    // A create call that was cut off before the batch id was saved: match by our request id.
    const senderBatchId = fresh.data.batch_header.sender_batch_header?.sender_batch_id;
    if (!payout && senderBatchId) {
      const byRequest = await supabase
        .from('publisher_payouts')
        .select('*')
        .eq('gatewayProvider', PAYPAL_GATEWAY)
        .eq('gatewayRequestId', senderBatchId)
        .is('gatewayTransferId', null)
        .maybeSingle();
      payout = byRequest.data;
    }
    if (!payout) return NextResponse.json({ received: true, ignored: 'not a Linkwatcher payout' });

    // The batch must belong to this payout's current attempt.
    if (senderBatchId !== payout.gatewayRequestId) {
      return NextResponse.json({ received: true, ignored: 'payout of an earlier attempt' });
    }

    const applied = await applyPaypalBatch(payout, fresh.data, 'webhook');
    await logEvent(payout._id, 'webhook', name, applied.gatewayStatus, { batchId, payoutStatus: applied.payoutStatus }, eventId, PAYPAL_GATEWAY);
    return NextResponse.json({ received: true, payoutStatus: applied.payoutStatus });
  } catch (error) {
    console.error('[paypal payouts webhook] handler failed:', name, error);
    return NextResponse.json({ error: 'handler_failed' }, { status: 500 });
  }
}
