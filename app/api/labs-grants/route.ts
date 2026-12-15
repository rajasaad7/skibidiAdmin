import { NextRequest, NextResponse } from 'next/server';
import { supabase } from '@/lib/supabase';
import { requireSuperAdmin } from '@/lib/auth';
import { sendTrueEmailer, formatLabsPlanGrantedEmail } from '@/lib/email';

// Labs plan grants (Paid Plans page). A grant gives the workspace a user OWNS a
// Labs plan until a date. The database function labs_admin_grant_plan writes
// it: an 'admin' row in labs_subscriptions that replaces an earlier admin grant
// of the same workspace. Labs reads it through labs_resolve_plan, which stops
// counting it after its date, so no expiry job is needed. A workspace that pays
// for Labs through Dodo is never granted over: its billing belongs to the
// payment webhook.
//
// The middleware gates /api/*; every handler checks the super admin role
// itself as well.

type LabsPlan = {
  tier: string;
  displayName: string;
  priceMinor: number | null;
  rank: number;
  limits: Record<string, unknown> | null;
};

type LabsBundle = { tier?: string; displayName?: string; monitoringPlan?: string } | null;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const bad = (error: string, status = 400) => NextResponse.json({ error }, { status });

const day = (value: string | null | undefined) => {
  const date = value ? new Date(value) : null;
  return date && !Number.isNaN(date.getTime())
    ? date.toLocaleDateString('en-US', { dateStyle: 'long', timeZone: 'UTC' })
    : '';
};

// A grant still counts while it has no end date or its end date is ahead.
// The timestamp is quoted because it holds characters PostgREST reserves.
const stillCounts = () => `currentPeriodEnd.is.null,currentPeriodEnd.gt."${new Date().toISOString()}"`;

// labs_admin_grant_plan writes the note as "<note> (by <admin email>)".
const grantedBy = (note: string | null) => (/\(by ([^)]+)\)/.exec(note || '') || [])[1] || null;

async function loadPlans() {
  const { data, error } = await supabase
    .from('labs_plans')
    .select('tier, displayName, priceMinor, rank, limits')
    .neq('tier', 'free')
    .eq('isActive', true)
    .order('rank', { ascending: true });
  if (error) throw new Error(error.message);
  return (data || []) as LabsPlan[];
}

async function lookup(table: 'workspaces' | 'users', column: 'name' | 'email', ids: string[]) {
  const out = new Map<string, string>();
  if (!ids.length) return out;
  const { data, error } = await supabase.from(table).select(`_id, ${column}`).in('_id', ids);
  if (error) throw new Error(error.message);
  for (const row of (data || []) as unknown as Record<string, string>[]) out.set(row._id, row[column]);
  return out;
}

// GET: the Labs plans for the picker and the grants that still count.
export async function GET() {
  const admin = await requireSuperAdmin();
  if (!admin.ok) return bad('Unauthorized', 401);

  try {
    const [plans, grantsRes] = await Promise.all([
      loadPlans(),
      supabase
        .from('labs_subscriptions')
        .select('_id, workspaceId, userId, tier, currentPeriodEnd, note, createdAt')
        .eq('source', 'admin')
        .eq('status', 'active')
        .or(stillCounts())
        .order('createdAt', { ascending: false })
        .limit(100),
    ]);
    if (grantsRes.error) throw new Error(grantsRes.error.message);

    const rows = grantsRes.data || [];
    const [workspaceNames, userEmails] = await Promise.all([
      lookup('workspaces', 'name', [...new Set(rows.map((r) => r.workspaceId).filter(Boolean))]),
      lookup('users', 'email', [...new Set(rows.map((r) => r.userId).filter(Boolean))]),
    ]);
    const planNames = new Map(plans.map((p) => [p.tier, p.displayName]));

    const grants = rows.map((r) => ({
      id: r._id,
      workspaceName: workspaceNames.get(r.workspaceId) || null,
      ownerEmail: userEmails.get(r.userId) || null,
      planName: planNames.get(r.tier) || r.tier,
      until: r.currentPeriodEnd,
      grantedAt: r.createdAt,
      grantedBy: grantedBy(r.note),
    }));

    return NextResponse.json({
      plans: plans.map((p) => ({ tier: p.tier, displayName: p.displayName, priceMinor: p.priceMinor })),
      grants,
    });
  } catch (e) {
    console.error('Labs grants GET error:', e);
    return bad('Failed to load', 500);
  }
}

