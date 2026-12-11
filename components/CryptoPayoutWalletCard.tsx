'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { Wallet, Plus, Trash2, X, Copy, Check, AlertTriangle } from 'lucide-react';

/**
 * Crypto (USDT) payout wallets of one user. Crypto payouts are subject to
 * approval: a publisher cannot add a crypto payout method themselves, so this
 * card is the only place a wallet is linked to (or removed from) an account.
 * Super admin only (the API enforces it).
 */

type WalletRow = {
  _id: string;
  label?: string | null;
  isDefault: boolean;
  cryptoCurrency: string;
  cryptoNetwork: string;
  cryptoAddress: string;
  networkName: string;
  addedByAdmin?: string | null;
  createdAt?: string | null;
  sharedWith: string[];
};

const NETWORKS = [
  { code: 'TRC20', name: 'Tron', hint: 'Starts with T, 34 characters' },
  { code: 'BEP20', name: 'BNB Smart Chain', hint: 'Starts with 0x, 42 characters' },
  { code: 'ERC20', name: 'Ethereum', hint: 'Starts with 0x, 42 characters' },
];

export default function CryptoPayoutWalletCard({ userId, userName }: { userId: string; userName: string }) {
  const [wallets, setWallets] = useState<WalletRow[] | null>(null);
  const [hidden, setHidden] = useState(false);
  const [modalOpen, setModalOpen] = useState(false);
  const [network, setNetwork] = useState('');
  const [address, setAddress] = useState('');
  const [confirmAddress, setConfirmAddress] = useState('');
  const [label, setLabel] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [removeTarget, setRemoveTarget] = useState<WalletRow | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await fetch(`/api/users/payout-methods?userId=${encodeURIComponent(userId)}`);
      if (res.status === 401) {
        setHidden(true); // not a super admin
        return;
      }
      const data = await res.json();
      if (data.success) setWallets(data.wallets || []);
    } catch (e) {
      console.error('Error loading crypto payout wallets:', e);
    }
  }, [userId]);

  useEffect(() => {
    load();
  }, [load]);

  const openModal = () => {
    setNetwork('');
    setAddress('');
    setConfirmAddress('');
    setLabel('');
    setError('');
    setModalOpen(true);
  };

  const handleAdd = async () => {
    setError('');
    if (!network) return setError('Select the network.');
    if (!address.trim()) return setError('Enter the wallet address.');
    if (address.trim() !== confirmAddress.trim()) return setError('The two wallet addresses do not match.');
    try {
      setSaving(true);
      const res = await fetch('/api/users/payout-methods', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ userId, network, address: address.trim(), label: label.trim() }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.success) {
        setError(data.error || 'Could not link the wallet.');
        return;
      }
      setModalOpen(false);
      setNotice(
        data.sharedWith?.length
          ? `Wallet linked. Note: the same wallet is also saved on ${data.sharedWith.join(', ')}.`
          : 'Wallet linked. The publisher can now request crypto payouts to it.'
      );
      await load();
    } catch (e) {
      console.error('Error linking wallet:', e);
      setError('Could not link the wallet.');
    } finally {
      setSaving(false);
    }
  };

  const handleRemove = async () => {
    if (!removeTarget) return;
    try {
      setSaving(true);
      const res = await fetch('/api/users/payout-methods', {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ userId, methodId: removeTarget._id }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.success) {
        setNotice(data.error || 'Could not remove the wallet.');
      } else {
        setNotice('Wallet removed. Payouts already requested to it keep their own copy of the address.');
      }
      setRemoveTarget(null);
      await load();
    } catch (e) {
      console.error('Error removing wallet:', e);
    } finally {
      setSaving(false);
    }
  };

  const copy = async (w: WalletRow) => {
    try {
      await navigator.clipboard.writeText(w.cryptoAddress);
      setCopiedId(w._id);
      setTimeout(() => setCopiedId(null), 1500);
    } catch (e) {
      console.error('Copy failed', e);
    }
  };

  if (hidden || wallets === null) return null;

  const inputClass =
    'w-full px-3 py-2 text-sm border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-blue-500';

  return (
    <div className="bg-white rounded-xl shadow-sm p-6 border border-gray-200 mb-6" data-testid="crypto-payout-wallet-card">
      <div className="flex items-center justify-between flex-wrap gap-3">
        <div className="flex items-center gap-3 flex-wrap">
          <h3 className="text-lg font-bold text-gray-900 flex items-center gap-2">
            <Wallet className="w-5 h-5 text-emerald-600" />
            Crypto payout wallet (USDT)
          </h3>
          <span
            className={`inline-flex px-3 py-1 text-sm font-semibold rounded-full ${
              wallets.length ? 'bg-emerald-100 text-emerald-800' : 'bg-gray-100 text-gray-700'
            }`}
          >
            {wallets.length ? 'Approved' : 'Not approved'}
          </span>
        </div>
        <button
          onClick={openModal}
          className="px-4 py-2 text-sm font-semibold rounded-lg transition bg-blue-600 text-white hover:bg-blue-700 flex items-center gap-2"
        >
          <Plus className="w-4 h-4" />
          Link wallet
        </button>
      </div>
      <p className="text-xs text-gray-500 mt-2">
        Publishers cannot add a crypto payout method themselves. Linking a wallet here approves crypto payouts for this account:
        the wallet appears in their payout methods and they can request payouts to it (minimum $10, $2 fee).
      </p>

      {notice && (
        <div className="mt-3 flex items-start justify-between gap-3 text-sm text-gray-700 bg-gray-50 border border-gray-200 rounded-lg px-3 py-2">
          <span>{notice}</span>
          <button onClick={() => setNotice('')} className="text-gray-400 hover:text-gray-600">
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {wallets.length > 0 && (
        <div className="mt-4 space-y-2">
          {wallets.map((w) => (
            <div key={w._id} className="rounded-lg border border-gray-200 px-4 py-3">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="inline-flex px-2 py-0.5 text-xs font-semibold rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200">
                      {w.cryptoCurrency} · {w.networkName}
                    </span>
                    {w.isDefault && (
                      <span className="inline-flex px-2 py-0.5 text-xs font-semibold rounded-full bg-green-50 text-green-700">Default method</span>
                    )}
                    {w.label && <span className="text-xs text-gray-500">{w.label}</span>}
                  </div>
                  <div className="text-sm text-gray-900 font-mono break-all mt-1.5">{w.cryptoAddress}</div>
                  <div className="text-xs text-gray-400 mt-1">
                    Linked{w.createdAt ? ` ${new Date(w.createdAt + (w.createdAt.endsWith('Z') ? '' : 'Z')).toLocaleDateString()}` : ''}
                    {w.addedByAdmin ? ` by ${w.addedByAdmin}` : ''}
                  </div>
                </div>
                <div className="flex items-center gap-1 shrink-0">
                  <button
                    onClick={() => copy(w)}
                    className="inline-flex items-center gap-1 px-2 py-1 text-xs font-medium text-blue-600 bg-blue-50 rounded hover:bg-blue-100 transition"
                  >
                    {copiedId === w._id ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                    {copiedId === w._id ? 'Copied' : 'Copy'}
                  </button>
                  <button
                    onClick={() => setRemoveTarget(w)}
                    className="p-2 text-red-500 hover:text-red-600 hover:bg-red-50 rounded-lg transition"
                    aria-label="Remove wallet"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>
              </div>
              {w.sharedWith.length > 0 && (
                <div className="mt-2 flex items-start gap-2 text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg px-3 py-2">
                  <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                  <span>The same wallet is also linked to: {w.sharedWith.join(', ')}</span>
                </div>
              )}
            </div>
          ))}
        </div>
      )}

      {/* Link wallet modal */}
      {modalOpen && (
        <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50 p-4">
          <div className="bg-white rounded-xl shadow-2xl max-w-md w-full p-6" data-testid="crypto-payout-wallet-modal">
            <div className="flex items-center justify-between mb-4">
              <h3 className="text-xl font-bold text-gray-900 flex items-center gap-2">
                <Wallet className="w-6 h-6 text-emerald-600" />
                Link crypto payout wallet
              </h3>
              <button onClick={() => setModalOpen(false)} className="text-gray-400 hover:text-gray-600 transition" disabled={saving}>
                <X className="w-5 h-5" />
              </button>
            </div>
            <p className="text-sm text-gray-700 mb-4">
              Approve USDT payouts for <span className="font-bold">{userName}</span> and link the wallet they gave you.
            </p>

            <div className="space-y-4">
              <div>
                <label className="block text-sm font-semibold text-gray-700 mb-1">Network</label>
                <div className="grid grid-cols-3 gap-2">
                  {NETWORKS.map((n) => (
                    <button
                      key={n.code}
                      type="button"
                      onClick={() => setNetwork(n.code)}
                      className={`px-2 py-2.5 rounded-lg border text-sm font-medium transition ${
                        network === n.code
                          ? 'border-blue-600 bg-blue-50 text-blue-700 ring-1 ring-blue-200'
                          : 'border-gray-300 text-gray-700 hover:bg-gray-50'
                      }`}
                    >
                      <div>{n.code}</div>
                      <div className="text-[11px] font-normal text-gray-500">{n.name}</div>
                    </button>
                  ))}
                </div>
                {network && <p className="text-xs text-gray-500 mt-1">{NETWORKS.find((n) => n.code === network)?.hint}</p>}
              </div>
              <div>
                <label className="block text-sm font-semibold text-gray-700 mb-1">USDT wallet address</label>
                <input
                  type="text"
                  value={address}
                  onChange={(e) => setAddress(e.target.value.trim())}
                  className={`${inputClass} font-mono`}
                  placeholder="Paste the wallet address"
                  autoComplete="off"
                  spellCheck={false}
                />
              </div>
              <div>
                <label className="block text-sm font-semibold text-gray-700 mb-1">Wallet address again</label>
                <input
                  type="text"
                  value={confirmAddress}
                  onChange={(e) => setConfirmAddress(e.target.value.trim())}
                  className={`${inputClass} font-mono`}
                  placeholder="Paste it a second time, from the publisher's message"
                  autoComplete="off"
                  spellCheck={false}
                />
              </div>
              <div>
                <label className="block text-sm font-semibold text-gray-700 mb-1">Label (optional)</label>
                <input
                  type="text"
                  value={label}
                  onChange={(e) => setLabel(e.target.value)}
                  maxLength={80}
                  className={inputClass}
                  placeholder="e.g. Binance USDT"
                />
              </div>
              <p className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2">
                A crypto payout cannot be reversed. Link only an address the account owner sent you themselves, on the network they named.
              </p>
            </div>

            {error && <p className="text-sm text-red-600 mt-3">{error}</p>}
            <div className="flex gap-3 mt-5">
              <button
                onClick={() => setModalOpen(false)}
                disabled={saving}
                className="flex-1 px-4 py-2.5 bg-gray-200 text-gray-700 rounded-lg hover:bg-gray-300 transition font-semibold disabled:opacity-50 disabled:cursor-not-allowed"
              >
                Cancel
              </button>
              <button
                onClick={handleAdd}
                disabled={saving}
                data-testid="crypto-payout-wallet-confirm"
                className="flex-1 px-4 py-2.5 bg-blue-600 text-white rounded-lg hover:bg-blue-700 transition font-semibold disabled:opacity-50 disabled:cursor-not-allowed"
              >
                {saving ? 'Linking...' : 'Link wallet'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Remove confirmation */}
      {removeTarget && (
        <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50 p-4">
          <div className="bg-white rounded-xl shadow-2xl max-w-md w-full p-6">
            <h3 className="text-xl font-bold text-gray-900 mb-3">Remove crypto payout wallet?</h3>
            <p className="text-sm text-gray-700">
              {userName} will no longer be able to request payouts to this wallet:
            </p>
            <p className="text-sm font-mono break-all text-gray-900 mt-2">{removeTarget.cryptoAddress}</p>
            <p className="text-xs text-gray-500 mt-2">
              Payouts already requested to it are not cancelled. Reject those from the Payouts page if they should not be paid.
            </p>
            <div className="flex gap-3 mt-5">
              <button
                onClick={() => setRemoveTarget(null)}
                disabled={saving}
                className="flex-1 px-4 py-2.5 bg-gray-200 text-gray-700 rounded-lg hover:bg-gray-300 transition font-semibold disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                onClick={handleRemove}
                disabled={saving}
                className="flex-1 px-4 py-2.5 bg-red-600 text-white rounded-lg hover:bg-red-700 transition font-semibold disabled:opacity-50"
              >
                {saving ? 'Removing...' : 'Remove wallet'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
