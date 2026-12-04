import { NextRequest, NextResponse } from 'next/server';
import { supabase } from '@/lib/supabase';
import { checkAuth, getUserRole, getAdminEmail } from '@/lib/auth';

// Manual buyer wallet refund: wallet money was paid back to the buyer OUTSIDE
// the app (card refund, bank transfer, PayPal), so the same amount leaves the
// wallet here. The mirror of /api/balance/credit. Super admins only: this
// moves money. The buyer lookup for the modal is GET /api/balance/credit?q=.
async function requireSuperAdmin() {
  const ok = await checkAuth();
  if (!ok) return false;
  const role = await getUserRole();
  return role === 'super_admin';
}

const REFUND_METHODS = ['bank_transfer', 'card', 'paypal', 'crypto', 'other'] as const;
type RefundMethod = (typeof REFUND_METHODS)[number];

const METHOD_LABELS: Record<RefundMethod, string> = {
  bank_transfer: 'bank transfer',
  card: 'card refund',
  paypal: 'PayPal',
  crypto: 'crypto',
  other: 'manual payment',
};

// Resolve "@" input as email, otherwise users._id. Returns at most 2 rows so an
// ambiguous email (should never happen, emails are unique) is detectable.
async function resolveUser(userInput: string) {
  const byEmail = userInput.includes('@');
  let query = supabase.from('users').select('_id, email, fullName, isSuspended');
  query = byEmail ? query.ilike('email', userInput) : query.eq('_id', userInput);
  const { data: matches, error } = await query.limit(2);
  if (error) return { error: error.message, status: 500 as const };
  if (!matches || matches.length === 0) {
    return {
      error: byEmail ? 'No user found with that email' : 'No user found with that id',
      status: 404 as const,
    };
  }
  if (matches.length > 1) {
    return { error: 'More than one user matched, use the user id instead', status: 409 as const };
  }
  return { user: matches[0] };
}

// POST { userId: email or users._id, amount, method, reference?, note?, requestId }
// Debits the wallet through the atomic + idempotent admin_withdraw_user_balance
// RPC (SECURITY DEFINER, service_role only): one 'withdrawal' ledger row, never
// more than the available balance (money held for an open checkout is excluded).
// requestId is generated once per modal open on the client so a double-click /
// retry never refunds twice.
export async function POST(request: NextRequest) {
  if (!(await requireSuperAdmin())) {
    return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 });
  }

  try {
    const body = await request.json();
    const userInput = typeof body.userId === 'string' ? body.userId.trim() : '';
    const amount = Number(body.amount);
    const method: RefundMethod = REFUND_METHODS.includes(body.method) ? body.method : 'other';
    const reference = typeof body.reference === 'string' ? body.reference.trim().slice(0, 200) : '';
    const note = typeof body.note === 'string' ? body.note.trim().slice(0, 500) : '';
    const requestId = typeof body.requestId === 'string' ? body.requestId.trim() : '';

    if (!userInput) {
      return NextResponse.json({ success: false, error: 'User email or id is required' }, { status: 400 });
    }
    if (!Number.isFinite(amount) || amount <= 0) {
      return NextResponse.json({ success: false, error: 'Amount must be greater than zero' }, { status: 400 });
    }
    if (!/^[A-Za-z0-9_-]{8,64}$/.test(requestId)) {
      return NextResponse.json({ success: false, error: 'requestId is required' }, { status: 400 });
    }
    // Money is stored with 2 decimals; reject sub-cent input instead of silently rounding.
    const rounded = Math.round(amount * 100) / 100;
    if (Math.abs(rounded - amount) > 1e-9) {
      return NextResponse.json({ success: false, error: 'Amount can have at most 2 decimal places' }, { status: 400 });
    }

    const resolved = await resolveUser(userInput);
    if ('error' in resolved) {
      return NextResponse.json({ success: false, error: resolved.error }, { status: resolved.status });
    }
    const user = resolved.user;

    const adminEmail = await getAdminEmail();
    const description = `Balance refunded via ${METHOD_LABELS[method]} (by Linkwatcher)${reference ? ` · Ref ${reference}` : ''}`;

    const { data, error } = await supabase.rpc('admin_withdraw_user_balance', {
      p_user_id: user._id,
      p_amount: rounded,
      p_description: description,
      p_metadata: {
        requestId,
        paymentMethod: method,
        reference: reference || null,
        note: note || null,
        adminEmail,
        refundedAt: new Date().toISOString(),
      },
    });

    if (error) {
      console.error('admin_withdraw_user_balance error:', error);
      const tooMuch = /exceeds the available balance|no wallet balance/.test(error.message || '');
      return NextResponse.json(
        { success: false, error: error.message || 'Failed to refund balance' },
        { status: tooMuch ? 400 : 500 }
      );
    }

    const result = (data || {}) as {
      alreadyApplied?: boolean;
      transactionId?: string;
      amount?: number;
      balanceBefore?: number;
      balanceAfter?: number;
    };

    return NextResponse.json({
      success: true,
      alreadyApplied: !!result.alreadyApplied,
      transactionId: result.transactionId || null,
      user: { _id: user._id, email: user.email, fullName: user.fullName },
      amount: Number(result.amount ?? rounded),
      balanceBefore: Number(result.balanceBefore ?? 0),
      balanceAfter: Number(result.balanceAfter ?? 0),
    });
  } catch (e) {
    console.error('Balance refund POST error:', e);
    return NextResponse.json({ success: false, error: 'Failed to refund balance' }, { status: 500 });
  }
}
