import { cookies } from 'next/headers';
import type { UserRole } from './auth-types';
import { signSessionToken, verifySessionToken } from './session';

export type { UserRole };

export async function checkAuth() {
  const cookieStore = await cookies();
  const token = cookieStore.get('super_admin_auth')?.value;
  const session = await verifySessionToken(token);
  return session !== null;
}

/**
 * Super admin check for money-moving routes. The role comes from the signed
 * session token; the unsigned role cookie is used only for a legacy session.
 */
export async function requireSuperAdmin(): Promise<{ ok: boolean; email: string }> {
  const cookieStore = await cookies();
  const session = await verifySessionToken(cookieStore.get('super_admin_auth')?.value);
  if (!session) return { ok: false, email: '' };
  if ('role' in session) return { ok: session.role === 'super_admin', email: session.email };
  const role = (cookieStore.get('user_role')?.value as UserRole) || 'super_admin';
  return { ok: role === 'super_admin', email: cookieStore.get('super_admin_email')?.value || 'admin' };
}

// Email and role come from the signed session token. The plain
// super_admin_email / user_role cookies can be edited in the browser, so they
// are only read for a legacy (local development) session.
export async function getAdminEmail() {
  const cookieStore = await cookies();
  const session = await verifySessionToken(cookieStore.get('super_admin_auth')?.value);
  if (session && 'email' in session) return session.email;
  if (session) return cookieStore.get('super_admin_email')?.value || 'admin@linkwatcher.io';
  return 'admin@linkwatcher.io';
}

export async function getUserRole(): Promise<UserRole> {
  const cookieStore = await cookies();
  const session = await verifySessionToken(cookieStore.get('super_admin_auth')?.value);
  if (session && 'role' in session) return session.role === 'super_admin' ? 'super_admin' : 'colleague';
  if (session) return (cookieStore.get('user_role')?.value as UserRole) || 'super_admin';
  // No valid session: never hand out the higher role.
  return 'colleague';
}

export async function setAuth(email: string, role: UserRole = 'super_admin') {
  const cookieStore = await cookies();
  const token = await signSessionToken(email, role);
  cookieStore.set('super_admin_auth', token, {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    maxAge: 60 * 60 * 24 * 7, // 7 days
    path: '/'
  });
  cookieStore.set('super_admin_email', email, {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    maxAge: 60 * 60 * 24 * 7, // 7 days
    path: '/'
  });
  cookieStore.set('user_role', role, {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    maxAge: 60 * 60 * 24 * 7, // 7 days
    path: '/'
  });
}

export async function clearAuth() {
  const cookieStore = await cookies();
  cookieStore.delete('super_admin_auth');
  cookieStore.delete('super_admin_email');
  cookieStore.delete('user_role');
}

export function getAllowedPages(role: UserRole): string[] {
  if (role === 'super_admin') {
    return ['/dashboard', '/activity', '/users', '/affiliates', '/domains', '/orders', '/payouts', '/kyc-check', '/indexer', '/contacts', '/conversations', '/moderation-requests', '/bugs'];
  }
  if (role === 'colleague') {
    return ['/domains', '/activity', '/contacts'];
  }
  return [];
}
