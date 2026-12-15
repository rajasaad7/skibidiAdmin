import { NextRequest, NextResponse } from 'next/server';
import { supabase } from '@/lib/supabase';
import { checkAuth, getUserRole, getAdminEmail } from '@/lib/auth';
import { sendTrueEmailer, formatApiAccessEnabledEmail } from '@/lib/email';

// Partner API access per user (super_admin only; the middleware exempts /api/*).
//
// GET  ?userId=&page=&limit=&keyId=&type=
//      -> { enabled, grantedAt, grantedBy, keys[], stats, orders[], events[], eventsPagination }
//      keyId may be "__account__" for events without a key (admin enable/disable).
// POST { userId, enabled } -> enable (stamps grantedAt/By, emails the user) or
//      disable (also revokes every active key so stolen keys die with it).
// Keys carry a role: 'buyer' (catalog + orders) or 'publisher' (received
// orders + listings, see the app's /api/v1/publisher). Both kinds are listed
// here and both are revoked by a disable. Publisher access itself comes from
// Marketplace Pro / Enterprise or this switch.
async function requireSuperAdmin() {
  const ok = await checkAuth();
  if (!ok) return false;
  const role = await getUserRole();
  return role === 'super_admin';
}

const EVENT_TYPES = [
  'key.created', 'key.revoked',
  'auth.ip_rejected', 'auth.scope_rejected', 'auth.expired', 'auth.role_rejected',
  'order.placed', 'order.cap_hit',
  'publisher.order_accepted', 'publisher.order_declined', 'publisher.clarification_asked',
  'publisher.delivery_submitted', 'publisher.listings_added',
  'admin.enabled', 'admin.disabled', 'admin.blocked', 'admin.unblocked',
];

