import { NextRequest, NextResponse } from 'next/server';
import { createHash } from 'crypto';
import { supabase } from '@/lib/supabase';
import { requireSuperAdmin } from '@/lib/auth';

/**
 * Crypto (USDT) payout wallets.
 *
 * Crypto payouts are subject to approval: a publisher cannot add or edit a
 * crypto payout method in the app. A super admin links the wallet to the
 * account here, and removes it here. The rules (coin, networks) mirror
 * App-Linkwatcher src/lib/consts.js and the database check
 * publisher_payout_methods_crypto_check: change them together.
 */

const TABLE = 'publisher_payout_methods';
const COIN = 'USDT';
const NETWORKS: Record<string, { name: string; pattern: RegExp; hint: string }> = {
  TRC20: { name: 'Tron (TRC20)', pattern: /^T[1-9A-HJ-NP-Za-km-z]{33}$/, hint: 'starts with T, 34 characters' },
  BEP20: { name: 'BNB Smart Chain (BEP20)', pattern: /^0x[0-9a-fA-F]{40}$/, hint: 'starts with 0x, 42 characters' },
  ERC20: { name: 'Ethereum (ERC20)', pattern: /^0x[0-9a-fA-F]{40}$/, hint: 'starts with 0x, 42 characters' },
};

// Tron addresses carry a checksum: Base58 of 21 bytes (0x41 + 20) plus the
// first 4 bytes of sha256(sha256(payload)). Catches a mistyped address.
const BASE58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
function isValidTronAddress(address: string): boolean {
  try {
    let num = BigInt(0);
    for (const ch of address) {
      const idx = BASE58.indexOf(ch);
      if (idx < 0) return false;
      num = num * BigInt(58) + BigInt(idx);
    }
    const hex = num.toString(16).padStart(50, '0');
    if (hex.length !== 50) return false;
    const bytes = Buffer.from(hex, 'hex');
    if (bytes[0] !== 0x41) return false;
    const checksum = createHash('sha256')
      .update(createHash('sha256').update(bytes.subarray(0, 21)).digest())
      .digest()
      .subarray(0, 4);
    return checksum.equals(bytes.subarray(21));
  } catch {
    return false;
  }
}

function addressError(network: string, address: string): string | null {
  const net = NETWORKS[network];
  if (!net) return 'Select the network: TRC20, BEP20 or ERC20.';
  if (!address) return 'Wallet address is required.';
  if (!net.pattern.test(address)) return `This is not a valid ${net.name} address (${net.hint}).`;
  if (network === 'TRC20' && !isValidTronAddress(address)) {
    return 'This Tron (TRC20) address fails its checksum. Check it for a missing or mistyped character.';
  }
  return null;
}

// EVM addresses are case insensitive, Tron addresses are not.
const addressKey = (network: string, address: string) =>
  network === 'TRC20' ? address : address.toLowerCase();

// Other accounts that have the same wallet saved: a multi-account signal.
async function otherAccountsWithWallet(userId: string, network: string, address: string) {
  const { data } = await supabase
    .from(TABLE)
    .select('"userId", "cryptoAddress"')
    .eq('type', 'crypto')
    .neq('status', 'archived')
    .neq('userId', userId)
    .ilike('cryptoAddress', address);
  // The same 0x address is the same wallet on BEP20 and ERC20; a Tron address is case sensitive.
  const same = (other: string) =>
    network === 'TRC20' ? other === address : other.toLowerCase() === address.toLowerCase();
  const ids = Array.from(
    new Set((data || []).filter((m) => same(String(m.cryptoAddress || ''))).map((m) => m.userId))
  );
  if (ids.length === 0) return [];
  const { data: users } = await supabase.from('users').select('_id, email').in('_id', ids);
  return (users || []).map((u) => u.email);
}

export async function GET(request: NextRequest) {
  const admin = await requireSuperAdmin();
  if (!admin.ok) return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 });

  const userId = new URL(request.url).searchParams.get('userId')?.trim();
  if (!userId) return NextResponse.json({ success: false, error: 'userId is required' }, { status: 400 });

  try {
    const { data, error } = await supabase
      .from(TABLE)
      .select('_id, label, "isDefault", "cryptoCurrency", "cryptoNetwork", "cryptoAddress", "addedByAdmin", "createdAt"')
      .eq('userId', userId)
      .eq('type', 'crypto')
      .neq('status', 'archived')
      .order('"createdAt"', { ascending: false });
    if (error) throw error;

    const wallets = await Promise.all(
      (data || []).map(async (m) => ({
        ...m,
        networkName: NETWORKS[m.cryptoNetwork]?.name || m.cryptoNetwork,
        sharedWith: await otherAccountsWithWallet(userId, m.cryptoNetwork, String(m.cryptoAddress || '')),
      }))
    );
    return NextResponse.json({ success: true, wallets });
  } catch (error) {
    console.error('Error loading crypto payout wallets:', error);
    return NextResponse.json({ success: false, error: 'Failed to load crypto payout wallets' }, { status: 500 });
  }
}

