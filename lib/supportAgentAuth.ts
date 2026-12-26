// ============================================================
// Support agent API key check (read-only support API, /api/support/*)
// ============================================================
// The WhatsApp support agent has no admin session. It sends
//   Authorization: Bearer <SUPPORT_AGENT_API_KEY>
// and the routes under /api/support/ check it here. Those routes are in the
// middleware's public list, so THIS check is their only gate: every handler
// there must call it first.
//
// Without the variable (or with a short one) the API answers 503 and serves
// nothing, so a missing variable can never leave publisher contacts open.

import { createHash, timingSafeEqual } from 'crypto';
import { NextRequest, NextResponse } from 'next/server';

const MIN_KEY_LENGTH = 32;

function digest(value: string): Buffer {
  return createHash('sha256').update(value).digest();
}

function clientIp(request: NextRequest): string {
  return (
    request.headers.get('cf-connecting-ip') ||
    request.headers.get('x-nf-client-connection-ip') ||
    request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ||
    'unknown'
  );
}

// Returns null when the caller may proceed, otherwise the response to send.
export function requireSupportAgent(request: NextRequest): NextResponse | null {
  const expected = process.env.SUPPORT_AGENT_API_KEY || '';
  if (expected.length < MIN_KEY_LENGTH) {
    console.error('[support api] SUPPORT_AGENT_API_KEY is not set (or shorter than 32 characters): refusing');
    return NextResponse.json({ success: false, error: 'not_configured' }, { status: 503 });
  }

  const header = request.headers.get('authorization') || '';
  const given = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
  // Hash both sides so the compare is constant-time whatever the lengths.
  const ok = given.length > 0 && timingSafeEqual(digest(given), digest(expected));
  if (!ok) {
    console.warn(
      `[support api] DENIED ${request.nextUrl.pathname} ip=${clientIp(request)} ua=${request.headers.get('user-agent') || ''}`
    );
    return NextResponse.json({ success: false, error: 'unauthorized' }, { status: 401 });
  }

  console.log(`[support api] ${request.nextUrl.pathname}${request.nextUrl.search} ip=${clientIp(request)}`);
  return null;
}