export async function GET(request: NextRequest) {
  if (!(await requireSuperAdmin())) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }
  const sp = request.nextUrl.searchParams;
  const userId = sp.get('userId')?.trim();
  if (!userId) {
    return NextResponse.json({ error: 'userId is required' }, { status: 400 });
  }
  const page = Math.max(1, parseInt(sp.get('page') || '1', 10) || 1);
  const limit = Math.min(100, Math.max(1, parseInt(sp.get('limit') || '25', 10) || 25));
  const keyId = sp.get('keyId')?.trim() || '';
  const type = sp.get('type')?.trim() || '';
  if (keyId && keyId !== '__account__' && !/^[A-Za-z0-9_-]{1,80}$/.test(keyId)) {
    return NextResponse.json({ error: 'Invalid keyId' }, { status: 400 });
  }
  if (type && !EVENT_TYPES.includes(type)) {
    return NextResponse.json({ error: 'Invalid type' }, { status: 400 });
  }

  try {
    let eventsQuery = supabase
      .from('marketplace_api_key_events')
      .select('_id, keyId, type, ip, detail, createdAt', { count: 'exact' })
      .eq('userId', userId);
    if (keyId === '__account__') eventsQuery = eventsQuery.is('keyId', null);
    else if (keyId) eventsQuery = eventsQuery.eq('keyId', keyId);
    if (type) eventsQuery = eventsQuery.eq('type', type);
    const offset = (page - 1) * limit;

    const since24h = new Date(Date.now() - 24 * 3600 * 1000).toISOString();
    const [
      { data: user, error: userErr },
      { data: keys },
      { data: events, count: eventsTotal },
      { data: orders },
      { data: paidApiOrders },
      { count: apiOrdersCount },
      { data: resolvedPro },
    ] = await Promise.all([
      supabase.from('users').select('_id, apiAccessEnabled, apiAccessGrantedAt, apiAccessGrantedBy, apiAccessBlocked, apiAccessBlockedAt, apiAccessBlockedBy, apiAccessBlockedReason').eq('_id', userId).maybeSingle(),
      supabase.from('marketplace_api_keys')
        .select('_id, name, keyPrefix, role, source, scopes, ipAllowlist, dailySpendCapUsd, maxOrderUsd, expiresAt, createdAt, lastUsedAt, lastUsedIp, revokedAt, revokedBy')
        .eq('userId', userId).order('createdAt', { ascending: false }).limit(50),
      eventsQuery.order('createdAt', { ascending: false }).range(offset, offset + limit - 1),
      supabase.from('marketplace_orders')
        .select('_id, orderNumber, status, totalPrice, createdAt, paidAt, completedAt, metadata, domains(domainName)')
        .eq('buyerId', userId).eq('orderSource', 'api').order('createdAt', { ascending: false }).limit(50),
      supabase.from('marketplace_orders')
        .select('totalPrice, paidAt, metadata')
        .eq('buyerId', userId).eq('orderSource', 'api').not('paidAt', 'is', null),
      supabase.from('marketplace_orders')
        .select('_id', { count: 'exact', head: true })
        .eq('buyerId', userId).eq('orderSource', 'api'),
      // The switch on this page is the admin flag. A user can also have API
      // access through Marketplace Enterprise (subscription, grant, or included
      // with an Agency / Enterprise monitoring plan).
      supabase.rpc('resolve_marketplace_pro', { p_user_id: userId }),
    ]);
    if (userErr) throw userErr;
    if (!user) return NextResponse.json({ error: 'User not found' }, { status: 404 });

    const paid = (paidApiOrders || []) as Array<{ totalPrice: string | number; paidAt: string; metadata: any }>;
    const spend24hByKey: Record<string, number> = {};
    let spend24h = 0;
    let spendTotal = 0;
    for (const o of paid) {
      const amount = Number(o.totalPrice) || 0;
      spendTotal += amount;
      // paidAt is stored as UTC without a zone marker; treat it as UTC.
      const paidIso = /[zZ]|[+-]\d{2}:?\d{2}$/.test(o.paidAt) ? o.paidAt : `${o.paidAt.replace(' ', 'T')}Z`;
      if (paidIso >= since24h) {
        spend24h += amount;
        const k = o.metadata?.apiKeyId;
        if (k) spend24hByKey[k] = (spend24hByKey[k] || 0) + amount;
      }
    }
    const keyRows = (keys || []).map((k: any) => ({ ...k, spend24h: spend24hByKey[k._id] || 0 }));
    const activeKeys = keyRows.filter((k: any) => !k.revokedAt && (!k.expiresAt || new Date(k.expiresAt) > new Date())).length;
    const lastUsedAt = keyRows.reduce((m: string | null, k: any) => (k.lastUsedAt && (!m || k.lastUsedAt > m) ? k.lastUsedAt : m), null);

    const pro = (resolvedPro || null) as { tier?: string | null; planIncludesEnterprise?: boolean; bundlePlan?: string | null } | null;
    const enterpriseAccess = pro?.tier === 'enterprise'
      ? (pro.planIncludesEnterprise ? `${pro.bundlePlan || 'Agency or Enterprise'} monitoring plan` : 'Marketplace Enterprise')
      : null;

    const total = eventsTotal || 0;
    return NextResponse.json({
      success: true,
      enabled: !!user.apiAccessEnabled,
      blocked: !!user.apiAccessBlocked,
      blockedAt: user.apiAccessBlockedAt || null,
      blockedBy: user.apiAccessBlockedBy || null,
      blockedReason: user.apiAccessBlockedReason || null,
      enterpriseAccess,
      grantedAt: user.apiAccessGrantedAt || null,
      grantedBy: user.apiAccessGrantedBy || null,
      keys: keyRows,
      stats: {
        activeKeys,
        revokedKeys: keyRows.filter((k: any) => k.revokedAt).length,
        apiOrders: apiOrdersCount || 0,
        spend24h: Math.round(spend24h * 100) / 100,
        spendTotal: Math.round(spendTotal * 100) / 100,
        lastUsedAt,
      },
      orders: orders || [],
      events: events || [],
      eventsPagination: { page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit)) },
      eventTypes: EVENT_TYPES,
    });
  } catch (error: any) {
    console.error('api-access GET failed:', error);
    return NextResponse.json({ error: error?.message || 'Failed to load API access' }, { status: 500 });
  }
}