// POST: grant a Labs plan to the workspace a user owns, until a date.
// Body: { userId: email or users._id, tier, until: YYYY-MM-DD, confirm? }.
// Answers 409 { requiresConfirmation, warning } when the grant replaces an
// earlier one or changes nothing for now; resending with confirm: true grants.
export async function POST(request: NextRequest) {
  const admin = await requireSuperAdmin();
  if (!admin.ok) return bad('Unauthorized', 401);

  try {
    const body = await request.json().catch(() => ({}));
    const userInput = typeof body.userId === 'string' ? body.userId.trim() : '';
    const tier = typeof body.tier === 'string' ? body.tier.trim() : '';
    let until = typeof body.until === 'string' ? body.until.trim() : '';
    const confirm = body.confirm === true;

    if (!userInput) return bad('User email or id is required');
    if (!tier) return bad('A Labs plan is required');
    if (!until) return bad('until date is required');
    if (/^\d{4}-\d{2}-\d{2}$/.test(until)) until = `${until}T23:59:59Z`;
    const untilDate = new Date(until);
    if (Number.isNaN(untilDate.getTime())) return bad('until is not a valid date');
    if (untilDate.getTime() <= Date.now()) return bad('until must be in the future');

    const plans = await loadPlans();
    const plan = plans.find((p) => p.tier === tier);
    if (!plan) return bad('Unknown Labs plan');
    const rankOf = (t?: string | null) => plans.find((p) => p.tier === t)?.rank ?? 0;
    const nameOf = (t?: string | null) => plans.find((p) => p.tier === t)?.displayName || t || 'Labs';

    // The person: "@" means an email (stored in lower case), otherwise users._id.
    const byEmail = userInput.includes('@');
    const { data: matches, error: userErr } = await supabase
      .from('users')
      .select('_id, email, fullName')
      .eq(byEmail ? 'email' : '_id', byEmail ? userInput.toLowerCase() : userInput)
      .limit(2);
    if (userErr) throw new Error(userErr.message);
    if (!matches || matches.length === 0) {
      return bad(byEmail ? 'No user found with that email' : 'No user found with that id', 404);
    }
    if (matches.length > 1) return bad('Multiple users match; grant by user id instead');
    const user = matches[0];

    // The workspace the person owns: Labs plans belong to a workspace.
    const { data: owned, error: ownedErr } = await supabase
      .from('workspace_members')
      .select('workspaceId')
      .eq('userId', user._id)
      .eq('role', 'super_admin')
      .order('createdAt', { ascending: true })
      .limit(1);
    if (ownedErr) throw new Error(ownedErr.message);
    const workspaceId = owned?.[0]?.workspaceId as string | undefined;
    if (!workspaceId) return bad('This user does not own a workspace, so there is no workspace to grant a Labs plan to');

    const [workspaceRes, subsRes, currentRes] = await Promise.all([
      supabase.from('workspaces').select('name').eq('_id', workspaceId).maybeSingle(),
      supabase
        .from('labs_subscriptions')
        .select('tier, source, status, mode, currentPeriodEnd')
        .eq('workspaceId', workspaceId)
        .in('status', ['active', 'past_due', 'cancelled']),
      supabase.rpc('labs_resolve_plan', { p_workspace_id: workspaceId, p_mode: 'live' }),
    ]);
    if (subsRes.error) throw new Error(subsRes.error.message);
    if (currentRes.error) throw new Error(currentRes.error.message);

    const now = Date.now();
    const subs = subsRes.data || [];
    const ahead = (end: string | null) => end === null || new Date(end).getTime() > now;

    // Never grant over a live Dodo subscription that still bills.
    const paying = subs.find((s) => s.source === 'dodo' && s.mode === 'live' && ['active', 'past_due'].includes(s.status));
    if (paying) {
      return bad(`This workspace pays for Labs ${nameOf(paying.tier)} through Dodo, so a grant would clash with its billing. Manage it in Dodo instead.`, 409);
    }

    const notes: string[] = [];
    const earlier = subs.find((s) => s.source === 'admin' && s.status === 'active' && ahead(s.currentPeriodEnd));
    if (earlier) {
      notes.push(`This replaces the workspace's Labs ${nameOf(earlier.tier)} grant${earlier.currentPeriodEnd ? ` that runs until ${day(earlier.currentPeriodEnd)}` : ''}.`);
    }
    const ending = subs.find((s) => s.source === 'dodo' && s.mode === 'live' && s.status === 'cancelled' && ahead(s.currentPeriodEnd));
    if (ending && rankOf(ending.tier) >= plan.rank) {
      notes.push(`The workspace has a paid Labs ${nameOf(ending.tier)} plan until ${day(ending.currentPeriodEnd)}, so a ${plan.displayName} grant only counts after that.`);
    }
    const bundle = (currentRes.data?.bundle || null) as LabsBundle;
    if (bundle?.tier && rankOf(bundle.tier) >= plan.rank) {
      const family = bundle.monitoringPlan ? `${bundle.monitoringPlan} ` : '';
      notes.push(`The workspace's ${family}monitoring plan already includes Labs ${bundle.displayName || nameOf(bundle.tier)}, so a ${plan.displayName} grant changes nothing while that plan lasts.`);
    }
    if (notes.length && !confirm) {
      return NextResponse.json({ requiresConfirmation: true, warning: notes.join(' ') }, { status: 409 });
    }

    const { error: grantErr } = await supabase.rpc('labs_admin_grant_plan', {
      p_workspace_id: workspaceId,
      p_tier: plan.tier,
      p_until: untilDate.toISOString(),
      p_admin: admin.email || 'admin',
      p_note: 'Admin grant',
    });
    if (grantErr) {
      const code = /labs:(\w+)/.exec(grantErr.message || '')?.[1] || '';
      const known: Record<string, string> = {
        unknown_plan: 'Unknown Labs plan',
        bad_date: 'until must be in the future',
        unknown_workspace: 'This user does not own a workspace, so there is no workspace to grant a Labs plan to',
      };
      if (known[code]) return bad(known[code]);
      throw new Error(grantErr.message);
    }

    // Tell the owner, best effort: a failed email never fails the grant.
    let emailSent = false;
    if (user.email) {
      const emailRes = await sendTrueEmailer({
        kind: 'labs.billing',
        to: [{ email: user.email, ...(user.fullName ? { name: user.fullName } : {}) }],
        subject: `You have been granted the Labs ${plan.displayName} plan`,
        htmlContent: formatLabsPlanGrantedEmail({
          fullName: user.fullName,
          planName: plan.displayName,
          untilText: day(untilDate.toISOString()),
          limits: plan.limits,
        }),
        // Labs emails come from no-reply@; marketplace@ is for Marketplace emails only.
        senderName: 'Linkwatcher Labs',
        senderEmail: 'no-reply@linkwatcher.io',
      }).catch((e) => {
        console.error('Labs grant email failed:', e);
        return { success: false as const };
      });
      emailSent = emailRes?.success === true;
    }

    return NextResponse.json({
      success: true,
      planName: plan.displayName,
      userEmail: user.email,
      workspaceName: workspaceRes.data?.name || null,
      emailSent,
    });
  } catch (e) {
    console.error('Labs grant error:', e);
    return bad('Failed to grant the Labs plan', 500);
  }
}

