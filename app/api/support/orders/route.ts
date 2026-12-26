import { NextRequest, NextResponse } from 'next/server';
import { supabase } from '@/lib/supabase';
import { requireSupportAgent } from '@/lib/supportAgentAuth';

// Support agent API: order status, READ ONLY.
//
// For the WhatsApp support agent that chases publishers about late orders.
// Authenticated by an API key (lib/supportAgentAuth.ts), not an admin session.
// This file exports GET only and runs nothing but selects: never add a write
// here, and never add buyer details, money or internal ids to the answer.
//
//   GET /api/support/orders                      overdue orders (default)
//   GET /api/support/orders?status=open          every order still in progress
//   GET /api/support/orders?status=accepted      one status
//   GET /api/support/orders?orderNumber=MP-...   one order, whatever its status
//   optional: limit (1..100, default 50), page (default 1)

export const dynamic = 'force-dynamic';

// Overdue = past deadlineAt while the delivery clock is running. Finished
// orders and orders that wait on the buyer (clock paused by the DB trigger
// order_delivery_clock_pause_trigger) are not overdue.
// Keep in sync with app/api/orders/route.ts and app/api/orders/stats/route.ts.
const NOT_OVERDUE_STATUSES = [
  'pending_payment', 'completed', 'refunded', 'cancelled', 'rejected', 'disputed',
  'refund_requested', 'clarification_requested', 'article_submitted', 'submitted',
];
// Orders nobody works on any more.
const CLOSED_STATUSES = ['pending_payment', 'completed', 'refunded', 'cancelled', 'rejected'];
const WAITING_ON_BUYER = ['clarification_requested', 'article_submitted', 'submitted'];

const STATUS_FILTERS = new Set([
  'overdue', 'open', 'paid', 'accepted', 'in_progress', 'clarification_requested',
  'article_submitted', 'article_revision_requested', 'submitted', 'revision_requested',
  'disputed', 'refund_requested', 'completed', 'refunded', 'cancelled', 'rejected',
]);

const ORDER_COLUMNS = `
  orderNumber, status, serviceType, createdAt, paidAt, acceptedAt, submittedAt,
  completedAt, deadlineAt, publishedUrl, manualVerified, publisherId,
  domains!domainId(domainName, url, country, language, domainRating, domainAuthority, organicTraffic, spamScore)
`;

const inList = (values: string[]) => `(${values.join(',')})`;

// DB timestamps are UTC, some stored without a zone.
function toUtc(value: string | null): Date | null {
  if (!value) return null;
  const d = new Date(/[zZ]|[+-]\d\d:?\d\d$/.test(value) ? value : `${value}Z`);
  return Number.isNaN(d.getTime()) ? null : d;
}
const iso = (value: string | null) => toUtc(value)?.toISOString() ?? null;

function waitingOn(status: string): 'publisher' | 'buyer' | 'support' | 'nobody' {
  if (CLOSED_STATUSES.includes(status)) return 'nobody';
  if (WAITING_ON_BUYER.includes(status)) return 'buyer';
  if (status === 'disputed' || status === 'refund_requested') return 'support';
  return 'publisher';
}

// Featured-listing orders are a publisher's own purchase: nothing to deliver.
const base = (columns: string, options?: { count: 'exact'; head?: boolean }) =>
  supabase.from('marketplace_orders').select(columns, options).neq('serviceType', 'featured_domain');

