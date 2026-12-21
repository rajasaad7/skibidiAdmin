import { NextRequest, NextResponse } from 'next/server';
import { timingSafeEqual } from 'crypto';
import { setAuth } from '@/lib/auth';
import { supabase } from '@/lib/supabase';

// Compare without leaking how many leading characters matched.
function sameText(a: string, b: string): boolean {
  const left = Buffer.from(a, 'utf8');
  const right = Buffer.from(b, 'utf8');
  if (left.length !== right.length) return false;
  return timingSafeEqual(left, right);
}

// A login only matches when both the email and the password are configured.
// Without this, a missing variable compared equal to a missing field in the
// request body and signed the caller in.
function matches(email: unknown, password: unknown, wantEmail?: string, wantPassword?: string): boolean {
  if (!wantEmail || !wantPassword) return false;
  if (typeof email !== 'string' || typeof password !== 'string') return false;
  return sameText(email, wantEmail) && sameText(password, wantPassword);
}

function clientIp(request: NextRequest): string | null {
  const cf = request.headers.get('cf-connecting-ip');
  if (cf) return cf.trim();
  const forwarded = request.headers.get('x-forwarded-for');
  if (forwarded) return forwarded.split(',')[0].trim();
  return null;
}

// 10 attempts per 15 minutes per visitor address, counted in the shared
// database limiter. If the limiter cannot be reached the login still works.
async function tooManyAttempts(request: NextRequest): Promise<boolean> {
  const ip = clientIp(request);
  if (!ip) return false;
  try {
    const { data, error } = await supabase.rpc('consume_marketplace_rate_limit', {
      p_user_id: `adminloginip:${ip}`,
      p_action: 'admin:login',
      p_limit: 10,
      p_window_seconds: 900,
    });
    if (error) return false;
    const row = Array.isArray(data) ? data[0] : data;
    return row?.allowed === false;
  } catch {
    return false;
  }
}

export async function POST(request: NextRequest) {
  try {
    if (await tooManyAttempts(request)) {
      return NextResponse.json(
        { error: 'Too many sign-in attempts. Please wait a few minutes and try again.' },
        { status: 429 }
      );
    }

    const { email, password } = await request.json();

    // Check super admin credentials
    if (matches(email, password, process.env.SUPER_ADMIN_EMAIL, process.env.SUPER_ADMIN_PASSWORD)) {
      await setAuth(email, 'super_admin');
      return NextResponse.json({ success: true });
    }

    // Check colleague credentials
    if (matches(email, password, process.env.COLLEAGUE_ADMIN_EMAIL, process.env.COLLEAGUE_ADMIN_PASSWORD)) {
      await setAuth(email, 'colleague');
      return NextResponse.json({ success: true });
    }

    return NextResponse.json(
      { error: 'Invalid credentials' },
      { status: 401 }
    );
  } catch (error) {
    console.error('[auth/login] failed:', error instanceof Error ? error.message : error);
    return NextResponse.json(
      { error: 'Login failed' },
      { status: 500 }
    );
  }
}
