'use client';

import React, { useEffect, useState } from 'react';
import { RefreshCw, CheckCircle, XCircle, DollarSign, Eye, Copy, Check, X, FileText, ExternalLink, AlertTriangle, Send } from 'lucide-react';

interface PaymentDetails {
  paypalEmail?: string | null;
  iban?: string | null;
  bankName?: string | null;
  swiftCode?: string | null;
  accountHolderName?: string | null;
  [key: string]: any;
}

// Mirrors the publisher_payout_methods table.
interface PayoutMethod {
  _id: string;
  type: string;
  label?: string | null;
  beneficiaryType?: string | null;
  accountHolderName?: string | null;
  currency?: string | null;
  bankCountry?: string | null;
  idDocType?: string | null;
  idDocNumber?: string | null;
  dateOfBirth?: string | null;
  companyName?: string | null;
  businessRegNumber?: string | null;
  taxId?: string | null;
  salesTaxNumber?: string | null;
  iban?: string | null;
  accountNumber?: string | null;
  swiftBic?: string | null;
  routingNumber?: string | null;
  sortCode?: string | null;
  ifsc?: string | null;
  bankName?: string | null;
  branchName?: string | null;
  bankAddress?: string | null;
  accountType?: string | null;
  paypalEmail?: string | null;
  payoneerEmail?: string | null;
  cryptoCurrency?: string | null;
  cryptoNetwork?: string | null;
  cryptoAddress?: string | null;
  [key: string]: any;
}

interface BillingInfo {
  fullName?: string | null;
  address?: string | null;
  city?: string | null;
  state?: string | null;
  postalCode?: string | null;
  country?: string | null;
  taxId?: string | null;
  [key: string]: any;
}

interface ContactDetails {
  type?: string | null;
  value?: string | null;
  updatedAt?: string | null;
  [key: string]: any;
}

// One uploaded KYC document, with a short-lived signed URL.
interface KycFile {
  _id: string;
  label?: string | null;
  fileName?: string | null;
  mimeType?: string | null;
  round?: number | null;
  url?: string | null;
}

// A publisher's KYC task plus its submitted documents.
interface KycTask {
  _id: string;
  title?: string | null;
  status?: string | null;
  taskType?: string | null;
  submittedCountry?: string | null;
  submittedDocType?: string | null;
  submittedDocNumber?: string | null;
  submittedDocExpiry?: string | null; // YYYY-MM-DD printed on the identity document
  submittedAddress?: string | null;
  submittedHolderName?: string | null;
  submittedHolderRelation?: string | null;
  submittedNote?: string | null;
  submittedAt?: string | null;
  reviewNote?: string | null;
  completedAt?: string | null;
  files?: KycFile[];
}

// Set by the Airwallex automation when the admin has to look at a payout.
interface GatewayReview {
  code: string;
  title: string;
  message: string;
  details?: string[];
  manualAllowed?: boolean;
  canRetry?: boolean;
  canCancel?: boolean;
  at?: string;
}

// Statuses in which no automatic payout (Airwallex transfer or PayPal payout)
// can still reach the publisher. Mirrors gatewayIsDead() on the server.
const GATEWAY_DEAD = [
  'NOT_SENT',
  'FAILED',
  'CANCELLED', // Airwallex
  'RETURNED', 'REFUNDED', 'REVERSED', 'BLOCKED', 'BATCH_DENIED', 'BATCH_CANCELED', // PayPal
];

const gatewayName = (provider?: string | null) => (provider === 'paypal' ? 'PayPal' : 'Airwallex');
const gatewayStatusLabel = (status?: string | null) =>
  String(status || '').replace(/^BATCH_/, '').replace(/_/g, ' ').toLowerCase() || 'unknown';

interface Payout {
  _id: string;
  gatewayProvider?: string | null;
  gatewayStatus?: string | null;
  gatewayTransferId?: string | null;
  gatewayReview?: GatewayReview | null;
  gatewayData?: {
    amount?: number;
    startedBy?: string;
    startedAt?: string;
    transfer?: {
      shortReference?: string | null;
      status?: string | null;
      receiver?: string | null;
      walletCharged?: number | null;
      sourceCurrency?: string | null;
      recipientGets?: number | null;
      transferCurrency?: string | null;
      feeAmount?: number | null;
      feeCurrency?: string | null;
      feePaidBy?: string | null;
      rate?: number | null;
      airwallexUpdatedAt?: string | null;
    } | null;
  } | null;
  gatewayUpdatedAt?: string | null;
  userId: string;
  amount: number;
  status: string;
  createdAt: string;
  processedAt?: string;
  transactionId?: string;
  notes?: string;
  paymentMethod?: string | null;
  paymentDetails?: PaymentDetails | null;
  payoutMethod?: PayoutMethod | null;
  payoutFee?: number | null;
  amountReceived?: string | number | null;
  kycTasks?: KycTask[];
  disputedOrders?: string[];
  user?: {
    _id: string;
    email: string;
    fullName: string;
    billingInfo?: BillingInfo | null;
    contactDetails?: ContactDetails | null;
  };
}

