'use client';

import React, { useCallback, useEffect, useState } from 'react';
import {
  X,
  Scale,
  HandCoins,
  MinusCircle,
  Undo2,
  Loader2,
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ExternalLink,
} from 'lucide-react';

// Publisher ledger: one publisher's balance, open payouts and full statement,
// with the three admin actions that move publisher money outside an order:
//   Record repayment  the publisher paid back money they owed (PayPal or Stripe
//                     invoice, bank transfer). Never more than what is owed.
//   Recover earnings  take back the earnings of a delivered order whose link or
//                     post no longer stands. Never more than they hold from it.
//   Reverse           undo one repayment or recovery entered by mistake.
//   Give back         return a platform fee that was charged for a refunded
//                     order (the same action as Reverse, on a fee row).
// Reads and writes /api/balance/publisher-ledger (super admins only).

type Entry = {
  id: string;
  date: string | null;
  type: string;
  typeLabel: string;
  description: string;
  amount: number;
  balanceAfter: number;
  orderNumber: string | null;
  reference: string | null;
  method: string | null;
  reasonLabel: string | null;
  publicNote: string | null;
  internalNote: string | null;
  recordedBy: string | null;
  reversedAt: string | null;
  reversedBy: string | null;
  reversalReason: string | null;
  reversible: boolean;
  // A platform fee charged for a refunded order (it can be given back).
  feeCharge?: boolean;
};

type LedgerUser = {
  _id: string;
  email: string;
  fullName: string | null;
  isSuspended: boolean;
  suspensionReason: string | null;
};

type Summary = {
  balance: number;
  owed: number;
  totalEarned: number;
  totalWithdrawn: number;
  totalFees: number;
};

type OpenPayout = { amount: number; method: string; status: string; createdAt: string | null };

type LedgerPayload = {
  user: LedgerUser;
  summary: Summary;
  openPayouts: OpenPayout[];
  entries: Entry[];
};

type OrderPreview = {
  orderNumber: string;
  status: string;
  serviceType: string;
  domainName: string | null;
  publisherEarnings: number;
  completedAt: string | null;
  publishedUrl: string | null;
  recoverable: number;
  heldForDispute?: number;
};

export type LedgerAction = 'repayment' | 'recovery';

const REPAYMENT_METHODS = [
  { value: 'paypal', label: 'PayPal' },
  { value: 'bank_transfer', label: 'Bank transfer' },
  { value: 'stripe', label: 'Card (Stripe invoice)' },
  { value: 'crypto', label: 'Crypto' },
  { value: 'other', label: 'Other' },
];

const RECOVERY_REASONS = [
  { value: 'link_removed', label: 'Link removed from the post' },
  { value: 'post_removed', label: 'Post deleted or unpublished' },
  { value: 'link_changed', label: 'Link changed after delivery (nofollow, address or anchor)' },
  { value: 'page_unavailable', label: 'Page no longer available' },
  { value: 'other', label: 'Other reason' },
];

const PAYOUT_METHOD_LABELS: Record<string, string> = {
  paypal: 'PayPal',
  bank_transfer: 'bank transfer',
  crypto: 'crypto',
  payoneer: 'Payoneer',
};

const TYPE_TONE: Record<string, string> = {
  earning: 'bg-green-100 text-green-800',
  payout: 'bg-blue-100 text-blue-800',
  fee: 'bg-gray-100 text-gray-700',
  refund: 'bg-green-100 text-green-800',
  adjustment: 'bg-gray-100 text-gray-700',
  chargeback: 'bg-amber-100 text-amber-800',
  repayment: 'bg-emerald-100 text-emerald-800',
  recovery: 'bg-red-100 text-red-800',
};