// DELETE: end a grant now. Body: { id }. The workspace falls back to the Labs
// plan it has without the grant (its own subscription, the plan that comes
// with its Monitoring plan, or Free). Nothing is deleted and no email is sent.
export async function DELETE(request: NextRequest) {
  const admin = await requireSuperAdmin();
  if (!admin.ok) return bad('Unauthorized', 401);

  try {
    const body = await request.json().catch(() => ({}));
    const id = typeof body.id === 'string' ? body.id.trim() : '';
    if (!UUID.test(id)) return bad('A grant id is required');

    const { data: row, error } = await supabase
      .from('labs_subscriptions')
      .select('note')
      .eq('_id', id)
      .eq('source', 'admin')
      .eq('status', 'active')
      .maybeSingle();
    if (error) throw new Error(error.message);
    if (!row) return bad('This grant has already ended', 404);

    const note = `${row.note || ''} · ended by ${admin.email || 'admin'} on ${day(new Date().toISOString())}`.trim().slice(0, 300);
    const { data: ended, error: endErr } = await supabase
      .from('labs_subscriptions')
      .update({ status: 'expired', note, updatedAt: new Date().toISOString() })
      .eq('_id', id)
      .eq('source', 'admin')
      .eq('status', 'active')
      .select('_id');
    if (endErr) throw new Error(endErr.message);
    if (!ended?.length) return bad('This grant has already ended', 404);

    return NextResponse.json({ success: true });
  } catch (e) {
    console.error('Labs grant end error:', e);
    return bad('Failed to end the grant', 500);
  }
}
