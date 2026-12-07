import { NextRequest, NextResponse } from 'next/server';
import { supabase } from '@/lib/supabase';
import { requireSuperAdmin } from '@/lib/auth';

// Verified Publisher deposits (the green tick for a refundable security deposit).
// Super admins only: two of the actions move money.
//
// GET                 list of deposits + counters
// GET ?userId=<id>    one publisher's live status and event history
// POST { action: 'release', userId, reason }        return the deposit now (skips the waiting period)
// POST { action: 'apply', userId, amount, reason }  settle a negative earnings balance from the deposit

const STATUSES = ['active', 'underfunded', 'release_requested', 'released'] as const;

// The database raises vp:<code>; turn the known ones into sentences.
const ERROR_TEXT: Record<string, string> = {
  nothing_held: 'This publisher has no deposit on hold.',
  nothing_owed: 'The earnings balance is not negative, so there is nothing to settle.',
  invalid_amount: 'Enter a valid amount.',
  reason_required: 'A reason is required.',
};

function readError(message: string | undefined) {
  const match = /vp:([a-z_]+)/.exec(message || '');
  if (match) return { status: 400, text: ERROR_TEXT[match[1]] || `Refused: ${match[1].replace(/_/g, ' ')}.` };
  return { status: 500, text: 'The action failed. Nothing was changed.' };
}

export async function GET(request: NextRequest) {
  const auth = await requireSuperAdmin();
  if (!auth.ok) return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 });

  try {
    const { searchParams } = new URL(request.url);
    const userId = (searchParams.get('userId') || '').trim();

    if (userId) {
      const [statusRes, eventsRes] = await Promise.all([
        supabase.rpc('verified_publisher_status', { p_user_id: userId }),
        supabase
          .from('publisher_verified_deposit_events')
          .select('id, type, amount, actor, detail, createdAt')
          .eq('userId', userId)
          .order('id', { ascending: false })
          .limit(50),
      ]);
      if (statusRes.error) throw statusRes.error;
      if (eventsRes.error) throw eventsRes.error;
      return NextResponse.json({ success: true, status: statusRes.data, events: eventsRes.data || [] });
    }

    const filter = searchParams.get('status') || 'held';
    const page = Math.max(1, Number(searchParams.get('page')) || 1);
    const limit = 25;

    let query = supabase
      .from('publisher_verified_deposits')
      .select('_id, userId, status, amount, fromEarnings, fromWallet, activatedAt, releaseRequestedAt, releaseAfter, releasedAt, updatedAt', { count: 'exact' })
      .order('updatedAt', { ascending: false })
      .range((page - 1) * limit, page * limit - 1);
    if (filter === 'held') query = query.neq('status', 'released');
    else if ((STATUSES as readonly string[]).includes(filter)) query = query.eq('status', filter);

    const countOf = (status: string) =>
      supabase.from('publisher_verified_deposits').select('_id', { count: 'exact', head: true }).eq('status', status);

    const [listRes, active, underfunded, requested, released, heldRes] = await Promise.all([
      query,
      countOf('active'),
      countOf('underfunded'),
      countOf('release_requested'),
      countOf('released'),
      // Deposit holders are few (one row per publisher who paid), far below the row cap.
      supabase.from('publisher_verified_deposits').select('amount').neq('status', 'released').limit(1000),
    ]);
    if (listRes.error) throw listRes.error;

    const rows = listRes.data || [];
    const ids = rows.map((r) => r.userId);
    const [usersRes, balancesRes] = ids.length
      ? await Promise.all([
          supabase.from('users').select('_id, fullName, email, isSuspended').in('_id', ids),
          supabase.from('publisher_balances').select('userId, currentBalance').in('userId', ids),
        ])
      : [{ data: [] }, { data: [] }];
    const users = new Map((usersRes.data || []).map((u: any) => [u._id, u]));
    const balances = new Map((balancesRes.data || []).map((b: any) => [b.userId, Number(b.currentBalance)]));

    return NextResponse.json({
      success: true,
      deposits: rows.map((r) => ({
        ...r,
        user: users.get(r.userId) || null,
        earningsBalance: balances.get(r.userId) ?? 0,
      })),
      total: listRes.count || 0,
      page,
      limit,
      stats: {
        active: active.count || 0,
        underfunded: underfunded.count || 0,
        releaseRequested: requested.count || 0,
        released: released.count || 0,
        heldTotal: (heldRes.data || []).reduce((sum, r: any) => sum + Number(r.amount || 0), 0),
      },
    });
  } catch (e: any) {
    console.error('[verified-publishers] GET failed:', e?.message);
    return NextResponse.json({ success: false, error: 'Failed to load deposits' }, { status: 500 });
  }
}

export async function POST(request: NextRequest) {
  const auth = await requireSuperAdmin();
  if (!auth.ok) return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 });

  try {
    const body = await request.json();
    const userId = typeof body.userId === 'string' ? body.userId.trim() : '';
    const reason = typeof body.reason === 'string' ? body.reason.trim().slice(0, 500) : '';
    if (!userId) return NextResponse.json({ success: false, error: 'userId is required' }, { status: 400 });
    if (reason.length < 5) {
      return NextResponse.json({ success: false, error: 'Write a short reason (at least 5 characters).' }, { status: 400 });
    }

    if (body.action === 'release') {
      const { data, error } = await supabase.rpc('verified_publisher_release', {
        p_user_id: userId,
        p_actor: `admin:${auth.email}`,
        p_force: true,
      });
      if (error) {
        const mapped = readError(error.message);
        if (mapped.status === 500) console.error('[verified-publishers] release failed:', error.message);
        return NextResponse.json({ success: false, error: mapped.text }, { status: mapped.status });
      }
      if (!data?.released) {
        return NextResponse.json({ success: false, error: ERROR_TEXT[data?.reason] || 'Nothing was returned.' }, { status: 400 });
      }
      // The reason is kept next to the release in the event history.
      await supabase.from('publisher_verified_deposit_events').insert({
        userId,
        type: 'admin_note',
        amount: 0,
        actor: `admin:${auth.email}`,
        detail: { action: 'release', reason },
      });
      return NextResponse.json({ success: true, status: data });
    }

    if (body.action === 'apply') {
      const amount = Number(body.amount);
      const rounded = Math.round(amount * 100) / 100;
      if (!Number.isFinite(amount) || amount <= 0 || Math.abs(rounded - amount) > 1e-9) {
        return NextResponse.json({ success: false, error: 'Enter an amount above zero with at most 2 decimals.' }, { status: 400 });
      }
      const { data, error } = await supabase.rpc('admin_apply_verified_deposit', {
        p_user_id: userId,
        p_amount: rounded,
        p_reason: reason,
        p_admin: auth.email,
      });
      if (error) {
        const mapped = readError(error.message);
        if (mapped.status === 500) console.error('[verified-publishers] apply failed:', error.message);
        return NextResponse.json({ success: false, error: mapped.text }, { status: mapped.status });
      }
      return NextResponse.json({ success: true, status: data });
    }

    return NextResponse.json({ success: false, error: 'Unknown action' }, { status: 400 });
  } catch (e: any) {
    console.error('[verified-publishers] POST failed:', e?.message);
    return NextResponse.json({ success: false, error: 'The action failed' }, { status: 500 });
  }
}