export async function POST(request: NextRequest) {
  const admin = await requireSuperAdmin();
  if (!admin.ok) return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 });

  try {
    const body = await request.json().catch(() => null);
    const userId = typeof body?.userId === 'string' ? body.userId.trim() : '';
    const network = typeof body?.network === 'string' ? body.network.trim().toUpperCase() : '';
    const address = typeof body?.address === 'string' ? body.address.trim() : '';
    const label = typeof body?.label === 'string' ? body.label.trim().slice(0, 80) : '';
    if (!userId) return NextResponse.json({ success: false, error: 'userId is required' }, { status: 400 });

    const invalid = addressError(network, address);
    if (invalid) return NextResponse.json({ success: false, error: invalid }, { status: 400 });

    const { data: user, error: userError } = await supabase
      .from('users')
      .select('_id, email, "isSuspended"')
      .eq('_id', userId)
      .maybeSingle();
    if (userError) throw userError;
    if (!user) return NextResponse.json({ success: false, error: 'User not found' }, { status: 404 });
    if (user.isSuspended) {
      return NextResponse.json({ success: false, error: 'This account is suspended. Unsuspend it before linking a payout wallet.' }, { status: 409 });
    }

    const { data: existing, error: existingError } = await supabase
      .from(TABLE)
      .select('_id, type, "cryptoNetwork", "cryptoAddress"')
      .eq('userId', userId)
      .neq('status', 'archived');
    if (existingError) throw existingError;

    const duplicate = (existing || []).some(
      (m) => m.type === 'crypto' && m.cryptoNetwork === network && addressKey(network, String(m.cryptoAddress || '')) === addressKey(network, address)
    );
    if (duplicate) {
      return NextResponse.json({ success: false, error: 'This wallet is already linked to this account on this network.' }, { status: 409 });
    }

    // Becomes the default only when the publisher has no other usable method.
    const usable = (existing || []).filter((m) => m.type !== 'payoneer');
    const makeDefault = usable.length === 0;
    if (makeDefault) {
      const { error: clearError } = await supabase.from(TABLE).update({ isDefault: false }).eq('userId', userId).eq('isDefault', true);
      if (clearError) throw clearError;
    }

    const now = new Date().toISOString();
    const { data: method, error: insertError } = await supabase
      .from(TABLE)
      .insert({
        userId,
        type: 'crypto',
        label: label || null,
        isDefault: makeDefault,
        status: 'active',
        cryptoCurrency: COIN,
        cryptoNetwork: network,
        cryptoAddress: address,
        addedByAdmin: admin.email,
        createdAt: now,
        updatedAt: now,
      })
      .select('_id')
      .single();
    if (insertError) throw insertError;

    const sharedWith = await otherAccountsWithWallet(userId, network, address);
    console.log(`[crypto-payout-wallet] linked by ${admin.email} user=${userId} network=${network} method=${method._id}`);
    return NextResponse.json({ success: true, methodId: method._id, isDefault: makeDefault, sharedWith });
  } catch (error) {
    console.error('Error linking crypto payout wallet:', error);
    return NextResponse.json({ success: false, error: 'Failed to link the crypto payout wallet' }, { status: 500 });
  }
}

export async function DELETE(request: NextRequest) {
  const admin = await requireSuperAdmin();
  if (!admin.ok) return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 });

  try {
    const body = await request.json().catch(() => null);
    const userId = typeof body?.userId === 'string' ? body.userId.trim() : '';
    const methodId = typeof body?.methodId === 'string' ? body.methodId.trim() : '';
    if (!userId || !methodId) {
      return NextResponse.json({ success: false, error: 'userId and methodId are required' }, { status: 400 });
    }

    // Archive (never hard delete): payouts keep their link to the method row,
    // and each payout carries its own copy of the wallet it was requested for.
    const { data: rows, error } = await supabase
      .from(TABLE)
      .update({ status: 'archived', isDefault: false, updatedAt: new Date().toISOString() })
      .eq('_id', methodId)
      .eq('userId', userId)
      .eq('type', 'crypto')
      .neq('status', 'archived')
      .select('_id');
    if (error) throw error;
    if (!rows?.length) return NextResponse.json({ success: false, error: 'Crypto payout wallet not found' }, { status: 404 });

    console.log(`[crypto-payout-wallet] removed by ${admin.email} user=${userId} method=${methodId}`);
    return NextResponse.json({ success: true });
  } catch (error) {
    console.error('Error removing crypto payout wallet:', error);
    return NextResponse.json({ success: false, error: 'Failed to remove the crypto payout wallet' }, { status: 500 });
  }
}