export async function POST(request: NextRequest) {
  if (!(await requireSuperAdmin())) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }
  try {
    const body = await request.json();
    const userId = typeof body.userId === 'string' ? body.userId.trim() : '';
    const enabled = body.enabled === true;
    if (!userId) {
      return NextResponse.json({ error: 'userId is required' }, { status: 400 });
    }
    const adminEmail = await getAdminEmail();

    const { data: user, error: userErr } = await supabase
      .from('users').select('_id, email, fullName, isSuspended, apiAccessEnabled, apiAccessBlocked').eq('_id', userId).maybeSingle();
    if (userErr) throw userErr;
    if (!user) return NextResponse.json({ error: 'User not found' }, { status: 404 });

    const action = typeof body.action === 'string' ? body.action : '';

    // Revoke ONE key or one AI assistant connection, leaving the rest alone.
    if (action === 'revokeKey') {
      const keyId = typeof body.keyId === 'string' ? body.keyId.trim() : '';
      if (!/^[A-Za-z0-9_-]{1,80}$/.test(keyId)) {
        return NextResponse.json({ error: 'keyId is required' }, { status: 400 });
      }
      const { data: key, error: keyErr } = await supabase
        .from('marketplace_api_keys').select('_id, name, source, grantId, revokedAt').eq('_id', keyId).eq('userId', userId).maybeSingle();
      if (keyErr) throw keyErr;
      if (!key) return NextResponse.json({ error: 'Key not found for this user' }, { status: 404 });
      if (key.revokedAt) return NextResponse.json({ success: true, alreadyRevoked: true });

      if (key.source === 'connector' && key.grantId) {
        // A connection is a grant plus its tokens plus this hidden key: end all three.
        const { data: res, error: revErr } = await supabase.rpc('connect_revoke_grant', {
          p_grant_id: key.grantId, p_user_id: userId, p_by: adminEmail, p_ip: null,
        });
        if (revErr) throw revErr;
        if (res && res.ok === false) return NextResponse.json({ error: 'Connection not found' }, { status: 404 });
      } else {
        const { data: done, error: revErr } = await supabase
          .from('marketplace_api_keys')
          .update({ revokedAt: new Date().toISOString(), revokedBy: adminEmail })
          .eq('_id', keyId).eq('userId', userId).is('revokedAt', null)
          .select('_id');
        if (revErr) throw revErr;
        if ((done || []).length > 0) {
          await supabase.rpc('api_log_event', {
            p_key_id: keyId, p_user_id: userId, p_type: 'key.revoked', p_ip: null,
            p_detail: { name: key.name, by: adminEmail, admin: true },
          });
        }
      }
      return NextResponse.json({ success: true, revokedKeyId: keyId });
    }

    // Block: overrides every source of access (plan, subscription, admin switch).
    if (action === 'block') {
      const reason = typeof body.reason === 'string' ? body.reason.trim().slice(0, 500) : '';
      if (reason.length < 5) {
        return NextResponse.json({ error: 'A reason is required (it is shown to the user)' }, { status: 400 });
      }
      const { error: blkErr } = await supabase
        .from('users')
        .update({ apiAccessBlocked: true, apiAccessBlockedAt: new Date().toISOString(), apiAccessBlockedBy: adminEmail, apiAccessBlockedReason: reason })
        .eq('_id', userId);
      if (blkErr) throw blkErr;
      const { data: grants, error: grErr } = await supabase
        .from('oauth_grants').select('_id').eq('userId', userId).is('revokedAt', null);
      if (grErr) throw grErr;
      for (const g of grants || []) {
        const { error: gErr } = await supabase.rpc('connect_revoke_grant', { p_grant_id: g._id, p_user_id: userId, p_by: adminEmail, p_ip: null });
        if (gErr) throw gErr;
      }
      const { data: revoked, error: revErr } = await supabase
        .from('marketplace_api_keys')
        .update({ revokedAt: new Date().toISOString(), revokedBy: adminEmail })
        .eq('userId', userId).is('revokedAt', null)
        .select('_id');
      if (revErr) throw revErr;
      const revokedKeys = (revoked || []).length + (grants || []).length;
      await supabase.rpc('api_log_event', {
        p_key_id: null, p_user_id: userId, p_type: 'admin.blocked', p_ip: null,
        p_detail: { by: adminEmail, reason, revokedKeys },
      });
      return NextResponse.json({ success: true, blocked: true, revokedKeys });
    }

    if (action === 'unblock') {
      const { error: ubErr } = await supabase
        .from('users')
        .update({ apiAccessBlocked: false, apiAccessBlockedAt: null, apiAccessBlockedBy: null, apiAccessBlockedReason: null })
        .eq('_id', userId);
      if (ubErr) throw ubErr;
      await supabase.rpc('api_log_event', {
        p_key_id: null, p_user_id: userId, p_type: 'admin.unblocked', p_ip: null, p_detail: { by: adminEmail },
      });
      return NextResponse.json({ success: true, blocked: false });
    }

    if (enabled) {
      if (user.apiAccessBlocked) {
        return NextResponse.json({ error: 'API access is blocked for this user. Remove the block first.' }, { status: 409 });
      }
      if (user.isSuspended) {
        return NextResponse.json({ error: 'Cannot enable API access on a suspended account' }, { status: 409 });
      }
      const { error: updErr } = await supabase
        .from('users')
        .update({ apiAccessEnabled: true, apiAccessGrantedAt: new Date().toISOString(), apiAccessGrantedBy: adminEmail })
        .eq('_id', userId);
      if (updErr) throw updErr;

      await supabase.rpc('api_log_event', {
        p_key_id: null, p_user_id: userId, p_type: 'admin.enabled', p_ip: null, p_detail: { by: adminEmail },
      });

      let emailSent = false;
      if (user.email) {
        try {
          await sendTrueEmailer({
            kind: 'account.security',
            to: [{ email: user.email, name: user.fullName || undefined }],
            subject: 'Partner API access is enabled on your LinkWatcher account',
            senderName: 'LinkWatcher Marketplace',
            senderEmail: 'marketplace@linkwatcher.io',
            replyTo: 'support@linkwatcher.io',
            htmlContent: formatApiAccessEnabledEmail({ fullName: user.fullName }),
          });
          emailSent = true;
        } catch (mailErr) {
          console.error('API access enabled email failed (non-blocking):', mailErr);
        }
      }
      return NextResponse.json({ success: true, enabled: true, emailSent });
    }

    const { error: updErr } = await supabase
      .from('users').update({ apiAccessEnabled: false }).eq('_id', userId);
    if (updErr) throw updErr;
    const { data: revoked, error: revErr } = await supabase
      .from('marketplace_api_keys')
      .update({ revokedAt: new Date().toISOString(), revokedBy: adminEmail })
      .eq('userId', userId)
      .is('revokedAt', null)
      .select('_id');
    if (revErr) throw revErr;

    await supabase.rpc('api_log_event', {
      p_key_id: null, p_user_id: userId, p_type: 'admin.disabled', p_ip: null,
      p_detail: { by: adminEmail, revokedKeys: (revoked || []).length },
    });

    return NextResponse.json({ success: true, enabled: false, revokedKeys: (revoked || []).length });
  } catch (error: any) {
    console.error('api-access POST failed:', error);
    return NextResponse.json({ error: error?.message || 'Failed to update API access' }, { status: 500 });
  }
}