export async function GET(request: NextRequest) {
  const denied = requireSupportAgent(request);
  if (denied) return denied;

  const params = request.nextUrl.searchParams;
  const orderNumber = (params.get('orderNumber') || '').trim().toUpperCase();
  const status = (params.get('status') || 'overdue').trim().toLowerCase();
  const limit = Math.min(100, Math.max(1, parseInt(params.get('limit') || '50', 10) || 50));
  const page = Math.max(1, parseInt(params.get('page') || '1', 10) || 1);

  if (orderNumber && !/^MP-[A-Z0-9-]{1,40}$/.test(orderNumber)) {
    return NextResponse.json({ success: false, error: 'invalid_order_number' }, { status: 400 });
  }
  if (!orderNumber && !STATUS_FILTERS.has(status)) {
    return NextResponse.json(
      { success: false, error: 'invalid_status', allowed: Array.from(STATUS_FILTERS) },
      { status: 400 }
    );
  }

  try {
    const now = new Date();
    const nowIso = now.toISOString();

    let query: any = base(ORDER_COLUMNS, { count: 'exact' });
    if (orderNumber) {
      query = query.eq('orderNumber', orderNumber);
    } else if (status === 'overdue') {
      query = query.lt('deadlineAt', nowIso).not('status', 'in', inList(NOT_OVERDUE_STATUSES));
    } else if (status === 'open') {
      query = query.not('status', 'in', inList(CLOSED_STATUSES));
    } else {
      query = query.eq('status', status);
    }
    // Most overdue first.
    query = query
      .order('deadlineAt', { ascending: true, nullsFirst: false })
      .range((page - 1) * limit, page * limit - 1);

    const [listRes, overdueRes, waitingAcceptanceRes, openRes] = await Promise.all([
      query,
      base('orderNumber', { count: 'exact', head: true })
        .lt('deadlineAt', nowIso)
        .not('status', 'in', inList(NOT_OVERDUE_STATUSES)),
      base('orderNumber', { count: 'exact', head: true }).eq('status', 'paid'),
      base('orderNumber', { count: 'exact', head: true }).not('status', 'in', inList(CLOSED_STATUSES)),
    ]);
    const failed = [listRes, overdueRes, waitingAcceptanceRes, openRes].find((r) => r.error);
    if (failed) throw failed.error;

    const rows: any[] = listRes.data || [];

    // Publisher contact details, one read for the whole page.
    const publisherIds = Array.from(new Set(rows.map((r) => r.publisherId).filter(Boolean)));
    const publishers = new Map<string, any>();
    if (publisherIds.length > 0) {
      const { data: users, error: usersError } = await supabase
        .from('users')
        .select('_id, fullName, email, contactDetails, isSuspended')
        .in('_id', publisherIds);
      if (usersError) throw usersError;
      for (const u of users || []) publishers.set(u._id, u);
    }

    const orders = rows.map((row) => {
      const deadline = toUtc(row.deadlineAt);
      const overdue = !!deadline && deadline < now && !NOT_OVERDUE_STATUSES.includes(row.status);
      const hoursOverdue = overdue ? Math.floor((now.getTime() - deadline!.getTime()) / 3600000) : 0;
      const user = publishers.get(row.publisherId);
      const contact = user?.contactDetails && typeof user.contactDetails === 'object' ? user.contactDetails : null;
      const domain = Array.isArray(row.domains) ? row.domains[0] : row.domains;

      return {
        orderNumber: row.orderNumber,
        status: row.status,
        waitingOn: waitingOn(row.status),
        serviceType: row.serviceType,
        isOverdue: overdue,
        hoursOverdue,
        daysOverdue: Math.floor(hoursOverdue / 24),
        deadlineAt: iso(row.deadlineAt),
        createdAt: iso(row.createdAt),
        paidAt: iso(row.paidAt),
        acceptedAt: iso(row.acceptedAt),
        submittedAt: iso(row.submittedAt),
        completedAt: iso(row.completedAt),
        publishedUrl: row.publishedUrl || null,
        manualVerified: !!row.manualVerified,
        publisher: user
          ? {
              name: user.fullName || null,
              email: user.email || null,
              // The messenger the publisher gave us: type is whatsapp or telegram.
              contactType: contact?.type || null,
              contactValue: contact?.value || null,
              suspended: !!user.isSuspended,
            }
          : null,
        domain: domain
          ? {
              name: domain.domainName,
              url: domain.url || null,
              country: domain.country || null,
              language: domain.language || null,
              domainRating: domain.domainRating ?? null,
              domainAuthority: domain.domainAuthority ?? null,
              organicTraffic: domain.organicTraffic ?? null,
              spamScore: domain.spamScore ?? null,
            }
          : null,
      };
    });

    if (orderNumber) {
      if (orders.length === 0) {
        return NextResponse.json({ success: false, error: 'order_not_found' }, { status: 404 });
      }
      return NextResponse.json({ success: true, generatedAt: nowIso, order: orders[0] });
    }

    const total = listRes.count || 0;
    return NextResponse.json({
      success: true,
      generatedAt: nowIso,
      summary: {
        overdue: overdueRes.count || 0,
        waitingForPublisherToAccept: waitingAcceptanceRes.count || 0,
        open: openRes.count || 0,
      },
      filter: status,
      pagination: { page, limit, total, totalPages: Math.ceil(total / limit) },
      orders,
    });
  } catch (error) {
    console.error('[support api] orders failed:', error);
    return NextResponse.json({ success: false, error: 'failed_to_load_orders' }, { status: 500 });
  }
}
