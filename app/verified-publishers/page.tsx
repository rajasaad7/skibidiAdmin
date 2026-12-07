'use client';

import React, { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { BadgeCheck, RefreshCw, X, ExternalLink, AlertTriangle } from 'lucide-react';

interface Person {
  _id: string;
  fullName: string | null;
  email: string | null;
  isSuspended: boolean | null;
}

interface Deposit {
  _id: string;
  userId: string;
  status: 'active' | 'underfunded' | 'release_requested' | 'released';
  amount: number;
  fromEarnings: number;
  fromWallet: number;
  activatedAt: string | null;
  releaseRequestedAt: string | null;
  releaseAfter: string | null;
  releasedAt: string | null;
  updatedAt: string | null;
  user: Person | null;
  earningsBalance: number;
}

interface DepositEvent {
  id: number;
  type: string;
  amount: number;
  actor: string | null;
  detail: Record<string, unknown> | null;
  createdAt: string;
}

interface LiveStatus {
  status: string;
  verified: boolean;
  heldAmount: number;
  requiredAmount: number;
  earningsBalance: number;
  walletSpendable: number;
  inProgressOrders: number;
  openDisputes: number;
  releaseAfter: string | null;
}

const STATUS_META: Record<Deposit['status'], { label: string; className: string }> = {
  active: { label: 'Verified', className: 'bg-emerald-100 text-emerald-700' },
  underfunded: { label: 'Paused · top-up needed', className: 'bg-amber-100 text-amber-800' },
  release_requested: { label: 'Return requested', className: 'bg-blue-100 text-blue-700' },
  released: { label: 'Returned', className: 'bg-gray-100 text-gray-600' },
};

const EVENT_LABELS: Record<string, string> = {
  'deposit.locked': 'Deposit locked',
  'release.requested': 'Return requested',
  'release.cancelled': 'Return cancelled',
  'deposit.released': 'Deposit returned',
  'deposit.applied': 'Used against negative balance',
  admin_note: 'Moderator note',
};

const FILTERS = [
  { id: 'held', label: 'On hold' },
  { id: 'active', label: 'Verified' },
  { id: 'underfunded', label: 'Paused' },
  { id: 'release_requested', label: 'Return requested' },
  { id: 'released', label: 'Returned' },
];

const usd = (n: number | null | undefined) =>
  `${Number(n || 0) < 0 ? '-' : ''}$${Math.abs(Number(n || 0)).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

// DB timestamps are UTC without a zone marker.
const asDate = (value: string | null) => (value ? new Date(/[zZ]|[+-]\d\d:?\d\d$/.test(value) ? value : `${value}Z`) : null);
const formatDay = (value: string | null) =>
  asDate(value)?.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) || '';
const formatWhen = (value: string | null) =>
  asDate(value)?.toLocaleString('en-US', { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' }) || '';

const personName = (p?: Person | null) => p?.fullName?.trim() || p?.email || 'Unknown user';

export default function VerifiedPublishersPage() {
  const [deposits, setDeposits] = useState<Deposit[]>([]);
  const [stats, setStats] = useState({ active: 0, underfunded: 0, releaseRequested: 0, released: 0, heldTotal: 0 });
  const [filter, setFilter] = useState('held');
  const [page, setPage] = useState(1);
  const [total, setTotal] = useState(0);
  const [limit, setLimit] = useState(25);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const [selected, setSelected] = useState<Deposit | null>(null);
  const [live, setLive] = useState<LiveStatus | null>(null);
  const [events, setEvents] = useState<DepositEvent[]>([]);
  const [detailLoading, setDetailLoading] = useState(false);
  const [action, setAction] = useState<'release' | 'apply' | null>(null);
  const [amount, setAmount] = useState('');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState('');
  const [notice, setNotice] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const res = await fetch(`/api/verified-publishers?status=${filter}&page=${page}`, { cache: 'no-store' });
      const data = await res.json();
      if (!data.success) throw new Error(data.error || 'Failed to load');
      setDeposits(data.deposits);
      setStats(data.stats);
      setTotal(data.total);
      setLimit(data.limit);
    } catch (e: any) {
      setError(e.message || 'Failed to load');
    } finally {
      setLoading(false);
    }
  }, [filter, page]);

  useEffect(() => {
    load();
  }, [load]);

  const loadDetail = useCallback(async (userId: string) => {
    setDetailLoading(true);
    try {
      const res = await fetch(`/api/verified-publishers?userId=${encodeURIComponent(userId)}`, { cache: 'no-store' });
      const data = await res.json();
      if (data.success) {
        setLive(data.status);
        setEvents(data.events);
      }
    } finally {
      setDetailLoading(false);
    }
  }, []);

  const open = (deposit: Deposit) => {
    setSelected(deposit);
    setLive(null);
    setEvents([]);
    setAction(null);
    setActionError('');
    loadDetail(deposit.userId);
  };

  const close = () => {
    setSelected(null);
    setAction(null);
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const startAction = (kind: 'release' | 'apply') => {
    setAction(kind);
    setReason('');
    setActionError('');
    const owed = live && live.earningsBalance < 0 ? Math.min(-live.earningsBalance, live.heldAmount) : 0;
    setAmount(kind === 'apply' && owed > 0 ? owed.toFixed(2) : '');
  };

  const submit = async () => {
    if (!selected || !action) return;
    setBusy(true);
    setActionError('');
    try {
      const res = await fetch('/api/verified-publishers', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action, userId: selected.userId, reason, amount: action === 'apply' ? Number(amount) : undefined }),
      });
      const data = await res.json();
      if (!data.success) throw new Error(data.error || 'Failed');
      setNotice(action === 'release' ? 'Deposit returned to the publisher.' : 'Deposit used against the negative balance.');
      setAction(null);
      await Promise.all([load(), loadDetail(selected.userId)]);
    } catch (e: any) {
      setActionError(e.message || 'Failed');
    } finally {
      setBusy(false);
    }
  };

  const pages = Math.max(1, Math.ceil(total / limit));
  const held = live ? live.heldAmount > 0 : false;
  const owed = live ? Math.max(0, -live.earningsBalance) : 0;

  return (
    <div className="max-w-7xl mx-auto">
      <div className="flex items-center justify-between mb-6">
        <div>
          <h1 className="text-2xl font-bold text-gray-900 flex items-center gap-2">
            <BadgeCheck className="w-6 h-6 text-emerald-600" /> Verified Publishers
          </h1>
          <p className="text-sm text-gray-500 mt-1">
            Publishers who locked a refundable security deposit for the green tick and first position on shared sites.
          </p>
        </div>
        <button
          onClick={load}
          className="p-2 rounded-lg border border-gray-200 bg-white text-gray-600 hover:bg-gray-50"
          title="Refresh"
        >
          <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
        </button>
      </div>

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4 mb-6">
        {[
          { label: 'Verified now', value: String(stats.active), tone: 'text-emerald-700' },
          { label: 'Deposits on hold', value: usd(stats.heldTotal), tone: 'text-gray-900' },
          { label: 'Return requested', value: String(stats.releaseRequested), tone: 'text-blue-700' },
          { label: 'Paused (top-up needed)', value: String(stats.underfunded), tone: 'text-amber-700' },
        ].map((card) => (
          <div key={card.label} className="bg-white rounded-xl border border-gray-200 p-4">
            <p className="text-xs font-medium text-gray-500">{card.label}</p>
            <p className={`mt-1 text-2xl font-bold ${card.tone}`}>{card.value}</p>
          </div>
        ))}
      </div>

      <div className="flex flex-wrap gap-2 mb-4">
        {FILTERS.map((f) => (
          <button
            key={f.id}
            onClick={() => {
              setFilter(f.id);
              setPage(1);
            }}
            className={`px-3 py-1.5 rounded-full text-sm font-medium border transition ${
              filter === f.id ? 'bg-blue-600 text-white border-blue-600' : 'bg-white text-gray-700 border-gray-200 hover:bg-gray-50'
            }`}
          >
            {f.label}
          </button>
        ))}
      </div>

      {notice && (
        <div className="mb-4 flex items-center justify-between rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-sm text-emerald-800">
          {notice}
          <button onClick={() => setNotice('')} className="text-emerald-700 hover:text-emerald-900">
            <X className="w-4 h-4" />
          </button>
        </div>
      )}
      {error && <div className="mb-4 rounded-lg border border-red-200 bg-red-50 px-4 py-2.5 text-sm text-red-700">{error}</div>}

      <div className="bg-white rounded-xl border border-gray-200 overflow-x-auto">
        <table className="min-w-full text-sm">
          <thead className="bg-gray-50 text-left text-xs font-semibold uppercase tracking-wide text-gray-500">
            <tr>
              <th className="px-4 py-3">Publisher</th>
              <th className="px-4 py-3">Status</th>
              <th className="px-4 py-3 text-right">On hold</th>
              <th className="px-4 py-3 text-right">From earnings</th>
              <th className="px-4 py-3 text-right">From wallet</th>
              <th className="px-4 py-3 text-right">Earnings balance</th>
              <th className="px-4 py-3">Since</th>
              <th className="px-4 py-3">Return date</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-gray-100">
            {deposits.map((d) => (
              <tr key={d._id} onClick={() => open(d)} className="cursor-pointer hover:bg-gray-50">
                <td className="px-4 py-3">
                  <p className="font-medium text-gray-900">{personName(d.user)}</p>
                  <p className="text-xs text-gray-500">{d.user?.email || ''}</p>
                </td>
                <td className="px-4 py-3">
                  <span className={`px-2 py-0.5 rounded-full text-xs font-semibold ${STATUS_META[d.status].className}`}>
                    {STATUS_META[d.status].label}
                  </span>
                  {d.user?.isSuspended && (
                    <span className="ml-1.5 px-2 py-0.5 rounded-full bg-red-100 text-red-700 text-xs font-semibold">Suspended</span>
                  )}
                </td>
                <td className="px-4 py-3 text-right font-semibold text-gray-900">{usd(d.amount)}</td>
                <td className="px-4 py-3 text-right text-gray-600">{usd(d.fromEarnings)}</td>
                <td className="px-4 py-3 text-right text-gray-600">{usd(d.fromWallet)}</td>
                <td className={`px-4 py-3 text-right ${d.earningsBalance < 0 ? 'font-semibold text-red-600' : 'text-gray-600'}`}>
                  {usd(d.earningsBalance)}
                </td>
                <td className="px-4 py-3 text-gray-600">{formatDay(d.activatedAt)}</td>
                <td className="px-4 py-3 text-gray-600">
                  {d.status === 'release_requested' ? formatDay(d.releaseAfter) : d.status === 'released' ? formatDay(d.releasedAt) : ''}
                </td>
              </tr>
            ))}
            {!loading && deposits.length === 0 && (
              <tr>
                <td colSpan={8} className="px-4 py-12 text-center text-gray-500">
                  No deposits in this view.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      {pages > 1 && (
        <div className="mt-4 flex items-center justify-between text-sm text-gray-600">
          <span>
            Page {page} of {pages} · {total} deposits
          </span>
          <div className="flex gap-2">
            <button
              disabled={page <= 1}
              onClick={() => setPage((p) => p - 1)}
              className="px-3 py-1.5 rounded-lg border border-gray-200 bg-white disabled:opacity-40"
            >
              Previous
            </button>
            <button
              disabled={page >= pages}
              onClick={() => setPage((p) => p + 1)}
              className="px-3 py-1.5 rounded-lg border border-gray-200 bg-white disabled:opacity-40"
            >
              Next
            </button>
          </div>
        </div>
      )}

      {selected && (
        <div className="fixed inset-0 z-50 flex justify-end bg-black bg-opacity-40" onClick={close}>
          <div
            className="h-full w-full max-w-lg overflow-y-auto bg-white shadow-xl"
            onClick={(e) => e.stopPropagation()}
            data-testid="verified-publisher-drawer"
          >
            <div className="flex items-start justify-between border-b border-gray-200 px-6 py-4">
              <div className="min-w-0">
                <h3 className="text-lg font-semibold text-gray-900 truncate">{personName(selected.user)}</h3>
                <p className="text-xs text-gray-500 truncate">{selected.user?.email || ''}</p>
                <Link
                  href={`/users/${selected.userId}`}
                  target="_blank"
                  className="mt-1 inline-flex items-center gap-1 text-xs font-medium text-blue-600 hover:underline"
                >
                  Open user <ExternalLink className="w-3 h-3" />
                </Link>
              </div>
              <button onClick={close} className="p-1.5 text-gray-400 hover:text-gray-600 hover:bg-gray-100 rounded-lg">
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="px-6 py-5 space-y-5">
              {detailLoading && !live ? (
                <p className="text-sm text-gray-500">Loading...</p>
              ) : live ? (
                <>
                  <div className="grid grid-cols-2 gap-3">
                    {[
                      { label: 'Tick', value: live.verified ? 'Active' : 'Off' },
                      { label: 'Deposit on hold', value: `${usd(live.heldAmount)} of ${usd(live.requiredAmount)}` },
                      { label: 'Earnings balance', value: usd(live.earningsBalance), bad: live.earningsBalance < 0 },
                      { label: 'Wallet available', value: usd(live.walletSpendable) },
                      { label: 'Orders in progress', value: String(live.inProgressOrders) },
                      { label: 'Open disputes', value: String(live.openDisputes), bad: live.openDisputes > 0 },
                    ].map((item) => (
                      <div key={item.label} className="rounded-lg border border-gray-200 p-3">
                        <p className="text-xs text-gray-500">{item.label}</p>
                        <p className={`mt-0.5 text-sm font-semibold ${item.bad ? 'text-red-600' : 'text-gray-900'}`}>{item.value}</p>
                      </div>
                    ))}
                  </div>

                  {held && !action && (
                    <div className="flex flex-wrap gap-2">
                      <button
                        onClick={() => startAction('release')}
                        className="px-3 py-2 rounded-lg border border-gray-300 bg-white text-sm font-medium text-gray-800 hover:bg-gray-50"
                      >
                        Return deposit now
                      </button>
                      <button
                        onClick={() => startAction('apply')}
                        disabled={owed <= 0}
                        title={owed <= 0 ? 'Only possible while the earnings balance is negative' : undefined}
                        className="px-3 py-2 rounded-lg bg-rose-600 text-sm font-medium text-white hover:bg-rose-700 disabled:opacity-40 disabled:cursor-not-allowed"
                      >
                        Use deposit for negative balance
                      </button>
                    </div>
                  )}

                  {action && (
                    <div className="rounded-lg border border-gray-200 bg-gray-50 p-4 space-y-3">
                      <p className="text-sm font-semibold text-gray-900">
                        {action === 'release' ? 'Return the deposit now' : 'Use the deposit for the negative balance'}
                      </p>
                      <p className="text-xs text-gray-600">
                        {action === 'release'
                          ? 'Skips the waiting period. The tick is removed, each part goes back to where it came from, and a negative earnings balance is settled first.'
                          : `Moves money from the deposit onto the earnings balance (currently ${usd(live.earningsBalance)}). The tick pauses until the publisher tops the deposit up again.`}
                      </p>
                      {action === 'release' && (live.inProgressOrders > 0 || live.openDisputes > 0) && (
                        <p className="flex items-start gap-2 rounded-md border border-amber-200 bg-amber-50 p-2 text-xs text-amber-800">
                          <AlertTriangle className="w-4 h-4 flex-shrink-0" />
                          This publisher has {live.inProgressOrders} order(s) in progress and {live.openDisputes} open dispute(s). Returning
                          the deposit now leaves nothing to cover them.
                        </p>
                      )}
                      {action === 'apply' && (
                        <div>
                          <label className="block text-xs font-medium text-gray-700 mb-1">Amount (USD)</label>
                          <input
                            type="number"
                            min="0.01"
                            step="0.01"
                            max={Math.min(owed, live.heldAmount)}
                            value={amount}
                            onChange={(e) => setAmount(e.target.value)}
                            className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500"
                          />
                          <p className="mt-1 text-xs text-gray-500">At most {usd(Math.min(owed, live.heldAmount))}.</p>
                        </div>
                      )}
                      <div>
                        <label className="block text-xs font-medium text-gray-700 mb-1">Reason (kept in the history)</label>
                        <textarea
                          rows={2}
                          value={reason}
                          onChange={(e) => setReason(e.target.value)}
                          className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500"
                        />
                      </div>
                      {actionError && <p className="text-xs text-red-600">{actionError}</p>}
                      <div className="flex justify-end gap-2">
                        <button
                          onClick={() => setAction(null)}
                          className="px-3 py-2 rounded-lg border border-gray-300 bg-white text-sm font-medium text-gray-700 hover:bg-gray-50"
                        >
                          Cancel
                        </button>
                        <button
                          onClick={submit}
                          disabled={busy || reason.trim().length < 5 || (action === 'apply' && !(Number(amount) > 0))}
                          className="px-3 py-2 rounded-lg bg-blue-600 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-40"
                        >
                          {busy ? 'Working...' : 'Confirm'}
                        </button>
                      </div>
                    </div>
                  )}

                  <div>
                    <p className="text-xs font-semibold uppercase tracking-wide text-gray-400 mb-2">History</p>
                    {events.length === 0 ? (
                      <p className="text-sm text-gray-500">No events.</p>
                    ) : (
                      <ul className="space-y-2">
                        {events.map((ev) => (
                          <li key={ev.id} className="rounded-lg border border-gray-200 p-3">
                            <div className="flex items-center justify-between gap-3">
                              <span className="text-sm font-medium text-gray-900">{EVENT_LABELS[ev.type] || ev.type}</span>
                              {Number(ev.amount) > 0 && <span className="text-sm font-semibold text-gray-900">{usd(ev.amount)}</span>}
                            </div>
                            <p className="mt-0.5 text-xs text-gray-500">
                              {formatWhen(ev.createdAt)}
                              {ev.actor ? ` · ${ev.actor}` : ''}
                            </p>
                            {typeof ev.detail?.reason === 'string' && (
                              <p className="mt-1 text-xs text-gray-700">Reason: {ev.detail.reason}</p>
                            )}
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                </>
              ) : (
                <p className="text-sm text-red-600">Could not load this publisher.</p>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