export default function PayoutsPage() {
  // Payout requests state
  const [payouts, setPayouts] = useState<Payout[]>([]);
  const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState<string>('active');
  const [transactionId, setTransactionId] = useState('');
  const [notes, setNotes] = useState('');
  const [stats, setStats] = useState({
    total: 0,
    pendingCount: 0,
    pendingAmount: 0,
    completedCount: 0,
    completedAmount: 0,
    failed: 0
  });

  // Payment details modal
  const [detailsPayout, setDetailsPayout] = useState<Payout | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [rejectionReason, setRejectionReason] = useState('');
  const [actionLoading, setActionLoading] = useState<'approve' | 'complete' | 'processing' | 'reject' | 'retry' | 'sync' | 'cancel' | null>(null);
  // Result line of the last Airwallex action, shown inside the modal.
  const [actionNote, setActionNote] = useState<{ tone: 'ok' | 'warn'; text: string } | null>(null);
  // Admin ticked "the Airwallex transfer will not be paid, let me complete this manually".
  const [manualOverride, setManualOverride] = useState(false);
  // Which payment methods are sent automatically on "Start Processing"
  // (bank_transfer through Airwallex, paypal through PayPal Payouts).
  const [autoMethods, setAutoMethods] = useState<Record<string, boolean>>({});
  const isAutomatic = (payout: Payout) => Boolean(payout.paymentMethod && autoMethods[payout.paymentMethod]);

  const closeDetailsModal = () => {
    setDetailsPayout(null);
    setTransactionId('');
    setNotes('');
    setRejectionReason('');
    setActionLoading(null);
    setActionNote(null);
    setManualOverride(false);
  };

  // True while an automatic payout for this request could still be paid.
  const hasLiveTransfer = (payout: Payout) =>
    !!payout.gatewayProvider &&
    !!payout.gatewayStatus &&
    !GATEWAY_DEAD.includes(payout.gatewayStatus);

  const openDetails = (payout: Payout) => {
    setDetailsPayout(payout);
    // The Airwallex reference is filled in automatically once a transfer exists.
    setTransactionId(payout.gatewayTransferId && payout.transactionId ? payout.transactionId : '');
    setManualOverride(false);
  };

  // A pending payout that has been waiting more than 7 days is flagged "overdue".
  // This is a display-only label — the DB status stays "pending" until an admin
  // explicitly moves it to "processing". Distinct from the real "processing" status.
  const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;
  const getDisplayStatus = (payout: Payout) => {
    if (
      payout.status === 'pending' &&
      Date.now() - new Date(payout.createdAt).getTime() >= SEVEN_DAYS_MS
    ) {
      return 'overdue';
    }
    return payout.status;
  };

  const copyValue = async (key: string, value: string) => {
    // IBANs are commonly stored with spaces for readability; strip them on copy
    // so the clipboard value is paste-ready into banking forms.
    const toCopy = key === 'iban' ? value.replace(/\s+/g, '') : value;
    try {
      await navigator.clipboard.writeText(toCopy);
      setCopiedKey(key);
      setTimeout(() => setCopiedKey(null), 1500);
    } catch (e) {
      console.error('Failed to copy', e);
    }
  };

  // Human-readable label for a payout method type.
  const methodTypeLabel = (type?: string | null) => {
    switch ((type || '').toLowerCase()) {
      case 'bank':
      case 'bank_transfer':
        return 'Bank Transfer';
      case 'paypal':
        return 'PayPal';
      case 'payoneer':
        return 'Payoneer';
      case 'crypto':
        return 'Crypto (USDT)';
      default:
        return type ? type.charAt(0).toUpperCase() + type.slice(1) : 'Unknown';
    }
  };

  // Human-readable label for a KYC task type.
  const kycTaskTypeLabel = (type?: string | null) => {
    switch ((type || '').toLowerCase()) {
      case 'basic_kyc':
        return 'Basic KYC';
      case 'proof_of_address':
        return 'Proof of Address';
      case 'account_holder_id':
        return 'Payout Account Holder ID';
      case 'additional_documents':
        return 'Additional Documents';
      default:
        return type
          ? type.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase())
          : 'KYC';
    }
  };

  // Color classes for a KYC task status badge.
  const kycStatusClass = (status?: string | null) => {
    switch ((status || '').toLowerCase()) {
      case 'completed':
        return 'bg-green-100 text-green-800';
      case 'in_review':
        return 'bg-blue-100 text-blue-800';
      default:
        return 'bg-amber-100 text-amber-800';
    }
  };

  type Field = { label: string; key: string; value: string | null | undefined; copyable?: boolean };

  const CRYPTO_NETWORK_LABELS: Record<string, string> = {
    TRC20: 'Tron (TRC20)',
    BEP20: 'BNB Smart Chain (BEP20)',
    ERC20: 'Ethereum (ERC20)',
  };

  // For a crypto payout: has the linked wallet been changed or removed (by an
  // admin, on the user page) since this request was made? The request keeps
  // its own copy.
  const cryptoMethodChanged = (payout: Payout): string | null => {
    if ((payout.paymentMethod || '').toLowerCase() !== 'crypto') return null;
    const pd = payout.paymentDetails || {};
    const m = payout.payoutMethod;
    if (!m) return 'The payout method this request used no longer exists.';
    if (m.status === 'archived') return 'This wallet was removed from the account after the request was made.';
    if ((m.type || '').toLowerCase() !== 'crypto') return 'This payout method was changed to another type after the request was made.';
    if (String(m.cryptoAddress || '').trim() !== String(pd.cryptoAddress || '').trim() || String(m.cryptoNetwork || '') !== String(pd.cryptoNetwork || '')) {
      return 'The wallet address or network on this payout method was changed after the request was made.';
    }
    return null;
  };

  // Build the list of fields to show for a payout, choosing only the ones
  // relevant to the method type and hiding empties. Prefers the linked
  // publisher_payout_methods row, falling back to the legacy paymentDetails blob.
  const getMethodFields = (payout: Payout): Field[] => {
    const m = payout.payoutMethod;
    const fields: Field[] = [];

    // Crypto: a transfer cannot be reversed, so the wallet shown is ALWAYS the
    // one saved on the payout request itself (paymentDetails), never the
    // publisher's current payout method, which they can edit after requesting.
    if ((payout.paymentMethod || '').toLowerCase() === 'crypto') {
      const pd = payout.paymentDetails || {};
      const network = String(pd.cryptoNetwork || '');
      fields.push(
        { label: 'Coin', key: 'cryptoCurrency', value: pd.cryptoCurrency || 'USDT' },
        { label: 'Network', key: 'cryptoNetwork', value: CRYPTO_NETWORK_LABELS[network] || network },
        { label: 'Wallet Address (as requested)', key: 'cryptoAddress', value: pd.cryptoAddress, copyable: true },
      );
      return fields.filter((f) => f.value && String(f.value).trim() !== '');
    }

    if (m) {
      const type = (m.type || '').toLowerCase();
      const common: Field[] = [
        { label: 'Account Holder', key: 'accountHolderName', value: m.accountHolderName, copyable: true },
        { label: 'Beneficiary Type', key: 'beneficiaryType', value: m.beneficiaryType },
        { label: 'Company Name', key: 'companyName', value: m.companyName, copyable: true },
        { label: 'Currency', key: 'currency', value: m.currency },
      ];

      if (type === 'paypal') {
        fields.push({ label: 'PayPal Email', key: 'paypalEmail', value: m.paypalEmail, copyable: true });
        fields.push(...common);
      } else if (type === 'payoneer') {
        fields.push({ label: 'Payoneer Email', key: 'payoneerEmail', value: m.payoneerEmail, copyable: true });
        fields.push(...common);
      } else {
        // Treat everything else as a bank account.
        fields.push(...common);
        fields.push(
          { label: 'Bank Name', key: 'bankName', value: m.bankName, copyable: true },
          { label: 'Branch Name', key: 'branchName', value: m.branchName, copyable: true },
          { label: 'Bank Address', key: 'bankAddress', value: m.bankAddress, copyable: true },
          { label: 'Bank Country', key: 'bankCountry', value: m.bankCountry },
          { label: 'Account Type', key: 'accountType', value: m.accountType },
          { label: 'IBAN', key: 'iban', value: m.iban, copyable: true },
          { label: 'Account Number', key: 'accountNumber', value: m.accountNumber, copyable: true },
          { label: 'SWIFT / BIC', key: 'swiftBic', value: m.swiftBic, copyable: true },
          { label: 'Routing Number', key: 'routingNumber', value: m.routingNumber, copyable: true },
          { label: 'Sort Code', key: 'sortCode', value: m.sortCode, copyable: true },
          { label: 'IFSC', key: 'ifsc', value: m.ifsc, copyable: true },
        );
      }

      // Tax / identity details apply to any method type.
      fields.push(
        { label: 'Tax ID', key: 'taxId', value: m.taxId, copyable: true },
        { label: 'Sales Tax Number', key: 'salesTaxNumber', value: m.salesTaxNumber, copyable: true },
        { label: 'Business Reg. Number', key: 'businessRegNumber', value: m.businessRegNumber, copyable: true },
        { label: 'ID Document', key: 'idDoc', value: m.idDocNumber ? `${m.idDocType ? m.idDocType + ': ' : ''}${m.idDocNumber}` : null, copyable: true },
        { label: 'Date of Birth', key: 'dateOfBirth', value: m.dateOfBirth },
      );
    } else {
      // Legacy fallback: the old paymentDetails JSONB blob.
      const pd = payout.paymentDetails || {};
      fields.push(
        { label: 'PayPal Email', key: 'paypalEmail', value: pd.paypalEmail, copyable: true },
        { label: 'Account Holder', key: 'accountHolderName', value: pd.accountHolderName, copyable: true },
        { label: 'Bank Name', key: 'bankName', value: pd.bankName, copyable: true },
        { label: 'IBAN', key: 'iban', value: pd.iban, copyable: true },
        { label: 'SWIFT / BIC', key: 'swiftCode', value: pd.swiftCode, copyable: true },
      );
    }

    return fields.filter((f) => f.value && String(f.value).trim() !== '');
  };

  // Build the requesting publisher's billing info fields (generic but ordered).
  const getBillingFields = (billing?: BillingInfo | null): Field[] => {
    if (!billing) return [];
    const ordered: { label: string; key: string }[] = [
      { label: 'Full Name', key: 'fullName' },
      { label: 'Address', key: 'address' },
      { label: 'City', key: 'city' },
      { label: 'State', key: 'state' },
      { label: 'Postal Code', key: 'postalCode' },
      { label: 'Country', key: 'country' },
      { label: 'Tax ID', key: 'taxId' },
    ];
    // Keys we never want to surface in the UI.
    const hidden = new Set(['updatedAt', 'usTaxEligible']);

    const seen = new Set(ordered.map((o) => o.key));
    const fields: Field[] = ordered.map((o) => ({
      label: o.label,
      key: o.key,
      value: billing[o.key],
      copyable: true,
    }));

    // Render any unexpected keys generically so nothing is silently dropped.
    Object.keys(billing).forEach((k) => {
      if (seen.has(k) || hidden.has(k)) return;
      const label = k.replace(/([A-Z])/g, ' $1').replace(/^./, (c) => c.toUpperCase());
      fields.push({ label, key: k, value: billing[k], copyable: true });
    });

    return fields.filter((f) => f.value !== null && f.value !== undefined && String(f.value).trim() !== '');
  };

  const fetchPayouts = async (): Promise<Payout[]> => {
    setLoading(true);
    try {
      const url = filter === 'all'
        ? '/api/payouts'
        : `/api/payouts?status=${filter}`;
      const response = await fetch(url);
      const data = await response.json();
      if (data.success) {
        setPayouts(data.payouts);
        if (data.stats) {
          setStats(data.stats);
        }
        return data.payouts as Payout[];
      }
    } catch (error) {
      console.error('Error fetching payouts:', error);
    } finally {
      setLoading(false);
    }
    return [];
  };

  // Reload the list and keep the open payout in sync with what the server now says.
  const reloadAndReopen = async (payoutId: string) => {
    const list = await fetchPayouts();
    const fresh = list.find((p) => p._id === payoutId);
    if (fresh) {
      setDetailsPayout(fresh);
      if (fresh.gatewayTransferId && fresh.transactionId) setTransactionId(fresh.transactionId);
    } else {
      // It left this tab (for example it completed).
      closeDetailsModal();
    }
  };

  useEffect(() => {
    fetchPayouts();
  }, [filter]);

  // On page load, ask Airwallex for the latest state of every open automatic
  // payout (covers a missed webhook) and reload if anything moved.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch('/api/payouts/airwallex/sync', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({}),
        });
        const data = await res.json().catch(() => ({}));
        if (cancelled) return;
        setAutoMethods(data?.automatic || {});
        if (data?.changed > 0) fetchPayouts();
      } catch {
        // The list still works without it.
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const handleRefresh = () => {
    fetchPayouts();
  };

  // Start processing. For a bank payout this is the moment the Airwallex
  // transfer is created; the server decides and answers with what happened.
  // Whatever the answer (even an error or a timeout), the payout is reloaded so
  // the modal shows its real state before the admin does anything else.
  const runGatewayAction = async (
    kind: 'processing' | 'retry' | 'sync' | 'cancel',
    url: string,
    payoutId: string
  ) => {
    setActionLoading(kind);
    setActionNote(null);
    try {
      const response = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ payoutId })
      });
      const data = await response.json().catch(() => ({}));
      if (response.ok && data.success) {
        const text = data.message || data.note || 'Done';
        const tone = data.mode === 'review' || data.mode === 'unknown' ? 'warn' : 'ok';
        setActionNote({ tone, text });
      } else {
        setActionNote({ tone: 'warn', text: data.error || 'The request failed. Check the status below before retrying.' });
      }
    } catch (error) {
      console.error('Payout action failed:', error);
      setActionNote({ tone: 'warn', text: 'No answer from the server. The status below shows what actually happened.' });
    } finally {
      await reloadAndReopen(payoutId);
      setActionLoading(null);
    }
  };

  const handleMarkAsProcessing = (payoutId: string) =>
    runGatewayAction('processing', '/api/payouts/mark-processing', payoutId);
  const handleRetryAutomatic = (payoutId: string) =>
    runGatewayAction('retry', '/api/payouts/airwallex/retry', payoutId);
  const handleCheckStatus = (payoutId: string) =>
    runGatewayAction('sync', '/api/payouts/airwallex/sync', payoutId);
  const handleCancelUnclaimed = (payoutId: string) =>
    runGatewayAction('cancel', '/api/payouts/paypal/cancel-unclaimed', payoutId);

  const handleMarkAsPaid = async (payoutId: string) => {
    // Reuse the same endpoint for both the pending fast-path and the
    // processing -> completed transition; the label differs by current status.
    setActionLoading(detailsPayout?.status === 'processing' ? 'complete' : 'approve');
    try {
      const response = await fetch('/api/payouts/mark-paid', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ payoutId, transactionId, notes, confirmNoLiveTransfer: manualOverride })
      });
      if (response.ok) {
        closeDetailsModal();
        fetchPayouts();
      } else {
        const data = await response.json().catch(() => ({}));
        setActionNote({ tone: 'warn', text: data.error || 'Failed to complete the payout' });
        await reloadAndReopen(payoutId);
      }
    } catch (error) {
      console.error('Error marking payout as paid:', error);
    } finally {
      setActionLoading(null);
    }
  };

  const handleMarkAsFailed = async (payoutId: string, reason: string) => {
    if (!reason) {
      alert('Please provide a reason for rejection');
      return;
    }
    setActionLoading('reject');
    try {
      const response = await fetch('/api/payouts/mark-failed', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ payoutId, reason })
      });
      if (response.ok) {
        closeDetailsModal();
        fetchPayouts();
      } else {
        const data = await response.json().catch(() => ({}));
        setActionNote({ tone: 'warn', text: data.error || 'Failed to reject the payout' });
        await reloadAndReopen(payoutId);
      }
    } catch (error) {
      console.error('Error marking payout as failed:', error);
    } finally {
      setActionLoading(null);
    }
  };

  return (
    <div>
      <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-4 mb-8">
        <h1 className="text-lg md:text-3xl font-bold text-gray-900">Payout Requests</h1>
        <button
          onClick={handleRefresh}
          className="flex items-center gap-2 px-4 py-2 bg-blue-600 text-white rounded-lg hover:bg-blue-700 transition self-start md:self-auto"
        >
          <RefreshCw className="w-4 h-4" />
          Refresh
        </button>
      </div>

          {/* Payout Requests Stats Cards */}
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4 mb-6">
            <div className="bg-white rounded-lg shadow-sm p-6 border border-gray-200">
              <div className="flex items-center justify-between mb-2">
                <div className="text-sm text-gray-600">Pending Payouts</div>
                <DollarSign className="w-5 h-5 text-orange-600" />
              </div>
              <div className="text-2xl font-bold text-gray-900 mb-1">${stats.pendingAmount.toFixed(2)}</div>
              <div className="text-sm text-gray-600">{stats.pendingCount} requests</div>
            </div>
            <div className="bg-white rounded-lg shadow-sm p-6 border border-gray-200">
              <div className="flex items-center justify-between mb-2">
                <div className="text-sm text-gray-600">Completed</div>
                <CheckCircle className="w-5 h-5 text-green-600" />
              </div>
              <div className="text-2xl font-bold text-gray-900 mb-1">${stats.completedAmount.toFixed(2)}</div>
              <div className="text-sm text-gray-600">{stats.completedCount} payouts</div>
            </div>
            <div className="bg-white rounded-lg shadow-sm p-6 border border-gray-200">
              <div className="flex items-center justify-between mb-2">
                <div className="text-sm text-gray-600">Failed</div>
                <XCircle className="w-5 h-5 text-red-600" />
              </div>
              <div className="text-2xl font-bold text-gray-900 mb-1">{stats.failed}</div>
              <div className="text-sm text-gray-600">payouts</div>
            </div>
          </div>

          {/* Payout Request Filters */}
          <div className="mb-6 flex gap-2">
            {['active', 'pending', 'processing', 'completed', 'failed', 'all'].map((status) => (
              <button
                key={`filter-${status}`}
                onClick={() => setFilter(status)}
                className={`px-4 py-2 rounded-lg font-medium transition ${
                  filter === status
                    ? 'bg-blue-600 text-white'
                    : 'bg-white text-gray-700 border border-gray-200 hover:bg-gray-50'
                }`}
              >
                {status === 'active' ? 'Needs Action' : status.charAt(0).toUpperCase() + status.slice(1)}
              </button>
            ))}
          </div>

          {/* Payouts Table */}
          <div className="bg-white rounded-xl shadow-sm border border-gray-200 overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full">
                <thead className="bg-gray-50 border-b border-gray-200">
                  <tr>
                    <th className="px-6 py-4 text-left text-sm font-semibold text-gray-900">Publisher</th>
                    <th className="px-6 py-4 text-left text-sm font-semibold text-gray-900">Amount</th>
                    <th className="px-6 py-4 text-left text-sm font-semibold text-gray-900">Status</th>
                    <th className="px-6 py-4 text-left text-sm font-semibold text-gray-900">Requested</th>
                    <th className="px-6 py-4 text-left text-sm font-semibold text-gray-900">Processed</th>
                    <th className="px-6 py-4 text-right text-sm font-semibold text-gray-900">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-200">
                  {loading ? (
                    <tr>
                      <td colSpan={6} className="px-6 py-12 text-center text-gray-500">
                        Loading...
                      </td>
                    </tr>
                  ) : payouts.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="px-6 py-12 text-center text-gray-500">
                        No payouts found
                      </td>
                    </tr>
                  ) : (
                    payouts.map((payout) => (
                      <tr key={payout._id} className="hover:bg-gray-50">
                        <td className="px-6 py-4">
                          <div className="flex items-center gap-2 text-sm font-medium text-gray-900">
                            <span>{payout.user?.fullName || 'Unknown'}</span>
                            {(payout.disputedOrders?.length ?? 0) > 0 && (
                              <span className="relative group inline-flex">
                                <span className="w-2.5 h-2.5 rounded-full bg-red-500 ring-2 ring-red-100 cursor-default" />
                                <span className="absolute left-1/2 -translate-x-1/2 bottom-full mb-2 hidden group-hover:block z-20 w-max max-w-xs px-3 py-2 rounded-lg bg-gray-900 text-white text-xs font-normal shadow-lg">
                                  <span className="block font-semibold text-red-300 mb-0.5">
                                    Disputed order{payout.disputedOrders!.length > 1 ? 's' : ''}
                                  </span>
                                  {payout.disputedOrders!.map((orderNumber) => (
                                    <span key={orderNumber} className="block">{orderNumber}</span>
                                  ))}
                                  <span className="absolute left-1/2 -translate-x-1/2 top-full border-4 border-transparent border-t-gray-900" />
                                </span>
                              </span>
                            )}
                          </div>
                          <div className="text-sm text-gray-600">{payout.user?.email || 'N/A'}</div>
                        </td>
                        <td className="px-6 py-4 text-lg font-semibold text-gray-900">
                          ${payout.amount.toFixed(2)}
                        </td>
                        <td className="px-6 py-4">
                          {(() => {
                            const display = getDisplayStatus(payout);
                            const cls =
                              display === 'completed' ? 'bg-green-100 text-green-800' :
                              display === 'processing' ? 'bg-blue-100 text-blue-800' :
                              display === 'overdue' ? 'bg-amber-100 text-amber-800' :
                              display === 'pending' ? 'bg-orange-100 text-orange-800' :
                              'bg-red-100 text-red-800';
                            return (
                              <div className="flex flex-col items-start gap-1">
                                <span className={`inline-flex px-2 py-1 text-xs font-semibold rounded-full ${cls}`}>
                                  {display}
                                </span>
                                {payout.status === 'processing' && payout.gatewayReview ? (
                                  <span className="inline-flex items-center gap-1 px-2 py-0.5 text-[11px] font-semibold rounded-full bg-red-50 text-red-700 border border-red-200">
                                    <AlertTriangle className="w-3 h-3" /> Needs review
                                  </span>
                                ) : payout.status === 'processing' && hasLiveTransfer(payout) ? (
                                  <span className="text-[11px] text-gray-500">
                                    {gatewayName(payout.gatewayProvider)}: {gatewayStatusLabel(payout.gatewayStatus)}
                                  </span>
                                ) : null}
                              </div>
                            );
                          })()}
                        </td>
                        <td className="px-6 py-4 text-sm text-gray-600">
                          {new Date(payout.createdAt).toLocaleDateString()}
                        </td>
                        <td className="px-6 py-4 text-sm text-gray-600">
                          {payout.processedAt ? new Date(payout.processedAt).toLocaleDateString() : '-'}
                        </td>
                        <td className="px-6 py-4">
                          <div className="flex items-center justify-end gap-2">
                            <button
                              onClick={() => openDetails(payout)}
                              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-blue-600 bg-blue-50 rounded-lg hover:bg-blue-100 transition"
                              title="View details"
                            >
                              <Eye className="w-3.5 h-3.5" />
                              Details
                            </button>
                          </div>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>

      {detailsPayout && (
        <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50 p-4">
          <div className="bg-white rounded-xl shadow-2xl max-w-4xl w-full max-h-[90vh] overflow-auto">
            <div className="sticky top-0 bg-white border-b border-gray-200 px-6 py-4 flex items-center justify-between z-10">
              <div>
                <h3 className="text-lg font-semibold text-gray-900">Payout Details</h3>
                <p className="text-sm text-gray-600 mt-0.5">
                  {detailsPayout.user?.fullName || 'Unknown'} · ${detailsPayout.amount.toFixed(2)} ·{' '}
                  {(() => {
                    const display = getDisplayStatus(detailsPayout);
                    const cls =
                      display === 'completed' ? 'bg-green-100 text-green-800' :
                      display === 'processing' ? 'bg-blue-100 text-blue-800' :
                      display === 'overdue' ? 'bg-amber-100 text-amber-800' :
                      display === 'pending' ? 'bg-orange-100 text-orange-800' :
                      'bg-red-100 text-red-800';
                    return (
                      <span className={`inline-flex px-2 py-0.5 text-xs font-semibold rounded-full ${cls}`}>
                        {display}
                      </span>
                    );
                  })()}
                </p>
              </div>
              <button
                onClick={closeDetailsModal}
                className="text-gray-400 hover:text-gray-600"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 divide-y md:divide-y-0 md:divide-x divide-gray-200">
              {/* LEFT: Requesting publisher's billing & contact info */}
              <div className="p-6 space-y-5">
                <div>
                  <h4 className="text-sm font-semibold text-gray-900 mb-3">Billing Information</h4>
                  <div className="space-y-3">
                    {(() => {
                      const billingFields = getBillingFields(detailsPayout.user?.billingInfo);
                      if (billingFields.length === 0) {
                        return (
                          <p className="text-sm text-gray-500 text-center py-4 border border-dashed border-gray-200 rounded-lg">
                            No billing information on file.
                          </p>
                        );
                      }
                      return billingFields.map((f) => (
                        <div key={f.key} className="border border-gray-200 rounded-lg p-3">
                          <div className="text-xs font-medium text-gray-500 uppercase tracking-wide mb-1">
                            {f.label}
                          </div>
                          <div className="flex items-center justify-between gap-3">
                            <div className="text-sm text-gray-900 break-all">{f.value}</div>
                            {f.copyable && (
                              <button
                                onClick={() => copyValue(`billing-${f.key}`, String(f.value))}
                                className="shrink-0 inline-flex items-center gap-1 px-2 py-1 text-xs font-medium text-blue-600 bg-blue-50 rounded hover:bg-blue-100 transition"
                                title="Copy"
                              >
                                {copiedKey === `billing-${f.key}` ? (
                                  <><Check className="w-3.5 h-3.5" /> Copied</>
                                ) : (
                                  <><Copy className="w-3.5 h-3.5" /> Copy</>
                                )}
                              </button>
                            )}
                          </div>
                        </div>
                      ));
                    })()}
                  </div>
                </div>

                {/* Account / contact */}
                <div className="border-t border-gray-200 pt-5 space-y-2">
                  <h4 className="text-sm font-semibold text-gray-900 mb-3">Account</h4>
                  <div className="border border-gray-200 rounded-lg p-3">
                    <div className="text-xs font-medium text-gray-500 uppercase tracking-wide mb-1">Email</div>
                    <div className="flex items-center justify-between gap-3">
                      <div className="text-sm text-gray-900 break-all">{detailsPayout.user?.email || '—'}</div>
                      {detailsPayout.user?.email && (
                        <button
                          onClick={() => copyValue('account-email', String(detailsPayout.user?.email))}
                          className="shrink-0 inline-flex items-center gap-1 px-2 py-1 text-xs font-medium text-blue-600 bg-blue-50 rounded hover:bg-blue-100 transition"
                          title="Copy"
                        >
                          {copiedKey === 'account-email' ? (
                            <><Check className="w-3.5 h-3.5" /> Copied</>
                          ) : (
                            <><Copy className="w-3.5 h-3.5" /> Copy</>
                          )}
                        </button>
                      )}
                    </div>
                  </div>
                  {detailsPayout.user?.contactDetails?.value && (
                    <div className="border border-gray-200 rounded-lg p-3">
                      <div className="text-xs font-medium text-gray-500 uppercase tracking-wide mb-1">
                        {detailsPayout.user.contactDetails.type
                          ? detailsPayout.user.contactDetails.type.charAt(0).toUpperCase() + detailsPayout.user.contactDetails.type.slice(1)
                          : 'Contact'}
                      </div>
                      <div className="flex items-center justify-between gap-3">
                        <div className="text-sm text-gray-900 break-all">{detailsPayout.user.contactDetails.value}</div>
                        <button
                          onClick={() => copyValue('contact', String(detailsPayout.user?.contactDetails?.value))}
                          className="shrink-0 inline-flex items-center gap-1 px-2 py-1 text-xs font-medium text-blue-600 bg-blue-50 rounded hover:bg-blue-100 transition"
                          title="Copy"
                        >
                          {copiedKey === 'contact' ? (
                            <><Check className="w-3.5 h-3.5" /> Copied</>
                          ) : (
                            <><Copy className="w-3.5 h-3.5" /> Copy</>
                          )}
                        </button>
                      </div>
                    </div>
                  )}
                </div>

                {/* KYC verification details for this publisher */}
                <div className="border-t border-gray-200 pt-5 space-y-3">
                  <h4 className="text-sm font-semibold text-gray-900">KYC Verification</h4>
                  {(() => {
                    const tasks = detailsPayout.kycTasks || [];
                    if (tasks.length === 0) {
                      return (
                        <p className="text-sm text-gray-500 text-center py-4 border border-dashed border-gray-200 rounded-lg">
                          No KYC submissions on file.
                        </p>
                      );
                    }
                    return tasks.map((task) => {
                      const kycFields: Field[] = [
                        { label: 'Account Holder Name', key: 'submittedHolderName', value: task.submittedHolderName, copyable: true },
                        { label: 'Relationship', key: 'submittedHolderRelation', value: task.submittedHolderRelation },
                        { label: 'Country', key: 'submittedCountry', value: task.submittedCountry },
                        { label: 'Document Type', key: 'submittedDocType', value: task.submittedDocType },
                        { label: 'Document Number', key: 'submittedDocNumber', value: task.submittedDocNumber, copyable: true },
                        {
                          label: 'Document Expiry',
                          key: 'submittedDocExpiry',
                          value: task.submittedDocExpiry
                            ? `${task.submittedDocExpiry}${task.submittedDocExpiry < new Date().toISOString().slice(0, 10) ? ' (EXPIRED)' : ''}`
                            : null,
                        },
                        { label: 'Address', key: 'submittedAddress', value: task.submittedAddress, copyable: true },
                        { label: 'Publisher Note', key: 'submittedNote', value: task.submittedNote },
                      ].filter((f) => f.value && String(f.value).trim() !== '');

                      return (
                        <div key={task._id} className="border border-gray-200 rounded-lg p-3 space-y-3">
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-sm font-medium text-gray-900">
                              {kycTaskTypeLabel(task.taskType)}
                            </span>
                            {task.status && (
                              <span className={`inline-flex px-2 py-0.5 text-xs font-semibold rounded-full ${kycStatusClass(task.status)}`}>
                                {task.status.replace(/_/g, ' ')}
                              </span>
                            )}
                          </div>

                          {kycFields.length > 0 && (
                            <div className="space-y-2">
                              {kycFields.map((f) => (
                                <div key={f.key} className="flex items-start justify-between gap-3">
                                  <div className="min-w-0">
                                    <div className="text-xs font-medium text-gray-500 uppercase tracking-wide">{f.label}</div>
                                    <div className="text-sm text-gray-900 break-all">{f.value}</div>
                                  </div>
                                  {f.copyable && (
                                    <button
                                      onClick={() => copyValue(`kyc-${task._id}-${f.key}`, String(f.value))}
                                      className="shrink-0 inline-flex items-center gap-1 px-2 py-1 text-xs font-medium text-blue-600 bg-blue-50 rounded hover:bg-blue-100 transition"
                                      title="Copy"
                                    >
                                      {copiedKey === `kyc-${task._id}-${f.key}` ? (
                                        <><Check className="w-3.5 h-3.5" /> Copied</>
                                      ) : (
                                        <><Copy className="w-3.5 h-3.5" /> Copy</>
                                      )}
                                    </button>
                                  )}
                                </div>
                              ))}
                            </div>
                          )}

                          {task.files && task.files.length > 0 && (
                            <div className="space-y-2">
                              <div className="text-xs font-medium text-gray-500 uppercase tracking-wide">Submitted Documents</div>
                              {task.files.map((file) => (
                                <a
                                  key={file._id}
                                  href={file.url || undefined}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className={`flex items-center justify-between gap-2 px-3 py-2 text-sm rounded-lg border transition ${
                                    file.url
                                      ? 'border-gray-200 text-blue-600 hover:bg-blue-50'
                                      : 'border-gray-200 text-gray-400 pointer-events-none'
                                  }`}
                                >
                                  <span className="flex items-center gap-2 min-w-0">
                                    <FileText className="w-3.5 h-3.5 shrink-0" />
                                    <span className="truncate">{file.label || file.fileName || 'Document'}</span>
                                  </span>
                                  {file.url && <ExternalLink className="w-3.5 h-3.5 shrink-0" />}
                                </a>
                              ))}
                            </div>
                          )}

                          {task.reviewNote && (
                            <p className="text-xs text-gray-600">
                              <span className="font-medium">Review note:</span> {task.reviewNote}
                            </p>
                          )}
                        </div>
                      );
                    });
                  })()}
                </div>
              </div>

              {/* RIGHT: Payout method details + actions */}
              <div className="p-6 space-y-5">
              {actionNote && (
                <div
                  className={`rounded-lg border px-3 py-2 text-sm ${
                    actionNote.tone === 'ok'
                      ? 'border-green-200 bg-green-50 text-green-800'
                      : 'border-amber-200 bg-amber-50 text-amber-900'
                  }`}
                >
                  {actionNote.text}
                </div>
              )}

              {/* Automatic payout needs the admin: what is wrong and what to do. */}
              {detailsPayout.gatewayReview && detailsPayout.status !== 'failed' && (
                <div className="rounded-lg border border-red-200 bg-red-50 p-4" data-testid="gateway-review">
                  <div className="flex items-start gap-2">
                    <AlertTriangle className="w-4 h-4 text-red-600 mt-0.5 shrink-0" />
                    <div className="min-w-0 space-y-2">
                      <div className="text-sm font-semibold text-red-900">{detailsPayout.gatewayReview.title}</div>
                      <p className="text-sm text-red-800">{detailsPayout.gatewayReview.message}</p>
                      {(detailsPayout.gatewayReview.details?.length ?? 0) > 0 && (
                        <ul className="list-disc pl-4 space-y-1 text-sm text-red-800">
                          {detailsPayout.gatewayReview.details!.map((line, i) => (
                            <li key={i} className="break-words">{line}</li>
                          ))}
                        </ul>
                      )}
                      {detailsPayout.status === 'processing' && (
                        <div className="flex flex-wrap gap-2 pt-1">
                          {detailsPayout.gatewayReview.canRetry && (
                            <button
                              onClick={() => handleRetryAutomatic(detailsPayout._id)}
                              disabled={actionLoading !== null}
                              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-red-600 rounded-lg hover:bg-red-700 transition disabled:opacity-50 disabled:cursor-not-allowed"
                            >
                              <Send className="w-3.5 h-3.5" />
                              {actionLoading === 'retry' ? 'Retrying…' : 'Retry automatic payout'}
                            </button>
                          )}
                          {detailsPayout.gatewayReview.canCancel && (
                            <button
                              onClick={() => handleCancelUnclaimed(detailsPayout._id)}
                              disabled={actionLoading !== null}
                              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-red-600 rounded-lg hover:bg-red-700 transition disabled:opacity-50 disabled:cursor-not-allowed"
                            >
                              <XCircle className="w-3.5 h-3.5" />
                              {actionLoading === 'cancel' ? 'Cancelling…' : 'Cancel unclaimed payout'}
                            </button>
                          )}
                          {hasLiveTransfer(detailsPayout) && !!detailsPayout.gatewayTransferId && (
                            <button
                              onClick={() => handleCheckStatus(detailsPayout._id)}
                              disabled={actionLoading !== null}
                              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-red-700 bg-white border border-red-200 rounded-lg hover:bg-red-100 transition disabled:opacity-50 disabled:cursor-not-allowed"
                            >
                              <RefreshCw className="w-3.5 h-3.5" />
                              {actionLoading === 'sync' ? 'Checking…' : `Check ${gatewayName(detailsPayout.gatewayProvider)} status`}
                            </button>
                          )}
                        </div>
                      )}
                      <p className="text-xs text-red-700">
                        {detailsPayout.gatewayReview.manualAllowed
                          ? 'You can pay this payout manually and complete it below.'
                          : 'Do not pay this payout manually while this is open.'}
                      </p>
                    </div>
                  </div>
                </div>
              )}

              {/* Automatic payout facts (Airwallex transfer or PayPal payout) */}
              {!!detailsPayout.gatewayProvider && (detailsPayout.gatewayData?.transfer || hasLiveTransfer(detailsPayout)) && (
                <div className="rounded-lg border border-blue-200 bg-blue-50 p-4 space-y-2" data-testid="gateway-transfer">
                  <div className="flex items-center justify-between gap-2">
                    <div className="text-sm font-semibold text-blue-900">
                      {detailsPayout.gatewayProvider === 'paypal' ? 'PayPal payout' : 'Airwallex transfer'}
                    </div>
                    <span className="inline-flex px-2 py-0.5 text-xs font-semibold rounded-full bg-white text-blue-800 border border-blue-200">
                      {gatewayStatusLabel(detailsPayout.gatewayStatus)}
                    </span>
                  </div>
                  {(() => {
                    const t = detailsPayout.gatewayData?.transfer;
                    if (!t) {
                      return (
                        <p className="text-sm text-blue-800">
                          The request was sent to {gatewayName(detailsPayout.gatewayProvider)} but nothing is confirmed yet.
                        </p>
                      );
                    }
                    const rows: [string, string][] = [];
                    const isPaypal = detailsPayout.gatewayProvider === 'paypal';
                    if (t.shortReference) rows.push(['Reference', t.shortReference]);
                    if (t.receiver) rows.push(['Sent to', t.receiver]);
                    if (t.walletCharged != null) rows.push([isPaypal ? 'Amount sent' : 'Wallet charged', `${Number(t.walletCharged).toFixed(2)} ${t.sourceCurrency || ''}`]);
                    if (t.recipientGets != null) rows.push(['Recipient gets', `${Number(t.recipientGets).toLocaleString()} ${t.transferCurrency || ''}`]);
                    if (t.feeAmount != null) {
                      rows.push([
                        isPaypal ? 'PayPal fee' : 'Airwallex fee',
                        `${Number(t.feeAmount).toFixed(2)} ${t.feeCurrency || ''}${t.feePaidBy ? ` · paid by ${t.feePaidBy === 'PAYER' ? 'us' : 'recipient'}` : ''}`,
                      ]);
                    }
                    if (t.rate != null) rows.push(['Rate', String(t.rate)]);
                    return (
                      <dl className="grid grid-cols-2 gap-x-3 gap-y-1 text-sm">
                        {rows.map(([label, value]) => (
                          <React.Fragment key={label}>
                            <dt className="text-blue-700">{label}</dt>
                            <dd className="text-blue-900 font-medium text-right break-all">{value}</dd>
                          </React.Fragment>
                        ))}
                      </dl>
                    );
                  })()}
                  <div className="flex items-center justify-between gap-2 pt-1">
                    <span className="text-xs text-blue-700">
                      {detailsPayout.gatewayUpdatedAt
                        ? `Updated ${new Date(detailsPayout.gatewayUpdatedAt + (detailsPayout.gatewayUpdatedAt.endsWith('Z') ? '' : 'Z')).toLocaleString()}`
                        : ''}
                    </span>
                    {detailsPayout.status === 'processing' && !detailsPayout.gatewayReview && hasLiveTransfer(detailsPayout) && !!detailsPayout.gatewayTransferId && (
                      <button
                        onClick={() => handleCheckStatus(detailsPayout._id)}
                        disabled={actionLoading !== null}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-blue-700 bg-white border border-blue-200 rounded-lg hover:bg-blue-100 transition disabled:opacity-50 disabled:cursor-not-allowed"
                      >
                        <RefreshCw className="w-3.5 h-3.5" />
                        {actionLoading === 'sync' ? 'Checking…' : 'Check status'}
                      </button>
                    )}
                  </div>
                </div>
              )}
              <div>
                <div className="flex items-center justify-between mb-3">
                  <h4 className="text-sm font-semibold text-gray-900">Payout Method</h4>
                  <span className="inline-flex px-2 py-0.5 text-xs font-semibold rounded-full bg-gray-100 text-gray-700">
                    {methodTypeLabel(detailsPayout.payoutMethod?.type || detailsPayout.paymentMethod)}
                  </span>
                </div>
                {/* Amount summary including fee */}
                <div className="mb-3 grid grid-cols-3 gap-2 text-center">
                  <div className="border border-gray-200 rounded-lg p-2">
                    <div className="text-[10px] font-medium text-gray-500 uppercase tracking-wide">Amount</div>
                    <div className="text-sm font-semibold text-gray-900">${detailsPayout.amount.toFixed(2)}</div>
                  </div>
                  <div className="border border-gray-200 rounded-lg p-2">
                    <div className="text-[10px] font-medium text-gray-500 uppercase tracking-wide">Fee</div>
                    <div className="text-sm font-semibold text-gray-900">${Number(detailsPayout.payoutFee || 0).toFixed(2)}</div>
                  </div>
                  <div className="border border-gray-200 rounded-lg p-2 bg-green-50 border-green-200">
                    <div className="text-[10px] font-medium text-green-600 uppercase tracking-wide">Receives</div>
                    <div className="text-sm font-semibold text-green-700">
                      ${Number(detailsPayout.amountReceived ?? (detailsPayout.amount - Number(detailsPayout.payoutFee || 0))).toFixed(2)}
                    </div>
                  </div>
                </div>
                {(detailsPayout.paymentMethod || '').toLowerCase() === 'crypto' && (
                  <div className="mb-3 p-3 rounded-lg border border-amber-200 bg-amber-50 text-xs text-amber-900 space-y-1">
                    <p>
                      Send{' '}
                      <span className="font-semibold">
                        {Number(detailsPayout.amountReceived ?? (detailsPayout.amount - Number(detailsPayout.payoutFee || 0))).toFixed(2)} USDT
                      </span>{' '}
                      on the network shown below, to the wallet address shown below. A crypto transfer cannot be reversed: check the
                      network and the full address before sending, then complete the payout with the transaction hash.
                    </p>
                    {cryptoMethodChanged(detailsPayout) && (
                      <p className="font-semibold text-red-700">
                        {cryptoMethodChanged(detailsPayout)} The address below is the one saved with the request. Check the
                        user page before paying.
                      </p>
                    )}
                  </div>
                )}
                <div className="space-y-3">
                  {(() => {
                    const populated = getMethodFields(detailsPayout);

                    if (populated.length === 0) {
                      return (
                        <p className="text-sm text-gray-500 text-center py-4 border border-dashed border-gray-200 rounded-lg">
                          No payment details on file.
                        </p>
                      );
                    }

                    return populated.map((f) => (
                      <div key={f.key} className="border border-gray-200 rounded-lg p-3">
                        <div className="text-xs font-medium text-gray-500 uppercase tracking-wide mb-1">
                          {f.label}
                        </div>
                        <div className="flex items-center justify-between gap-3">
                          <div className="text-sm text-gray-900 break-all font-mono">{f.value}</div>
                          {f.copyable && (
                            <button
                              onClick={() => copyValue(f.key, String(f.value))}
                              className="shrink-0 inline-flex items-center gap-1 px-2 py-1 text-xs font-medium text-blue-600 bg-blue-50 rounded hover:bg-blue-100 transition"
                              title="Copy"
                            >
                              {copiedKey === f.key ? (
                                <>
                                  <Check className="w-3.5 h-3.5" /> Copied
                                </>
                              ) : (
                                <>
                                  <Copy className="w-3.5 h-3.5" /> Copy
                                </>
                              )}
                            </button>
                          )}
                        </div>
                      </div>
                    ));
                  })()}
                </div>
              </div>

              {detailsPayout.status === 'pending' ? (
                <div className="border-t border-gray-200 pt-5 space-y-4">
                  <div>
                    <h4 className="text-sm font-semibold text-gray-900 mb-3">Start Processing</h4>
                    <p className="text-xs text-gray-500 mb-2">
                      {isAutomatic(detailsPayout)
                        ? `Sends this payout through ${detailsPayout.paymentMethod === 'paypal' ? 'PayPal' : 'Airwallex'} now. It completes on its own once it is confirmed paid. If it cannot be sent, you will see why here and can pay it manually.`
                        : 'Mark this request as in progress while you make the transfer.'}
                    </p>
                    <button
                      onClick={() => handleMarkAsProcessing(detailsPayout._id)}
                      disabled={actionLoading !== null}
                      className="w-full inline-flex items-center justify-center gap-2 px-4 py-2 bg-blue-600 text-white rounded-lg hover:bg-blue-700 transition disabled:opacity-50 disabled:cursor-not-allowed"
                    >
                      <RefreshCw className="w-4 h-4" />
                      {actionLoading === 'processing'
                        ? (isAutomatic(detailsPayout) ? 'Sending…' : 'Updating…')
                        : (isAutomatic(detailsPayout)
                            ? `Start Processing (send via ${detailsPayout.paymentMethod === 'paypal' ? 'PayPal' : 'Airwallex'})`
                            : 'Mark as Processing')}
                    </button>
                  </div>

                  <div className="border-t border-gray-200 pt-4">
                    <h4 className="text-sm font-semibold text-gray-900 mb-3">Approve &amp; Mark Paid</h4>
                    <div className="space-y-2">
                      <input
                        type="text"
                        value={transactionId}
                        onChange={(e) => setTransactionId(e.target.value)}
                        placeholder={(detailsPayout.paymentMethod || '').toLowerCase() === 'crypto' ? 'Transaction hash (required)' : 'Transaction ID (optional)'}
                        className="w-full px-3 py-2 text-sm border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-blue-500"
                      />
                      <textarea
                        value={notes}
                        onChange={(e) => setNotes(e.target.value)}
                        placeholder="Notes (optional)"
                        rows={2}
                        className="w-full px-3 py-2 text-sm border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-blue-500"
                      />
                      <button
                        onClick={() => handleMarkAsPaid(detailsPayout._id)}
                        disabled={actionLoading !== null}
                        className="w-full inline-flex items-center justify-center gap-2 px-4 py-2 bg-green-600 text-white rounded-lg hover:bg-green-700 transition disabled:opacity-50 disabled:cursor-not-allowed"
                      >
                        <CheckCircle className="w-4 h-4" />
                        {actionLoading === 'approve' ? 'Approving…' : 'Approve & Mark Paid'}
                      </button>
                    </div>
                  </div>

                  <div className="border-t border-gray-200 pt-4">
                    <h4 className="text-sm font-semibold text-gray-900 mb-3">Reject Payout</h4>
                    <div className="space-y-2">
                      <textarea
                        value={rejectionReason}
                        onChange={(e) => setRejectionReason(e.target.value)}
                        placeholder="Reason for rejection (required)"
                        rows={2}
                        className="w-full px-3 py-2 text-sm border border-gray-300 rounded-lg focus:ring-2 focus:ring-red-500 focus:border-red-500"
                      />
                      <button
                        onClick={() => handleMarkAsFailed(detailsPayout._id, rejectionReason.trim())}
                        disabled={actionLoading !== null || !rejectionReason.trim()}
                        className="w-full inline-flex items-center justify-center gap-2 px-4 py-2 bg-red-600 text-white rounded-lg hover:bg-red-700 transition disabled:opacity-50 disabled:cursor-not-allowed"
                      >
                        <XCircle className="w-4 h-4" />
                        {actionLoading === 'reject' ? 'Rejecting…' : 'Reject Payout'}
                      </button>
                    </div>
                  </div>
                </div>
              ) : detailsPayout.status === 'processing' && hasLiveTransfer(detailsPayout) && !manualOverride ? (
                <div className="border-t border-gray-200 pt-5 space-y-3">
                  <h4 className="text-sm font-semibold text-gray-900">Handled by {gatewayName(detailsPayout.gatewayProvider)}</h4>
                  <p className="text-sm text-gray-600">
                    This payout completes on its own when {gatewayName(detailsPayout.gatewayProvider)} confirms it is paid.
                    Manual completion and rejection are locked so the publisher cannot be paid twice.
                  </p>
                  <label className="flex items-start gap-2 text-sm text-gray-700">
                    <input
                      type="checkbox"
                      checked={manualOverride}
                      onChange={(e) => setManualOverride(e.target.checked)}
                      className="mt-0.5 h-4 w-4 rounded border-gray-300 accent-red-600"
                    />
                    <span>
                      I checked in {gatewayName(detailsPayout.gatewayProvider)} that this payout is cancelled or will not be
                      paid. Let me complete this payout manually.
                    </span>
                  </label>
                </div>
              ) : detailsPayout.status === 'processing' ? (
                <div className="border-t border-gray-200 pt-5 space-y-4">
                  {hasLiveTransfer(detailsPayout) && (
                    <div className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">
                      Manual override is on. Complete this only if you paid the publisher yourself and the{' '}
                      {gatewayName(detailsPayout.gatewayProvider)} payout cannot go through.{' '}
                      <button className="underline font-medium" onClick={() => setManualOverride(false)}>
                        Cancel override
                      </button>
                    </div>
                  )}
                  <div>
                    <h4 className="text-sm font-semibold text-gray-900 mb-3">Complete Payout</h4>
                    <div className="space-y-2">
                      <input
                        type="text"
                        value={transactionId}
                        onChange={(e) => setTransactionId(e.target.value)}
                        placeholder={(detailsPayout.paymentMethod || '').toLowerCase() === 'crypto' ? 'Transaction hash (required)' : 'Transaction ID (optional)'}
                        className="w-full px-3 py-2 text-sm border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-blue-500"
                      />
                      <textarea
                        value={notes}
                        onChange={(e) => setNotes(e.target.value)}
                        placeholder="Notes (optional)"
                        rows={2}
                        className="w-full px-3 py-2 text-sm border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-blue-500"
                      />
                      <button
                        onClick={() => handleMarkAsPaid(detailsPayout._id)}
                        disabled={actionLoading !== null}
                        className="w-full inline-flex items-center justify-center gap-2 px-4 py-2 bg-green-600 text-white rounded-lg hover:bg-green-700 transition disabled:opacity-50 disabled:cursor-not-allowed"
                      >
                        <CheckCircle className="w-4 h-4" />
                        {actionLoading === 'complete' ? 'Completing…' : 'Mark as Completed'}
                      </button>
                    </div>
                  </div>

                  <div className="border-t border-gray-200 pt-4">
                    <h4 className="text-sm font-semibold text-gray-900 mb-3">Reject Payout</h4>
                    <div className="space-y-2">
                      <textarea
                        value={rejectionReason}
                        onChange={(e) => setRejectionReason(e.target.value)}
                        placeholder="Reason for rejection (required)"
                        rows={2}
                        className="w-full px-3 py-2 text-sm border border-gray-300 rounded-lg focus:ring-2 focus:ring-red-500 focus:border-red-500"
                      />
                      <button
                        onClick={() => handleMarkAsFailed(detailsPayout._id, rejectionReason.trim())}
                        disabled={actionLoading !== null || !rejectionReason.trim()}
                        className="w-full inline-flex items-center justify-center gap-2 px-4 py-2 bg-red-600 text-white rounded-lg hover:bg-red-700 transition disabled:opacity-50 disabled:cursor-not-allowed"
                      >
                        <XCircle className="w-4 h-4" />
                        {actionLoading === 'reject' ? 'Rejecting…' : 'Reject Payout'}
                      </button>
                    </div>
                  </div>
                </div>
              ) : (
                (detailsPayout.transactionId || detailsPayout.notes) && (
                  <div className="border-t border-gray-200 pt-5 space-y-2">
                    <h4 className="text-sm font-semibold text-gray-900">Processing Info</h4>
                    {detailsPayout.transactionId && (
                      <p className="text-sm text-gray-700">
                        <span className="font-medium">Transaction ID:</span> {detailsPayout.transactionId}
                      </p>
                    )}
                    {detailsPayout.notes && (
                      <p className="text-sm text-gray-700">
                        <span className="font-medium">Notes:</span> {detailsPayout.notes}
                      </p>
                    )}
                  </div>
                )
              )}
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