const newRequestId = () =>
  typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID()
    : `req-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;

const usd = (n: number) => `${n < 0 ? '-' : ''}$${Math.abs(n).toFixed(2)}`;

const fmtDate = (iso: string | null) => {
  if (!iso) return '';
  const d = new Date(iso);
  return Number.isNaN(d.getTime())
    ? ''
    : d.toLocaleString('en-US', { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' });
};

// Positive, at most 2 decimals.
const parseAmount = (value: string): number | null => {
  const n = Number(value);
  if (!value.trim() || !Number.isFinite(n) || n <= 0) return null;
  if (Math.abs(Math.round(n * 100) / 100 - n) > 1e-9) return null;
  return n;
};

const inputClass =
  'w-full px-3 py-2 text-sm border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-blue-500 outline-none';

function StyledSelect({
  value,
  onChange,
  options,
}: {
  value: string;
  onChange: (value: string) => void;
  options: { value: string; label: string }[];
}) {
  return (
    <div className="relative">
      <select
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className="appearance-none w-full pl-3 pr-9 py-2 text-sm border border-gray-300 rounded-lg bg-white focus:ring-2 focus:ring-blue-500 focus:border-blue-500 outline-none cursor-pointer"
      >
        {options.map((o) => (
          <option key={o.value} value={o.value}>{o.label}</option>
        ))}
      </select>
      <ChevronDown className="w-4 h-4 text-gray-400 absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none" />
    </div>
  );
}

function Checkbox({
  checked,
  onChange,
  label,
  hint,
}: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  label: string;
  hint?: string;
}) {
  return (
    <label className="flex items-start gap-2.5 cursor-pointer select-none">
      <input
        type="checkbox"
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
        className="mt-0.5 h-4 w-4 rounded border-gray-300 text-blue-600 focus:ring-blue-500"
      />
      <span className="text-sm text-gray-700">
        {label}
        {hint && <span className="block text-xs text-gray-500 mt-0.5">{hint}</span>}
      </span>
    </label>
  );
}

function FormShell({
  title,
  subtitle,
  onClose,
  busy,
  children,
}: {
  title: string;
  subtitle: string;
  onClose: () => void;
  busy: boolean;
  children: React.ReactNode;
}) {
  return (
    <div className="fixed inset-0 z-[60] bg-black bg-opacity-50 flex items-center justify-center p-4">
      <div className="bg-white rounded-xl shadow-xl w-full max-w-lg max-h-[92vh] overflow-y-auto">
        <div className="flex items-start justify-between gap-3 px-6 py-4 border-b border-gray-200">
          <div>
            <h3 className="text-lg font-semibold text-gray-900">{title}</h3>
            <p className="text-xs text-gray-500 mt-0.5">{subtitle}</p>
          </div>
          <button
            onClick={onClose}
            disabled={busy}
            className="p-1.5 text-gray-400 hover:text-gray-600 hover:bg-gray-100 rounded-lg disabled:opacity-50"
            aria-label="Close"
          >
            <X className="w-5 h-5" />
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}

function ResultPanel({ lines, onDone }: { lines: string[]; onDone: () => void }) {
  return (
    <div className="px-6 py-6">
      <div className="flex items-start gap-3 p-4 rounded-lg bg-green-50 border border-green-200">
        <CheckCircle2 className="w-5 h-5 text-green-600 mt-0.5 shrink-0" />
        <div className="text-sm text-green-800 space-y-1">
          {lines.map((line, i) => (
            <p key={i} className={i === 0 ? 'font-semibold' : ''}>{line}</p>
          ))}
        </div>
      </div>
      <div className="flex justify-end mt-5">
        <button onClick={onDone} className="px-4 py-2 text-sm font-medium text-white bg-blue-600 hover:bg-blue-700 rounded-lg">
          Done
        </button>
      </div>
    </div>
  );
}

async function postLedger(body: Record<string, unknown>) {
  const res = await fetch('/api/balance/publisher-ledger', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.success) throw new Error(data.error || 'The change could not be saved.');
  return data;
}

function RepaymentForm({
  user,
  summary,
  onClose,
  onSaved,
}: {
  user: LedgerUser;
  summary: Summary;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [requestId] = useState(newRequestId);
  const [amount, setAmount] = useState(summary.owed > 0 ? summary.owed.toFixed(2) : '');
  const [method, setMethod] = useState('paypal');
  const [reference, setReference] = useState('');
  const [note, setNote] = useState('');
  const [liftSuspension, setLiftSuspension] = useState(user.isSuspended);
  const [notify, setNotify] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState<string[] | null>(null);

  const value = parseAmount(amount);
  const tooMuch = value !== null && value > summary.owed + 1e-9;
  const after = value !== null ? Math.round((summary.balance + value) * 100) / 100 : null;
  const canSubmit = !busy && summary.owed > 0 && value !== null && !tooMuch;

  const submit = async () => {
    if (!canSubmit || value === null) return;
    setBusy(true);
    setError('');
    try {
      const data = await postLedger({
        action: 'repayment',
        userId: user._id,
        requestId,
        amount: value,
        method,
        reference,
        note,
        liftSuspension,
        notify,
      });
      const r = data.result || {};
      setResult([
        r.alreadyApplied ? 'Already recorded (not added twice)' : 'Repayment recorded',
        `${usd(Number(r.amount))} added to ${user.email}. Balance ${usd(Number(r.balanceBefore))} → ${usd(Number(r.balanceAfter))}.`,
        r.unsuspended ? 'The suspension was lifted.' : '',
        notify ? (data.emailed ? 'A receipt was emailed to the publisher.' : 'The receipt email was not sent (turned off by the publisher or a mail error).') : 'No email was sent. The publisher sees it in Account activity and the bell.',
      ].filter(Boolean));
      onSaved();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'The change could not be saved.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <FormShell
      title="Record repayment"
      subtitle="Money the publisher paid back to Linkwatcher outside the platform. It goes onto their publisher balance."
      onClose={onClose}
      busy={busy}
    >
      {result ? (
        <ResultPanel lines={result} onDone={onClose} />
      ) : (
        <>
          <div className="px-6 py-5 space-y-4">
            <div className="p-3 rounded-lg bg-gray-50 border border-gray-200 text-sm text-gray-700">
              <span className="font-medium text-gray-900">{user.fullName || user.email}</span> owes{' '}
              <span className="font-semibold text-red-600">{usd(summary.owed)}</span> (balance {usd(summary.balance)}).
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1.5">Amount received (USD)</label>
                <input type="number" step="0.01" min="0.01" value={amount} onChange={(e) => setAmount(e.target.value)} className={inputClass} />
                {amount && value === null && <p className="text-xs text-red-600 mt-1">Enter a positive amount with up to 2 decimals.</p>}
                {tooMuch && <p className="text-xs text-red-600 mt-1">More than they owe ({usd(summary.owed)}).</p>}
              </div>
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1.5">Received via</label>
                <StyledSelect value={method} onChange={setMethod} options={REPAYMENT_METHODS} />
              </div>
            </div>
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1.5">
                Payment reference <span className="text-gray-400 font-normal">(shown to the publisher)</span>
              </label>
              <input
                type="text"
                value={reference}
                onChange={(e) => setReference(e.target.value)}
                maxLength={200}
                placeholder="PayPal transaction id / invoice number"
                className={inputClass}
              />
            </div>
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1.5">
                Internal note <span className="text-gray-400 font-normal">(admin only)</span>
              </label>
              <textarea
                value={note}
                onChange={(e) => setNote(e.target.value)}
                rows={2}
                maxLength={1000}
                placeholder="e.g. Repaid the duplicate June payout, invoice sent 15 Dec"
                className={`${inputClass} resize-none`}
              />
            </div>
            <div className="space-y-2.5">
              {user.isSuspended && (
                <Checkbox
                  checked={liftSuspension}
                  onChange={setLiftSuspension}
                  label="Lift the suspension when the balance is back at zero"
                  hint={user.suspensionReason ? `Suspended: ${user.suspensionReason}` : undefined}
                />
              )}
              <Checkbox checked={notify} onChange={setNotify} label="Email the publisher a receipt" />
            </div>
            {canSubmit && after !== null && (
              <div className="p-3 rounded-lg bg-amber-50 border border-amber-200 text-xs text-amber-800">
                Record <span className="font-semibold">{usd(value as number)}</span> received from{' '}
                <span className="font-semibold">{user.email}</span>. Balance {usd(summary.balance)} → <span className="font-semibold">{usd(after)}</span>.
                {liftSuspension && user.isSuspended && after >= 0 ? ' The suspension will be lifted.' : ''}
                {liftSuspension && user.isSuspended && after < 0 ? ' The suspension stays: they still owe money after this.' : ''}
              </div>
            )}
            {error && <p className="text-sm text-red-600">{error}</p>}
          </div>
          <div className="flex items-center justify-end gap-3 px-6 py-4 border-t border-gray-200">
            <button onClick={onClose} disabled={busy} className="px-4 py-2 text-sm font-medium text-gray-700 bg-white border border-gray-300 hover:bg-gray-50 rounded-lg disabled:opacity-50">
              Cancel
            </button>
            <button
              onClick={submit}
              disabled={!canSubmit}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-sm font-medium text-white bg-blue-600 hover:bg-blue-700 rounded-lg disabled:opacity-50"
            >
              {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <HandCoins className="w-4 h-4" />}
              {busy ? 'Saving...' : 'Record repayment'}
            </button>
          </div>
        </>
      )}
    </FormShell>
  );
}

function RecoveryForm({
  user,
  summary,
  onClose,
  onSaved,
}: {
  user: LedgerUser;
  summary: Summary;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [requestId] = useState(newRequestId);
  const [orderNumber, setOrderNumber] = useState('');
  const [order, setOrder] = useState<OrderPreview | null>(null);
  const [orderLoading, setOrderLoading] = useState(false);
  const [orderError, setOrderError] = useState('');
  const [amount, setAmount] = useState('');
  const [reason, setReason] = useState('link_removed');
  const [publicNote, setPublicNote] = useState('');
  const [internalNote, setInternalNote] = useState('');
  const [suspend, setSuspend] = useState(false);
  const [suspensionReason, setSuspensionReason] = useState('');
  const [notify, setNotify] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState<string[] | null>(null);

  const lookupOrder = async () => {
    const number = orderNumber.trim().toUpperCase();
    setOrder(null);
    setOrderError('');
    if (!number) return;
    setOrderLoading(true);
    try {
      const res = await fetch(`/api/balance/publisher-ledger?q=${encodeURIComponent(user._id)}&order=${encodeURIComponent(number)}`);
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.success) throw new Error(data.error || 'Could not check that order.');
      setOrder(data.order);
      if (data.order.recoverable > 0) setAmount(data.order.recoverable.toFixed(2));
    } catch (e) {
      setOrderError(e instanceof Error ? e.message : 'Could not check that order.');
    } finally {
      setOrderLoading(false);
    }
  };

  const isOther = reason === 'other';
  const value = parseAmount(amount);
  const typedOrder = orderNumber.trim().length > 0;
  const orderReady = order !== null && order.orderNumber === orderNumber.trim().toUpperCase();
  const tooMuch = orderReady && value !== null && value > (order as OrderPreview).recoverable + 1e-9;
  // On a disputed order the hold already left the balance: that part moves nothing now.
  const fromHold = orderReady && value !== null ? Math.min(value, (order as OrderPreview).heldForDispute || 0) : 0;
  const after = value !== null ? Math.round((summary.balance - value + fromHold) * 100) / 100 : null;
  const orderOk = isOther ? !typedOrder || (orderReady && (order as OrderPreview).recoverable > 0) : orderReady && (order as OrderPreview).recoverable > 0;
  const canSubmit = !busy && value !== null && !tooMuch && orderOk && (!isOther || publicNote.trim().length > 0);
  const willBeNegative = after !== null && after < 0;

  const submit = async () => {
    if (!canSubmit || value === null) return;
    setBusy(true);
    setError('');
    try {
      const data = await postLedger({
        action: 'recovery',
        userId: user._id,
        requestId,
        amount: value,
        reason,
        orderNumber: typedOrder ? orderNumber.trim().toUpperCase() : '',
        publicNote,
        internalNote,
        suspend: suspend && willBeNegative && !user.isSuspended,
        suspensionReason,
        notify,
      });
      const r = data.result || {};
      setResult([
        r.alreadyApplied ? 'Already recorded (not taken twice)' : 'Earnings recovered',
        `${usd(Number(r.amount))} taken from ${user.email}${r.orderNumber ? ` for order ${r.orderNumber}` : ''}. Balance ${usd(Number(r.balanceBefore))} → ${usd(Number(r.balanceAfter))}.`,
        Number(r.fromDisputeHold) > 0
          ? `${usd(Number(r.fromDisputeHold))} of it was already held for the dispute, so it is now a recovery instead of a hold. The order is still disputed and the buyer was not refunded.`
          : '',
        r.suspended ? 'The account is suspended until the amount is repaid.' : '',
        notify ? (data.emailed ? 'The publisher was emailed.' : 'The email was not sent (turned off by the publisher or a mail error).') : 'No email was sent.',
        'The publisher sees the entry in Account activity and gets a bell notification.',
      ].filter(Boolean));
      onSaved();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'The change could not be saved.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <FormShell
      title="Recover earnings"
      subtitle="Take back earnings of a delivered order whose link or post no longer stands. The balance may go below zero."
      onClose={onClose}
      busy={busy}
    >
      {result ? (
        <ResultPanel lines={result} onDone={onClose} />
      ) : (
        <>
          <div className="px-6 py-5 space-y-4">
            <div className="p-3 rounded-lg bg-blue-50 border border-blue-200 text-xs text-blue-900">
              If the buyer should get a full refund, open a dispute on the order and settle it as refunded instead: that refunds the
              buyer and recovers from the publisher in one step. Use this for partial recoveries or when the buyer was compensated
              another way.
            </div>
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1.5">Reason</label>
              <StyledSelect value={reason} onChange={setReason} options={RECOVERY_REASONS} />
            </div>
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1.5">
                Order number {isOther && <span className="text-gray-400 font-normal">(optional)</span>}
              </label>
              <div className="flex gap-2">
                <input
                  type="text"
                  value={orderNumber}
                  onChange={(e) => {
                    setOrderNumber(e.target.value);
                    setOrder(null);
                    setOrderError('');
                  }}
                  onBlur={() => {
                    if (orderNumber.trim() && !orderReady) lookupOrder();
                  }}
                  placeholder="MP-20261119-001466"
                  className={inputClass}
                />
                <button
                  type="button"
                  onClick={lookupOrder}
                  disabled={!typedOrder || orderLoading}
                  className="shrink-0 px-3 py-2 text-sm font-medium text-gray-700 bg-white border border-gray-300 hover:bg-gray-50 rounded-lg disabled:opacity-50"
                >
                  {orderLoading ? <Loader2 className="w-4 h-4 animate-spin" /> : 'Check'}
                </button>
              </div>
              {orderError && <p className="text-xs text-red-600 mt-1.5">{orderError}</p>}
              {orderReady && order && (
                <div className="mt-2 p-3 rounded-lg bg-gray-50 border border-gray-200 text-xs text-gray-700 space-y-1">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-semibold text-gray-900">{order.orderNumber}{order.domainName ? ` · ${order.domainName}` : ''}</span>
                    <span className="px-2 py-0.5 rounded-full bg-white border border-gray-200 capitalize">{order.status.replace(/_/g, ' ')}</span>
                  </div>
                  <p>
                    Earned {usd(order.publisherEarnings)}{order.completedAt ? ` · completed ${fmtDate(order.completedAt)}` : ''}.{' '}
                    <span className={order.recoverable > 0 ? 'font-semibold text-gray-900' : 'font-semibold text-red-600'}>
                      Can still be recovered: {usd(order.recoverable)}
                    </span>
                  </p>
                  {order.publishedUrl && (
                    <a href={order.publishedUrl} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-blue-600 hover:underline break-all">
                      <ExternalLink className="w-3 h-3 shrink-0" /> {order.publishedUrl}
                    </a>
                  )}
                  {(order.heldForDispute || 0) > 0 && (
                    <p className="text-amber-700">
                      {usd(order.heldForDispute || 0)} is already off their balance as a dispute hold. Recovering it turns the hold into a
                      recovery: nothing is taken twice, the buyer is not refunded and the order stays disputed. Settling the dispute later
                      will not give the recovered amount back.
                    </p>
                  )}
                  {order.recoverable <= 0 && (
                    <p className="text-red-600">Nothing left to recover: the earnings were never credited or were already recovered.</p>
                  )}
                </div>
              )}
            </div>
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1.5">Amount to recover (USD)</label>
              <div className="flex gap-2">
                <input type="number" step="0.01" min="0.01" value={amount} onChange={(e) => setAmount(e.target.value)} className={inputClass} />
                {orderReady && order && order.recoverable > 0 && (
                  <button
                    type="button"
                    onClick={() => setAmount(order.recoverable.toFixed(2))}
                    className="shrink-0 px-3 py-2 text-sm font-medium text-gray-700 bg-white border border-gray-300 hover:bg-gray-50 rounded-lg"
                  >
                    All {usd(order.recoverable)}
                  </button>
                )}
              </div>
              {amount && value === null && <p className="text-xs text-red-600 mt-1">Enter a positive amount with up to 2 decimals.</p>}
              {tooMuch && order && <p className="text-xs text-red-600 mt-1">More than they still hold from this order ({usd(order.recoverable)}).</p>}
            </div>
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1.5">
                Note to the publisher <span className="text-gray-400 font-normal">({isOther ? 'required' : 'optional'}, shown in their activity and email)</span>
              </label>
              <textarea
                value={publicNote}
                onChange={(e) => setPublicNote(e.target.value)}
                rows={2}
                maxLength={500}
                placeholder="e.g. The link was removed on 12 Dec; the post is live without it."
                className={`${inputClass} resize-none`}
              />
            </div>
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1.5">
                Internal note <span className="text-gray-400 font-normal">(admin only)</span>
              </label>
              <textarea
                value={internalNote}
                onChange={(e) => setInternalNote(e.target.value)}
                rows={2}
                maxLength={1000}
                placeholder="e.g. Buyer reported it on 13 Dec, replacement placed with another publisher"
                className={`${inputClass} resize-none`}
              />
            </div>
            <div className="space-y-2.5">
              {willBeNegative && !user.isSuspended && (
                <Checkbox
                  checked={suspend}
                  onChange={setSuspend}
                  label="Suspend the account until the amount is repaid"
                  hint="Leave this off to keep the account active while they pay the invoice. Payouts stay closed until the balance is above zero."
                />
              )}
              {suspend && willBeNegative && !user.isSuspended && (
                <textarea
                  value={suspensionReason}
                  onChange={(e) => setSuspensionReason(e.target.value)}
                  rows={2}
                  maxLength={1000}
                  placeholder="Suspension reason shown to the publisher (empty = the standard negative balance text with the amount)"
                  className={`${inputClass} resize-none`}
                />
              )}
              <Checkbox checked={notify} onChange={setNotify} label="Email the publisher" hint="A bell notification is always created." />
            </div>
            {canSubmit && after !== null && (
              <div className="p-3 rounded-lg bg-amber-50 border border-amber-200 text-xs text-amber-800">
                Recover <span className="font-semibold">{usd(value as number)}</span> from <span className="font-semibold">{user.email}</span>
                {typedOrder ? ` for order ${orderNumber.trim().toUpperCase()}` : ''}. Balance {usd(summary.balance)} →{' '}
                <span className="font-semibold">{usd(after)}</span>{after < 0 ? `: they will owe ${usd(-after)}` : ''}.
              </div>
            )}
            {error && <p className="text-sm text-red-600">{error}</p>}
          </div>
          <div className="flex items-center justify-end gap-3 px-6 py-4 border-t border-gray-200">
            <button onClick={onClose} disabled={busy} className="px-4 py-2 text-sm font-medium text-gray-700 bg-white border border-gray-300 hover:bg-gray-50 rounded-lg disabled:opacity-50">
              Cancel
            </button>
            <button
              onClick={submit}
              disabled={!canSubmit}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-sm font-medium text-white bg-red-600 hover:bg-red-700 rounded-lg disabled:opacity-50"
            >
              {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <MinusCircle className="w-4 h-4" />}
              {busy ? 'Saving...' : 'Recover earnings'}
            </button>
          </div>
        </>
      )}
    </FormShell>
  );
}

function ReverseForm({
  user,
  summary,
  entry,
  onClose,
  onSaved,
}: {
  user: LedgerUser;
  summary: Summary;
  entry: Entry;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [requestId] = useState(newRequestId);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState<string[] | null>(null);
  const after = Math.round((summary.balance - entry.amount) * 100) / 100;
  // A fee row is given back, a repayment or a recovery is reversed: the same
  // database action, worded for what the admin is looking at.
  const isFee = !!entry.feeCharge;
  const what = isFee ? 'platform fee' : entry.type === 'recovery' ? 'recovery' : 'repayment';
  const actionLabel = isFee ? 'Give back platform fee' : `Reverse ${what}`;

  const submit = async () => {
    if (busy || !reason.trim()) return;
    setBusy(true);
    setError('');
    try {
      const data = await postLedger({ action: 'reverse', userId: user._id, requestId, entryId: entry.id, reason });
      const r = data.result || {};
      setResult([
        r.alreadyApplied
          ? (isFee ? 'Already given back' : 'Already reversed')
          : (isFee ? 'The platform fee was returned to the publisher' : `The ${what} was reversed`),
        `Balance ${usd(Number(r.balanceBefore))} → ${usd(Number(r.balanceAfter))}. A correction line was added to the statement.`,
        isFee
          ? 'The publisher sees the correction with your reason under Account activity and gets a notification in the app.'
          : 'Suspensions are not changed here: lift or set one on the user page if needed.',
      ]);
      onSaved();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'The change could not be saved.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <FormShell
      title={actionLabel}
      subtitle={isFee
        ? 'Return a platform fee that was charged for a refunded order by mistake. This adds a correction line; nothing is deleted.'
        : 'Undo an entry that was recorded by mistake. This adds a correction line; nothing is deleted.'}
      onClose={onClose}
      busy={busy}
    >
      {result ? (
        <ResultPanel lines={result} onDone={onClose} />
      ) : (
        <>
          <div className="px-6 py-5 space-y-4">
            <div className="p-3 rounded-lg bg-gray-50 border border-gray-200 text-sm text-gray-700">
              {entry.typeLabel} of <span className="font-semibold">{usd(Math.abs(entry.amount))}</span>
              {entry.orderNumber ? ` for order ${entry.orderNumber}` : ''} on {fmtDate(entry.date)}.
              <span className="block text-xs text-gray-500 mt-1">Balance {usd(summary.balance)} → {usd(after)} after the correction.</span>
            </div>
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1.5">
                Reason <span className="text-gray-400 font-normal">(required, shown to the publisher)</span>
              </label>
              <textarea
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                rows={2}
                maxLength={500}
                placeholder={isFee
                  ? 'e.g. The refund was our decision, the publisher was not at fault.'
                  : entry.type === 'recovery' ? 'e.g. The link was restored and checked on 18 Dec.' : 'e.g. Recorded on the wrong account.'}
                className={`${inputClass} resize-none`}
              />
            </div>
            {error && <p className="text-sm text-red-600">{error}</p>}
          </div>
          <div className="flex items-center justify-end gap-3 px-6 py-4 border-t border-gray-200">
            <button onClick={onClose} disabled={busy} className="px-4 py-2 text-sm font-medium text-gray-700 bg-white border border-gray-300 hover:bg-gray-50 rounded-lg disabled:opacity-50">
              Cancel
            </button>
            <button
              onClick={submit}
              disabled={busy || !reason.trim()}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-sm font-medium text-white bg-blue-600 hover:bg-blue-700 rounded-lg disabled:opacity-50"
            >
              {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <Undo2 className="w-4 h-4" />}
              {busy ? 'Saving...' : actionLabel}
            </button>
          </div>
        </>
      )}
    </FormShell>
  );
}

export default function PublisherLedgerDrawer({
  query,
  onClose,
  onChanged,
  initialAction,
}: {
  /** Publisher email or users._id. */
  query: string;
  onClose: () => void;
  onChanged?: () => void;
  initialAction?: LedgerAction | null;
}) {
  const [data, setData] = useState<LedgerPayload | null>(null);
  const [loadError, setLoadError] = useState('');
  const [form, setForm] = useState<LedgerAction | null>(null);
  const [reverseTarget, setReverseTarget] = useState<Entry | null>(null);
  const [pendingAction, setPendingAction] = useState<LedgerAction | null>(initialAction || null);

  const load = useCallback(async () => {
    setLoadError('');
    try {
      const res = await fetch(`/api/balance/publisher-ledger?q=${encodeURIComponent(query)}`);
      const payload = await res.json().catch(() => ({}));
      if (!res.ok || !payload.success) throw new Error(payload.error || 'Could not load the publisher ledger.');
      setData(payload as LedgerPayload);
    } catch (e) {
      setLoadError(e instanceof Error ? e.message : 'Could not load the publisher ledger.');
    }
  }, [query]);

  useEffect(() => {
    setData(null);
    load();
  }, [load]);

  // Open the form the caller asked for once the publisher is loaded.
  useEffect(() => {
    if (!data || !pendingAction) return;
    if (pendingAction === 'recovery' || data.summary.owed > 0) setForm(pendingAction);
    setPendingAction(null);
  }, [data, pendingAction]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !form && !reverseTarget) onClose();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose, form, reverseTarget]);

  const saved = () => {
    load();
    onChanged?.();
  };

  const summary = data?.summary;
  const user = data?.user;

  return (
    <div className="fixed inset-0 z-50">
      <div className="absolute inset-0 bg-black bg-opacity-40" onClick={onClose} />
      <aside data-testid="publisher-ledger-drawer" className="absolute right-0 top-0 h-full w-full max-w-4xl bg-white shadow-2xl flex flex-col">
        <div className="flex items-start justify-between gap-4 px-6 py-5 border-b border-gray-200">
          <div className="min-w-0">
            <h3 className="text-xl font-bold text-gray-900 flex items-center gap-2">
              <Scale className="w-5 h-5 text-blue-600 shrink-0" />
              <span className="truncate">Publisher ledger{user ? ` · ${user.fullName || user.email}` : ''}</span>
            </h3>
            <p className="text-sm text-gray-500 mt-0.5 flex flex-wrap items-center gap-2">
              {user ? user.email : loadError ? '' : 'Loading...'}
              {user?.isSuspended && (
                <span className="inline-flex px-2 py-0.5 text-xs font-semibold rounded-full bg-red-100 text-red-800">Suspended</span>
              )}
            </p>
          </div>
          <button onClick={onClose} className="text-gray-400 hover:text-gray-600 transition" aria-label="Close">
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto px-6 py-5 space-y-5">
          {loadError ? (
            <div className="p-4 rounded-lg bg-red-50 border border-red-200 text-sm text-red-700">
              {loadError}{' '}
              <button onClick={load} className="font-medium underline">Try again</button>
            </div>
          ) : !data || !summary || !user ? (
            <div className="space-y-3 animate-pulse" aria-hidden="true">
              <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
                {Array.from({ length: 4 }).map((_, i) => <div key={i} className="h-16 rounded-lg bg-gray-100" />)}
              </div>
              {Array.from({ length: 6 }).map((_, i) => <div key={i} className="h-10 rounded bg-gray-100" />)}
            </div>
          ) : (
            <>
              <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
                {[
                  { label: 'Balance', value: usd(summary.balance), tone: summary.balance < 0 ? 'text-red-600' : 'text-gray-900', hint: summary.owed > 0 ? `Owes ${usd(summary.owed)}` : null },
                  { label: 'Total earned', value: usd(summary.totalEarned), tone: 'text-gray-900', hint: null },
                  { label: 'Paid out', value: usd(summary.totalWithdrawn), tone: 'text-gray-900', hint: null },
                  { label: 'Payout fees', value: usd(summary.totalFees), tone: 'text-gray-900', hint: null },
                ].map((tile) => (
                  <div key={tile.label} className="rounded-lg bg-gray-50 border border-gray-100 px-4 py-3">
                    <div className="text-xs text-gray-500">{tile.label}</div>
                    <div className={`text-xl font-bold ${tile.tone}`}>{tile.value}</div>
                    {tile.hint && <div className="text-xs font-medium text-red-600">{tile.hint}</div>}
                  </div>
                ))}
              </div>

              {user.isSuspended && user.suspensionReason && (
                <div className="p-3 rounded-lg bg-red-50 border border-red-200 text-xs text-red-800">
                  <span className="font-semibold">Suspended:</span> {user.suspensionReason}
                </div>
              )}

              {data.openPayouts.length > 0 && (
                <div className="flex gap-2 p-3 rounded-lg bg-amber-50 border border-amber-200 text-xs text-amber-900">
                  <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                  <div>
                    <p className="font-semibold">Open payout request{data.openPayouts.length > 1 ? 's' : ''}</p>
                    {data.openPayouts.map((p, i) => (
                      <p key={i}>
                        {usd(p.amount)} by {PAYOUT_METHOD_LABELS[p.method] || p.method} · {p.status} · requested {fmtDate(p.createdAt)}
                      </p>
                    ))}
                    <p className="mt-1">That money already left the balance. If it should not be paid, fail the payout on the Payouts page before recording a recovery.</p>
                  </div>
                </div>
              )}

              <div className="flex flex-wrap items-center gap-2">
                <button
                  onClick={() => setForm('repayment')}
                  disabled={summary.owed <= 0}
                  title={summary.owed <= 0 ? 'Nothing is owed: the balance is not below zero' : undefined}
                  className="inline-flex items-center gap-1.5 px-4 py-2 text-sm font-medium text-white bg-blue-600 hover:bg-blue-700 rounded-lg disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  <HandCoins className="w-4 h-4" /> Record repayment
                </button>
                <button
                  onClick={() => setForm('recovery')}
                  className="inline-flex items-center gap-1.5 px-4 py-2 text-sm font-medium text-red-700 bg-white border border-red-300 hover:bg-red-50 rounded-lg"
                >
                  <MinusCircle className="w-4 h-4" /> Recover earnings
                </button>
                <span className="text-xs text-gray-500">
                  The publisher sees every line below in Earnings, Account activity (without the admin notes).
                </span>
              </div>

              <div className="border border-gray-200 rounded-lg overflow-hidden">
                <div className="overflow-x-auto">
                  <table className="w-full text-sm">
                    <thead className="bg-gray-50 border-b border-gray-200">
                      <tr>
                        <th className="px-4 py-2.5 text-left font-semibold text-gray-900 whitespace-nowrap">Date (your time)</th>
                        <th className="px-4 py-2.5 text-left font-semibold text-gray-900">Entry</th>
                        <th className="px-4 py-2.5 text-right font-semibold text-gray-900">Amount</th>
                        <th className="px-4 py-2.5 text-right font-semibold text-gray-900 whitespace-nowrap">Balance after</th>
                        <th className="px-4 py-2.5" />
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-gray-100">
                      {data.entries.length === 0 ? (
                        <tr>
                          <td colSpan={5} className="px-4 py-10 text-center text-gray-500">No ledger entries yet.</td>
                        </tr>
                      ) : (
                        data.entries.map((e) => (
                          <tr key={e.id} className="align-top hover:bg-gray-50">
                            <td className="px-4 py-3 text-xs text-gray-500 whitespace-nowrap">{fmtDate(e.date)}</td>
                            <td className="px-4 py-3 min-w-[260px]">
                              <div className="flex flex-wrap items-center gap-1.5">
                                <span className={`inline-flex px-2 py-0.5 text-[11px] font-semibold rounded-full ${TYPE_TONE[e.type] || 'bg-gray-100 text-gray-700'}`}>
                                  {e.typeLabel}
                                </span>
                                {e.reversedAt && (
                                  <span className="inline-flex px-2 py-0.5 text-[11px] font-semibold rounded-full bg-gray-200 text-gray-700">{e.feeCharge ? 'Returned' : 'Reversed'}</span>
                                )}
                                {e.orderNumber && <span className="text-xs font-medium text-gray-700">{e.orderNumber}</span>}
                              </div>
                              <p className="text-xs text-gray-700 mt-1 break-words">{e.description}</p>
                              {e.publicNote && <p className="text-xs text-gray-600 mt-1">Note to publisher: {e.publicNote}</p>}
                              {e.internalNote && <p className="text-xs text-amber-700 mt-1">Internal: {e.internalNote}</p>}
                              {e.recordedBy && <p className="text-[11px] text-gray-400 mt-1">Recorded by {e.recordedBy}</p>}
                              {e.reversedAt && (
                                <p className="text-[11px] text-gray-500 mt-1">
                                  {e.feeCharge ? 'Returned' : 'Reversed'} {fmtDate(e.reversedAt)}{e.reversedBy ? ` by ${e.reversedBy}` : ''}{e.reversalReason ? `: ${e.reversalReason}` : ''}
                                </p>
                              )}
                            </td>
                            <td className={`px-4 py-3 text-right font-semibold whitespace-nowrap ${e.amount >= 0 ? 'text-green-600' : 'text-gray-900'}`}>
                              {e.amount > 0 ? '+' : ''}{usd(e.amount)}
                            </td>
                            <td className={`px-4 py-3 text-right whitespace-nowrap ${e.balanceAfter < 0 ? 'text-red-600' : 'text-gray-500'}`}>
                              {usd(e.balanceAfter)}
                            </td>
                            <td className="px-4 py-3 text-right">
                              {e.reversible && (
                                <button
                                  onClick={() => setReverseTarget(e)}
                                  className="inline-flex items-center gap-1 px-2 py-1 text-xs font-medium text-gray-600 border border-gray-300 rounded-md hover:bg-gray-100 whitespace-nowrap"
                                  title={e.feeCharge ? 'Return this fee to the publisher (adds a correction line)' : 'Undo this entry (adds a correction line)'}
                                >
                                  <Undo2 className="w-3.5 h-3.5" /> {e.feeCharge ? 'Give back' : 'Reverse'}
                                </button>
                              )}
                            </td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
            </>
          )}
        </div>
      </aside>

      {form === 'repayment' && user && summary && (
        <RepaymentForm user={user} summary={summary} onClose={() => setForm(null)} onSaved={saved} />
      )}
      {form === 'recovery' && user && summary && (
        <RecoveryForm user={user} summary={summary} onClose={() => setForm(null)} onSaved={saved} />
      )}
      {reverseTarget && user && summary && (
        <ReverseForm user={user} summary={summary} entry={reverseTarget} onClose={() => setReverseTarget(null)} onSaved={saved} />
      )}
    </div>
  );
}

/**
 * Compact card for the user page: the publisher balance at a glance and a
 * button into the ledger drawer. Hidden for non publishers and colleagues.
 */
export function PublisherLedgerCard({ userId, onChanged }: { userId: string; onChanged?: () => void }) {
  const [summary, setSummary] = useState<Summary | null>(null);
  const [openPayouts, setOpenPayouts] = useState(0);
  const [hidden, setHidden] = useState(false);
  const [open, setOpen] = useState(false);

  const load = useCallback(async () => {
    try {
      const res = await fetch(`/api/balance/publisher-ledger?q=${encodeURIComponent(userId)}&summary=1`);
      if (res.status === 401 || res.status === 404) {
        setHidden(true);
        return;
      }
      const data = await res.json();
      if (data.success) {
        setSummary(data.summary);
        setOpenPayouts((data.openPayouts || []).length);
        setHidden(false);
      }
    } catch (e) {
      console.error('Error loading publisher balance:', e);
    }
  }, [userId]);

  useEffect(() => {
    load();
  }, [load]);

  if (hidden || !summary) return null;

  return (
    <>
      <div className="bg-white rounded-xl shadow-sm p-6 border border-gray-200 mb-6">
        <div className="flex items-center justify-between flex-wrap gap-3">
          <div className="flex items-center gap-3 flex-wrap">
            <h3 className="text-lg font-bold text-gray-900 flex items-center gap-2">
              <Scale className="w-5 h-5 text-blue-600" />
              Publisher balance
            </h3>
            {summary.owed > 0 ? (
              <span className="inline-flex px-3 py-1 text-sm font-semibold rounded-full bg-red-100 text-red-800">Owes {usd(summary.owed)}</span>
            ) : (
              <span className="inline-flex px-3 py-1 text-sm font-semibold rounded-full bg-gray-100 text-gray-700">{usd(summary.balance)} available</span>
            )}
            {openPayouts > 0 && (
              <span className="inline-flex px-3 py-1 text-sm font-semibold rounded-full bg-amber-100 text-amber-800">
                {openPayouts} open payout{openPayouts > 1 ? 's' : ''}
              </span>
            )}
          </div>
          <button onClick={() => setOpen(true)} className="px-4 py-2 text-sm font-semibold rounded-lg transition bg-blue-600 text-white hover:bg-blue-700">
            Open ledger
          </button>
        </div>
        <p className="text-xs text-gray-400 mt-3">
          Earned {usd(summary.totalEarned)} · paid out {usd(summary.totalWithdrawn)} · fees {usd(summary.totalFees)}. Record a repayment, recover earnings or read the full statement in the ledger.
        </p>
      </div>
      {open && (
        <PublisherLedgerDrawer
          query={userId}
          onClose={() => setOpen(false)}
          onChanged={() => {
            load();
            onChanged?.();
          }}
        />
      )}
    </>
  );
}
