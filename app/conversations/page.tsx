'use client';

import React, { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { RefreshCw, Flag, MessagesSquare, ShieldAlert, CheckCircle2, X, ExternalLink, Bot, Ban, UserRound } from 'lucide-react';

interface Person {
  _id: string;
  fullName: string | null;
  email: string | null;
  isSuspended: boolean | null;
}

interface FlagRow {
  _id: string;
  conversationId: string | null;
  messageId: string | null;
  userId: string;
  counterpartId: string | null;
  source: 'pluto' | 'filter' | 'report';
  category: string | null;
  reason: string | null;
  excerpt: string | null;
  status: 'open' | 'dismissed' | 'actioned';
  reviewedBy: string | null;
  reviewedAt: string | null;
  adminNote: string | null;
  createdAt: string;
  user?: Person | null;
  counterpart?: Person | null;
  about?: ConversationKind | null;
}

// What a conversation is about: one order, one site, or everything else
// between the two people (general).
interface ConversationKind {
  type?: 'general' | 'site' | 'order';
  orderNumber?: string | null;
  domainName?: string | null;
}

interface RelatedConversation extends ConversationKind {
  _id: string;
  messageCount: number;
  closedAt: string | null;
  lastMessageAt: string | null;
}

interface ThreadMessage {
  _id: string;
  senderId: string;
  senderRole: 'buyer' | 'publisher' | 'admin';
  body: string;
  domainName: string | null;
  orderNumber: string | null;
  createdAt: string;
  deliveredAt: string | null;
  readAt: string | null;
  screenStatus: 'pending' | 'clean' | 'flagged';
  screenReason: string | null;
  editedAt: string | null;
  originalBody: string | null;
}

interface ThreadData {
  conversation: ConversationKind & { _id: string; buyerId: string; publisherId: string; closedAt: string | null; closedBy: string | null; messageCount: number };
  buyer: Person | null;
  publisher: Person | null;
  messages: ThreadMessage[];
  flags: FlagRow[];
  related?: RelatedConversation[];
  relatedTotal?: number;
}

const SOURCE_META: Record<FlagRow['source'], { label: string; className: string; icon: React.ElementType }> = {
  pluto: { label: 'Pluto', className: 'bg-indigo-50 text-indigo-700 border-indigo-200', icon: Bot },
  filter: { label: 'Blocked', className: 'bg-red-50 text-red-700 border-red-200', icon: Ban },
  report: { label: 'User report', className: 'bg-amber-50 text-amber-800 border-amber-200', icon: Flag },
};

const STATUS_CLASS: Record<FlagRow['status'], string> = {
  open: 'bg-red-100 text-red-700',
  dismissed: 'bg-gray-100 text-gray-600',
  actioned: 'bg-green-100 text-green-700',
};

const CATEGORY_LABELS: Record<string, string> = {
  contact_details: 'Contact details',
  off_platform_payment: 'Off-platform payment',
  solicitation: 'Solicitation',
  abuse: 'Abuse',
  user_report: 'User report',
  email: 'Email address',
  phone: 'Phone number',
  messenger: 'Messaging app / handle',
  payment: 'Payment link',
};

const formatWhen = (value: string | null) =>
  value
    ? new Date(value).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
    : '';

const personName = (p?: Person | null) => p?.fullName?.trim() || p?.email || 'Unknown user';

const conversationKind = (c?: ConversationKind | null) =>
  c?.type === 'order' ? `Order ${c.orderNumber || ''}`.trim()
    : c?.type === 'site' ? `Site ${c.domainName || ''}`.trim()
    : 'General';

function Pill({ active, onClick, children }: { active: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      onClick={onClick}
      className={`px-3 py-1.5 rounded-full text-sm font-medium border transition ${
        active ? 'bg-blue-600 text-white border-blue-600' : 'bg-white text-gray-700 border-gray-200 hover:bg-gray-50'
      }`}
    >
      {children}
    </button>
  );
}

function PersonCard({ label, person }: { label: string; person: Person | null }) {
  return (
    <div className="flex-1 min-w-0 rounded-lg border border-gray-200 p-3">
      <p className="text-xs font-semibold uppercase tracking-wide text-gray-400">{label}</p>
      <p className="mt-1 text-sm font-semibold text-gray-900 truncate">{personName(person)}</p>
      <p className="text-xs text-gray-500 truncate">{person?.email || ''}</p>
      <div className="mt-2 flex items-center gap-2">
        {person?.isSuspended && (
          <span className="px-2 py-0.5 rounded-full bg-red-100 text-red-700 text-xs font-semibold">Suspended</span>
        )}
        {person?._id && (
          <Link
            href={`/users/${person._id}`}
            target="_blank"
            className="inline-flex items-center gap-1 text-xs font-medium text-blue-600 hover:underline"
          >
            Open user <ExternalLink className="w-3 h-3" />
          </Link>
        )}
      </div>
    </div>
  );
}

export default function ConversationsPage() {
  const [flags, setFlags] = useState<FlagRow[]>([]);
  const [stats, setStats] = useState({ open: 0, reviewed: 0, conversations: 0, messages: 0 });
  const [status, setStatus] = useState('open');
  const [source, setSource] = useState('all');
  const [page, setPage] = useState(1);
  const [total, setTotal] = useState(0);
  const [pageSize, setPageSize] = useState(25);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const [selected, setSelected] = useState<FlagRow | null>(null);
  const [thread, setThread] = useState<ThreadData | null>(null);
  const [threadLoading, setThreadLoading] = useState(false);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [modText, setModText] = useState('');
  const [modLock, setModLock] = useState(false);

  const fetchFlags = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const res = await fetch(`/api/conversations?${new URLSearchParams({ status, source, page: String(page) })}`);
      const data = await res.json();
      if (!data.success) throw new Error(data.error || 'Failed to load');
      setFlags(data.flags);
      setStats(data.stats);
      setTotal(data.total);
      setPageSize(data.pageSize);
    } catch (e: any) {
      setError(e.message);
    } finally {
      setLoading(false);
    }
  }, [status, source, page]);

  useEffect(() => { fetchFlags(); }, [fetchFlags]);

  const loadThread = async (conversationId: string) => {
    setThreadLoading(true);
    try {
      const res = await fetch(`/api/conversations?conversationId=${encodeURIComponent(conversationId)}`);
      const data = await res.json();
      setThread(data.success ? data : null);
    } finally {
      setThreadLoading(false);
    }
  };

  const openFlag = (flag: FlagRow) => {
    setSelected(flag);
    setNote(flag.adminNote || '');
    setThread(null);
    if (flag.conversationId) loadThread(flag.conversationId);
  };

  const closeDrawer = () => { setSelected(null); setThread(null); };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') closeDrawer(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const patch = async (body: Record<string, unknown>) => {
    setBusy(true);
    try {
      const res = await fetch('/api/conversations', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const data = await res.json();
      if (!data.success) throw new Error(data.error || 'Failed');
      return true;
    } catch (e: any) {
      setError(e.message);
      return false;
    } finally {
      setBusy(false);
    }
  };

  const resolveFlag = async (newStatus: 'dismissed' | 'actioned', allInConversation = false) => {
    if (!selected) return;
    const ok = await patch({ flagId: selected._id, status: newStatus, adminNote: note, allInConversation });
    if (ok) { closeDrawer(); fetchFlags(); }
  };

  const toggleClosed = async () => {
    if (!thread) return;
    const ok = await patch({ conversationId: thread.conversation._id, action: thread.conversation.closedAt ? 'reopen' : 'close' });
    if (ok) loadThread(thread.conversation._id);
  };

  const sendModeratorMessage = async () => {
    if (!thread || !modText.trim()) return;
    const ok = await patch({ conversationId: thread.conversation._id, action: 'message', message: modText.trim(), lock: modLock });
    if (ok) { setModText(''); setModLock(false); loadThread(thread.conversation._id); }
  };

  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const flaggedMessageIds = new Set((thread?.flags || []).map((f) => f.messageId).filter(Boolean) as string[]);

  return (
    <div>
      <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-4 mb-8">
        <div>
          <h1 className="text-lg md:text-3xl font-bold text-gray-900">Conversations</h1>
          <p className="text-sm text-gray-500 mt-1">
            Buyer and publisher messages. Pluto checks every message and raises a flag here when something looks wrong.
          </p>
        </div>
        <button
          onClick={fetchFlags}
          className="flex items-center gap-2 px-4 py-2 bg-blue-600 text-white rounded-lg hover:bg-blue-700 transition self-start"
        >
          <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
          Refresh
        </button>
      </div>

      <div className="grid grid-cols-2 md:grid-cols-4 gap-4 mb-6">
        {[
          { label: 'Flags to review', value: stats.open, icon: ShieldAlert, tone: 'text-red-600 bg-red-50' },
          { label: 'Flags reviewed', value: stats.reviewed, icon: CheckCircle2, tone: 'text-green-600 bg-green-50' },
          { label: 'Conversations', value: stats.conversations, icon: MessagesSquare, tone: 'text-blue-600 bg-blue-50' },
          { label: 'Messages', value: stats.messages, icon: UserRound, tone: 'text-gray-600 bg-gray-100' },
        ].map((card) => (
          <div key={card.label} className="bg-white rounded-xl border border-gray-200 p-4 flex items-center gap-3">
            <span className={`w-10 h-10 rounded-lg flex items-center justify-center ${card.tone}`}>
              <card.icon className="w-5 h-5" />
            </span>
            <div>
              <p className="text-2xl font-bold text-gray-900">{card.value.toLocaleString()}</p>
              <p className="text-xs text-gray-500">{card.label}</p>
            </div>
          </div>
        ))}
      </div>

      <div className="flex flex-wrap items-center gap-2 mb-4">
        {[['open', 'To review'], ['actioned', 'Action taken'], ['dismissed', 'Dismissed'], ['all', 'All']].map(([value, label]) => (
          <Pill key={value} active={status === value} onClick={() => { setStatus(value); setPage(1); }}>{label}</Pill>
        ))}
        <span className="w-px h-6 bg-gray-200 mx-1" />
        {[['all', 'Every source'], ['pluto', 'Pluto'], ['filter', 'Blocked messages'], ['report', 'User reports']].map(([value, label]) => (
          <Pill key={value} active={source === value} onClick={() => { setSource(value); setPage(1); }}>{label}</Pill>
        ))}
      </div>

      {error && <div className="mb-4 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">{error}</div>}

      <div className="bg-white rounded-xl border border-gray-200 overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-gray-50 text-left text-xs font-semibold uppercase tracking-wide text-gray-500">
              <tr>
                <th className="px-4 py-3">When</th>
                <th className="px-4 py-3">Source</th>
                <th className="px-4 py-3">Flagged user</th>
                <th className="px-4 py-3">Talking to</th>
                <th className="px-4 py-3">Why</th>
                <th className="px-4 py-3">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {loading ? (
                <tr><td colSpan={6} className="px-4 py-10 text-center text-gray-400">Loading...</td></tr>
              ) : flags.length === 0 ? (
                <tr><td colSpan={6} className="px-4 py-10 text-center text-gray-400">Nothing here. No flags match this filter.</td></tr>
              ) : flags.map((flag) => {
                const meta = SOURCE_META[flag.source];
                return (
                  <tr key={flag._id} onClick={() => openFlag(flag)} className="cursor-pointer hover:bg-gray-50">
                    <td className="px-4 py-3 whitespace-nowrap text-gray-600">{formatWhen(flag.createdAt)}</td>
                    <td className="px-4 py-3">
                      <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full border text-xs font-semibold ${meta.className}`}>
                        <meta.icon className="w-3 h-3" />{meta.label}
                      </span>
                    </td>
                    <td className="px-4 py-3">
                      <p className="font-medium text-gray-900">{personName(flag.user)}</p>
                      <p className="text-xs text-gray-500">{flag.user?.email}</p>
                    </td>
                    <td className="px-4 py-3 text-gray-700">
                      {flag.counterpart ? personName(flag.counterpart) : ''}
                      {flag.about && flag.about.type && flag.about.type !== 'general' && (
                        <p className="text-xs text-gray-500">{conversationKind(flag.about)}</p>
                      )}
                    </td>
                    <td className="px-4 py-3 max-w-md">
                      <p className="font-medium text-gray-900">{CATEGORY_LABELS[flag.category || ''] || flag.category || 'Other'}</p>
                      <p className="text-xs text-gray-500 line-clamp-2">{flag.reason}</p>
                    </td>
                    <td className="px-4 py-3">
                      <span className={`px-2 py-0.5 rounded-full text-xs font-semibold ${STATUS_CLASS[flag.status]}`}>{flag.status}</span>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        {totalPages > 1 && (
          <div className="flex items-center justify-between px-4 py-3 border-t border-gray-100 text-sm text-gray-600">
            <span>Page {page} of {totalPages} · {total.toLocaleString()} flags</span>
            <div className="flex gap-2">
              <button disabled={page <= 1} onClick={() => setPage(page - 1)} className="px-3 py-1.5 rounded-lg border border-gray-200 disabled:opacity-40 hover:bg-gray-50">Previous</button>
              <button disabled={page >= totalPages} onClick={() => setPage(page + 1)} className="px-3 py-1.5 rounded-lg border border-gray-200 disabled:opacity-40 hover:bg-gray-50">Next</button>
            </div>
          </div>
        )}
      </div>

      {selected && (
        <div className="fixed inset-0 z-50 flex justify-end" data-testid="conversation-flag-drawer">
          <div className="absolute inset-0 bg-black/40" onClick={closeDrawer} />
          <div className="relative w-full max-w-2xl h-full bg-white shadow-xl flex flex-col">
            <div className="flex items-start justify-between gap-3 px-5 py-4 border-b border-gray-200">
              <div className="min-w-0">
                <h2 className="text-lg font-bold text-gray-900">
                  {CATEGORY_LABELS[selected.category || ''] || selected.category || 'Flag'}
                </h2>
                <p className="text-sm text-gray-500">
                  {SOURCE_META[selected.source].label} · {formatWhen(selected.createdAt)} · {personName(selected.user)}
                </p>
              </div>
              <button onClick={closeDrawer} className="p-2 rounded-lg hover:bg-gray-100" aria-label="Close">
                <X className="w-5 h-5 text-gray-500" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto px-5 py-4 space-y-4">
              <div className="rounded-lg border border-red-200 bg-red-50 p-3">
                <p className="text-xs font-semibold uppercase tracking-wide text-red-700">Why this was flagged</p>
                <p className="mt-1 text-sm text-red-900">{selected.reason}</p>
                {selected.excerpt && (
                  <p className="mt-2 rounded-md bg-white border border-red-100 px-3 py-2 text-sm text-gray-800 whitespace-pre-wrap break-words">
                    {selected.source === 'filter' && <span className="block text-xs font-semibold text-red-600 mb-1">Message that was blocked (never delivered)</span>}
                    {selected.source === 'report' && <span className="block text-xs font-semibold text-amber-700 mb-1">What the reporter wrote</span>}
                    {selected.excerpt}
                  </p>
                )}
              </div>

              {threadLoading && <p className="text-sm text-gray-400">Loading the conversation...</p>}

              {!selected.conversationId && (
                <p className="text-sm text-gray-500">
                  This message was blocked before a conversation existed, so there is no thread to show.
                </p>
              )}

              {thread && (
                <>
                  <div className="flex gap-3">
                    <PersonCard label="Buyer" person={thread.buyer} />
                    <PersonCard label="Publisher" person={thread.publisher} />
                  </div>

                  <div className="rounded-lg border border-gray-200 bg-white px-3 py-2 text-sm text-gray-700">
                    <p className="font-semibold text-gray-900">About: {conversationKind(thread.conversation)}</p>
                    {(thread.relatedTotal || 0) > 0 && (
                      <div className="mt-2">
                        <p className="text-xs text-gray-500 mb-1.5">
                          These two have {thread.relatedTotal} more conversation{thread.relatedTotal === 1 ? '' : 's'}. A lock covers all of them.
                        </p>
                        <div className="flex flex-wrap gap-1.5">
                          {(thread.related || []).map((other) => (
                            <button
                              key={other._id}
                              onClick={() => loadThread(other._id)}
                              disabled={threadLoading}
                              className="px-2 py-1 rounded-md border border-gray-200 text-xs text-gray-700 hover:bg-gray-50 disabled:opacity-50"
                            >
                              {conversationKind(other)} · {other.messageCount}{other.closedAt ? ' · locked' : ''}
                            </button>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>

                  <div className="flex items-center justify-between">
                    <p className="text-sm font-semibold text-gray-900">
                      Full conversation · {thread.messages.length} messages
                      {thread.conversation.closedAt && <span className="ml-2 px-2 py-0.5 rounded-full bg-amber-100 text-amber-800 text-xs">Locked</span>}
                    </p>
                    <button
                      onClick={toggleClosed}
                      disabled={busy}
                      className="px-3 py-1.5 rounded-lg border border-gray-300 text-sm font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-50"
                    >
                      {thread.conversation.closedAt ? 'Unlock' : 'Lock'}{' '}
                      {(thread.relatedTotal || 0) > 0 ? `all ${(thread.relatedTotal || 0) + 1} conversations` : 'conversation'}
                    </button>
                  </div>

                  <div className="rounded-lg bg-gray-50 border border-gray-200 p-3 space-y-2">
                    {thread.messages.length === 0 && <p className="text-sm text-gray-400">No messages.</p>}
                    {thread.messages.map((message) => {
                      const flagged = message.screenStatus === 'flagged' || flaggedMessageIds.has(message._id);
                      const fromBuyer = message.senderRole === 'buyer';
                      if (message.senderRole === 'admin') {
                        return (
                          <div key={message._id} className="rounded-xl border border-amber-300 bg-amber-50 px-3 py-2">
                            <p className="text-[11px] font-semibold text-amber-800">Linkwatcher moderation · {formatWhen(message.createdAt)}</p>
                            <p className="text-sm text-amber-950 whitespace-pre-wrap break-words">{message.body}</p>
                          </div>
                        );
                      }
                      return (
                        <div key={message._id} className={`flex ${fromBuyer ? 'justify-start' : 'justify-end'}`}>
                          <div className={`max-w-[85%] rounded-xl px-3 py-2 border ${flagged ? 'bg-red-50 border-red-300' : fromBuyer ? 'bg-white border-gray-200' : 'bg-blue-50 border-blue-200'}`}>
                            <p className="text-[11px] font-semibold text-gray-500">
                              {fromBuyer ? 'Buyer' : 'Publisher'} · {formatWhen(message.createdAt)}
                              {message.domainName && thread.conversation.type !== 'site' ? ` · ${message.domainName}` : ''}
                              {message.orderNumber && thread.conversation.type !== 'order' ? ` · Order ${message.orderNumber}` : ''}
                              {message.screenStatus === 'pending' ? ' · not checked yet' : ''}
                            </p>
                            <p className="text-sm text-gray-900 whitespace-pre-wrap break-words">{message.body}</p>
                            {message.editedAt && message.originalBody && (
                              <p className="mt-1 rounded-md bg-gray-100 px-2 py-1 text-xs text-gray-600 whitespace-pre-wrap break-words">
                                <span className="font-semibold">Edited {formatWhen(message.editedAt)}. First version:</span> {message.originalBody}
                              </p>
                            )}
                            {flagged && message.screenReason && (
                              <p className="mt-1 text-xs font-medium text-red-700">Pluto: {message.screenReason}</p>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>

                  <div className="rounded-lg border border-amber-200 bg-amber-50/60 p-3">
                    <label className="block text-sm font-medium text-gray-900 mb-1">Message both users</label>
                    <textarea
                      value={modText}
                      onChange={(e) => setModText(e.target.value)}
                      rows={3}
                      maxLength={2000}
                      placeholder="Shown inside the chat to the buyer and the publisher as a message from the Linkwatcher moderation team."
                      className="w-full rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
                    />
                    <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
                      <label className="flex items-center gap-2 text-sm text-gray-700">
                        <input
                          type="checkbox"
                          checked={modLock}
                          onChange={(e) => setModLock(e.target.checked)}
                          disabled={!!thread.conversation.closedAt}
                          className="h-4 w-4 rounded border-gray-300 accent-blue-600"
                        />
                        {thread.conversation.closedAt
                          ? 'Conversation is already locked'
                          : (thread.relatedTotal || 0) > 0 ? 'Lock all their conversations after sending' : 'Lock the conversation after sending'}
                      </label>
                      <button
                        onClick={sendModeratorMessage}
                        disabled={busy || !modText.trim()}
                        className="px-4 py-2 rounded-lg bg-blue-600 text-white text-sm font-medium hover:bg-blue-700 disabled:opacity-50"
                      >
                        {modLock ? 'Send and lock' : 'Send message'}
                      </button>
                    </div>
                  </div>
                </>
              )}

              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1">Admin note (internal)</label>
                <textarea
                  value={note}
                  onChange={(e) => setNote(e.target.value)}
                  rows={2}
                  placeholder="What did you decide and why?"
                  className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
                />
                {selected.reviewedBy && (
                  <p className="mt-1 text-xs text-gray-500">Reviewed by {selected.reviewedBy} · {formatWhen(selected.reviewedAt)}</p>
                )}
              </div>
            </div>

            <div className="border-t border-gray-200 px-5 py-3 flex flex-wrap items-center justify-between gap-2">
              <p className="text-xs text-gray-500">To suspend an account, use Open user above.</p>
              <div className="flex flex-wrap gap-2">
                <button
                  onClick={() => resolveFlag('dismissed', true)}
                  disabled={busy}
                  className="px-4 py-2 rounded-lg border border-gray-300 text-sm font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-50"
                >
                  Nothing wrong, dismiss
                </button>
                <button
                  onClick={() => resolveFlag('actioned', true)}
                  disabled={busy}
                  className="px-4 py-2 rounded-lg bg-blue-600 text-white text-sm font-medium hover:bg-blue-700 disabled:opacity-50"
                >
                  Action taken
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
