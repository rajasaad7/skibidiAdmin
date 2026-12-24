import { esc, renderEmail } from './emailLayout';
import { supabase } from './supabase';

// Notification preferences (App-Linkwatcher migrations/email_preferences.sql):
// the recipients who may get an email of this kind, asked of the database rule
// email_allowed. Every kind can be turned off by the person (owner decision
// 2026-12-15). If the check itself fails the email goes out, as on Home.
async function allowedRecipients(kind: string, recipients: { email: string; name?: string }[]) {
  const checks = await Promise.all(recipients.map(async (recipient) => {
    const { data, error } = await supabase.rpc('email_allowed', { p_kind: kind, p_email: recipient.email });
    if (error) {
      console.warn(`[notification preferences] check for ${kind} failed, sending anyway: ${error.message}`);
      return true;
    }
    return data !== false;
  }));
  return recipients.filter((_, index) => checks[index]);
}

/**
 * Send an email via the TrueEmailer HTTP API.
 * Docs: https://help.trueemailer.com/docs/send-email-using-api
 *
 * Reads config from env:
 *   TRUEMAILER_API_URL     full send endpoint
 *   TRUEMAILER_API_TOKEN   webhook access token (Bearer)
 *
 * The sender domain must be verified in the TrueEmailer account.
 */
export async function sendTrueEmailer(opts: {
  to: string | { email: string; name?: string }[];
  subject: string;
  htmlContent: string;
  senderName?: string;
  senderEmail?: string;
  replyTo?: string;
  params?: Record<string, any>;
  /** The kind of notification (email_kinds); a person who turned it off is left out. */
  kind?: string;
}) {
  const API_URL = process.env.TRUEMAILER_API_URL;
  const API_TOKEN = process.env.TRUEMAILER_API_TOKEN;

  if (!API_URL || !API_TOKEN) {
    console.warn('TrueEmailer credentials not configured, skipping email');
    return { success: false, error: 'TrueEmailer credentials not configured' };
  }

  let recipientDetails = (
    Array.isArray(opts.to) ? opts.to : [{ email: opts.to }]
  ).map((r) => ({ email: r.email, ...(r.name ? { name: r.name } : {}) }));
  if (opts.kind) {
    recipientDetails = await allowedRecipients(opts.kind, recipientDetails);
    if (!recipientDetails.length) {
      console.info(`[notification preferences] ${opts.kind} not sent: the recipient turned it off`);
      return { success: false, skipped: true, error: 'recipient_opted_out' };
    }
  }

  const payload: Record<string, any> = {
    subject: opts.subject,
    sender: {
      name: opts.senderName || 'Linkwatcher Compliance',
      email: opts.senderEmail || 'compliance@linkwatcher.io',
    },
    recipientDetails,
    htmlContent: opts.htmlContent,
    ...(opts.replyTo ? { replyTo: opts.replyTo } : {}),
    ...(opts.params ? { params: opts.params } : {}),
  };

  try {
    const res = await fetch(API_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${API_TOKEN}`,
      },
      body: JSON.stringify(payload),
    });

    const data = await res.json().catch(() => ({}));

    if (!res.ok || data?.success === false) {
      console.error('TrueEmailer send failed:', res.status, data);
      return { success: false, error: data?.message || `HTTP ${res.status}`, data };
    }

    return { success: true, data };
  } catch (error) {
    console.error('Error sending email via TrueEmailer:', error);
    return { success: false, error };
  }
}

// Every email below goes through renderEmail (lib/emailLayout.ts), the shared
// Linkwatcher email design. Text from people or the database goes through esc().

// Escaped, with the line breaks of admin-written notes kept.
const safe = (value?: string | null) => esc(String(value || '')).replace(/\n/g, '<br/>');

const orderPhrase = (orderNumber: string, domainName?: string | null) =>
  domainName
    ? `order <strong>#${esc(orderNumber)}</strong> (${esc(domainName)})`
    : `order <strong>#${esc(orderNumber)}</strong>`;

export function formatProGrantedEmail(data: {
  fullName?: string | null;
  untilText: string;
}) {
  return renderEmail({
    badge: 'Pro access granted',
    tone: 'green',
    title: 'Marketplace Pro is now on your account.',
    name: data.fullName,
    paragraphs: [
      'Good news: our team has granted your account complimentary Marketplace Pro access.',
      'Until then you have everything Pro includes:',
    ],
    details: [['Active through', esc(data.untilText)]],
    items: [
      'See every domain name and URL in the marketplace',
      'Search listings by domain name and URL',
      'Post buyer requests and receive publisher offers',
      'Unlimited chats with Pluto',
      'Reveal domains instantly, no weekly unlock limit',
    ],
    button: { label: 'Browse the marketplace', url: 'https://app.linkwatcher.io/marketplace' },
  });
}

// Admin-granted monitoring plan notification.
export function formatPlanGrantedEmail(data: {
  fullName?: string | null;
  planName: string;
  untilText: string;
}) {
  // Agency and Enterprise plans include Marketplace Enterprise for the plan
  // owner; every other paid plan includes Marketplace Pro.
  const includesEnterprise = /^(agency|enterprise)\b/i.test((data.planName || '').trim());
  return renderEmail({
    badge: 'Plan access granted',
    tone: 'green',
    title: 'Your workspace has a new monitoring plan.',
    name: data.fullName,
    paragraphs: [
      `Good news: our team has granted your workspace the <strong>${esc(data.planName)}</strong> monitoring plan.`,
      'Until it ends you have everything the plan includes:',
    ],
    details: [
      ['Plan', esc(data.planName)],
      ['Active through', esc(data.untilText)],
    ],
    items: [
      'Backlink monitoring with automatic checks twice a day',
      'Keyword rank tracking',
      'Advanced analytics, reports and alerts',
      'Higher link, keyword and project limits',
      includesEnterprise
        ? 'Marketplace Enterprise included at no extra cost: Conversations with publishers and API access for buyers and publishers'
        : 'Marketplace Pro included at no extra cost',
    ],
    button: { label: 'Open your dashboard', url: 'https://app.linkwatcher.io/dashboard' },
  });
}

// Admin-granted Labs plan notification. The features come from the plan's own
// limits (labs_plans.limits), so the email always matches the plan cards.
export function formatLabsPlanGrantedEmail(data: {
  fullName?: string | null;
  planName: string;
  untilText: string;
  limits?: Record<string, unknown> | null;
}) {
  const limits = data.limits || {};
  const n = (value: unknown) => Number(value).toLocaleString('en-US');
  const features: string[] = [];
  if (Number(limits.sites) > 0) features.push(`${n(limits.sites)} sites`);
  if (Number(limits.pagesPerAudit) > 0) features.push(`Up to ${n(limits.pagesPerAudit)} pages per audit`);
  if (Number(limits.pagesPerMonth) > 0) features.push(`${n(limits.pagesPerMonth)} pages a month`);
  if (limits.schedule === 'weekly') features.push('Weekly automatic re-crawl of every site');
  if (limits.exports) features.push('CSV exports');
  if (Number(limits.priority) > 1) features.push('Audits start ahead of the free queue');
  features.push('Every check, the site map, Google index checks and AI readiness');
  return renderEmail({
    badge: 'Labs plan granted',
    tone: 'green',
    title: 'Your workspace has a new Labs plan.',
    name: data.fullName,
    paragraphs: [
      `Good news: our team has granted your workspace the <strong>Labs ${esc(data.planName)}</strong> plan.`,
      'Until it ends you have everything the plan includes:',
    ],
    details: [
      ['Plan', `Labs ${esc(data.planName)}`],
      ['Active through', esc(data.untilText)],
    ],
    items: features.map((feature) => esc(feature)),
    button: { label: 'Open Linkwatcher Labs', url: 'https://labs.linkwatcher.io' },
  });
}

/**
 * KYC-initiated notification sent to the publisher when an admin starts a
 * KYC/verification task for them. Sent from support@linkwatcher.io.
 */
export function formatKycInitiatedEmail(data: {
  fullName?: string | null;
  taskTitle: string;
  taskDescription: string;
  actionUrl?: string;
  /** Reviewer's note, shown when an approved task is sent back to the publisher. */
  reviewNote?: string;
  /** True when a previously approved task was reopened. */
  reopened?: boolean;
}) {
  const intro = data.reopened
    ? 'Our compliance team reviewed your account again and needs you to submit the verification below once more. Your earlier approval for it no longer applies until the new submission is reviewed.'
    : 'We need to verify some details on your Linkwatcher publisher account before your payouts can be processed. Please complete the verification task below.';
  const url = data.actionUrl || 'https://app.linkwatcher.io/marketplace/publisher/settings?tab=account-status';
  return renderEmail({
    badge: 'Verification required',
    tone: 'amber',
    title: data.reopened ? 'Please verify your details again.' : 'We need to verify your account.',
    name: data.fullName,
    paragraphs: [
      intro,
      'To complete this, go to your <strong>Publisher Dashboard &rsaquo; Settings &rsaquo; Account Status</strong>.',
    ],
    detailsTitle: 'Verification task',
    details: [
      ['Task', safe(data.taskTitle)],
      data.taskDescription ? ['Details', safe(data.taskDescription)] : null,
      data.reviewNote ? ['What we need from you', safe(data.reviewNote)] : null,
    ],
    button: { label: 'Complete verification', url },
    after: ['If you have any questions, just reply to this email and our team will help you out.'],
  });
}

/**
 * Notification sent to BOTH the publisher and the buyer when an admin opens a
 * dispute on a marketplace order. The reason is the admin's remark; the
 * publisher is expected to fix it, otherwise the order is refunded to the buyer.
 */
export function formatOrderDisputeEmail(data: {
  role: 'publisher' | 'buyer';
  fullName?: string | null;
  orderNumber: string;
  orderId: string;
  domainName?: string | null;
  disputeReason?: string | null;
  // Publisher only, read from the order and its ledger when the dispute opens
  // (see the update-status route). earningsHeld false = the order was never
  // completed, so nothing is on hold. feeAtRisk = the publisher had accepted
  // the order and the buyer paid a platform fee, so a refund can charge that
  // fee (the admin who settles the dispute decides).
  // Left out (the lookup failed), the copy for a completed order is used.
  earningsHeld?: boolean | null;
  feeAtRisk?: boolean | null;
}) {
  const orderLabel = orderPhrase(data.orderNumber, data.domainName);
  const url =
    data.role === 'publisher'
      ? `https://app.linkwatcher.io/marketplace/publisher/orders/${data.orderId}`
      : `https://app.linkwatcher.io/marketplace/orders/${data.orderId}`;
  const nothingHeld = data.earningsHeld === false;
  const publisherIntro = nothingHeld
    ? `A dispute has been opened on your ${orderLabel}. The reason for the dispute is shown below.`
    : `A dispute has been opened on your ${orderLabel}. While the dispute is reviewed, the earnings from this order are on hold and have been deducted from your available balance.`;
  const publisherNextSteps = nothingHeld
    ? data.feeAtRisk
      ? `<strong>What happens next:</strong> please review the reason below and fix the issue on this order. If the issue is resolved, the dispute will be closed. If it is not resolved, the order will be refunded to the buyer and, because you accepted this order, the platform fee returned to the buyer can be charged to your publisher balance. Our support team decides this when it settles the dispute.`
      : `<strong>What happens next:</strong> please review the reason below and fix the issue on this order. If the issue is resolved, the dispute will be closed. If it is not resolved, the order will be refunded to the buyer.`
    : `<strong>What happens next:</strong> please review the reason below and fix the issue on this order. If the issue is resolved, the dispute will be closed and your held earnings will be returned to your balance. If it is not resolved, the order will be refunded to the buyer, the held earnings will not be released and the platform fees returned to the buyer can be charged to your publisher balance. Our support team decides this when it settles the dispute.`;
  const intro =
    data.role === 'publisher'
      ? publisherIntro
      : `A dispute has been opened on your ${orderLabel}. The reason for the dispute is shown below, and the publisher has been asked to resolve it.`;
  const nextSteps =
    data.role === 'publisher'
      ? publisherNextSteps
      : `<strong>What happens next:</strong> the publisher is expected to fix the issue described below. If they resolve it, the dispute will be closed and the order will be marked completed. If it is not resolved, the order amount will be refunded to you.`;
  return renderEmail({
    badge: 'Dispute opened',
    tone: 'red',
    title: `A dispute was opened on order #${data.orderNumber}.`,
    name: data.fullName,
    paragraphs: [
      intro,
      nextSteps,
      'Our support team will review this matter and get back to you within 24-48 hours. In the meantime, you can view the order details or contact our support team if you have any questions.',
    ],
    details: [
      ['Order', `#${esc(data.orderNumber)}`],
      data.domainName ? ['Site', esc(data.domainName)] : null,
      data.disputeReason ? ['Reason for the dispute', safe(data.disputeReason)] : null,
    ],
    button: { label: 'View order details', url },
  });
}

/**
 * Notification sent to BOTH the publisher and the buyer when an admin settles a
 * disputed order, either back to completed (publisher fixed it, held earnings
 * released) or to refunded (order amount returned to the buyer's wallet, held
 * earnings kept, and the platform fees returned to the buyer charged to the
 * publisher unless the admin chose not to charge them).
 */
export function formatOrderDisputeResolvedEmail(data: {
  role: 'publisher' | 'buyer';
  resolution: 'completed' | 'refunded';
  fullName?: string | null;
  orderNumber: string;
  orderId: string;
  domainName?: string | null;
  disputeReason?: string | null;
  // Publisher + refunded only: exact amounts read from the publisher ledger
  // after the settle (see update-status route). feesRecovered is the platform
  // fee amount the dispute trigger debited: on top of the held earnings for an
  // order that had been completed, or alone for an order the publisher had
  // accepted but never completed (feeAfterAcceptance says which). Both amounts
  // null = the ledger could not be read.
  earningsWithheld?: number | null;
  feesRecovered?: number | null;
  feeAfterAcceptance?: boolean | null;
  // The admin who settled the dispute chose not to charge the platform fees.
  feeWaived?: boolean | null;
}) {
  const orderLabel = orderPhrase(data.orderNumber, data.domainName);
  const url =
    data.role === 'publisher'
      ? `https://app.linkwatcher.io/marketplace/publisher/orders/${data.orderId}`
      : `https://app.linkwatcher.io/marketplace/orders/${data.orderId}`;
  const completed = data.resolution === 'completed';
  const usd = (n: number) => `$${n.toFixed(2)}`;
  const withheld = Number(data.earningsWithheld) || 0;
  const fees = Number(data.feesRecovered) || 0;
  const ledgerRead = data.earningsWithheld != null && data.feesRecovered != null;
  // Amounts are stated only when the ledger shows them. Four cases: earnings
  // held and fees recovered (a completed order), the fee alone (accepted, never
  // completed), nothing at all (never accepted, or no fee to give back), and
  // the original wording when earnings were held without a fee or the ledger
  // could not be read. When the admin chose not to charge the platform fees,
  // the last two say so.
  const waivedNote = data.feeWaived && fees <= 0
    ? ' Our support team decided not to charge you the platform fee that was returned to the buyer.'
    : '';
  const publisherRefundedCopy =
    fees > 0 && data.feeAfterAcceptance
      ? `<strong>What this means for you:</strong> the order has been refunded to the buyer. Because you had accepted this order, the platform fee of <strong>${usd(fees)}</strong> that was returned to the buyer has been charged to your publisher balance, as set out in the Marketplace Terms of Use. You can see the entry under Account activity on your Earnings page. If you believe this outcome is incorrect, please contact our support team.`
      : ledgerRead && fees <= 0 && withheld <= 0
      ? `<strong>What this means for you:</strong> the order has been refunded to the buyer. No earnings had been credited to you for this order, so nothing was deducted from your publisher balance.${waivedNote} If you believe this outcome is incorrect, please contact our support team.`
      : fees > 0 && withheld > 0
      ? `<strong>What this means for you:</strong> the order has been refunded to the buyer and, under the Marketplace Terms of Use, you are responsible for the full amount refunded. The <strong>${usd(withheld)}</strong> in earnings that were on hold for this order will not be released, and <strong>${usd(fees)}</strong> in platform fees returned to the buyer has been deducted from your publisher balance (<strong>${usd(withheld + fees)}</strong> in total). If your balance is negative, contact <strong>support@linkwatcher.io</strong> and ask for an invoice to settle it: you can pay it by PayPal, Stripe (card) or crypto. If you believe this outcome is incorrect, please contact our support team.`
      : `<strong>What this means for you:</strong> the order amount has been refunded to the buyer and the earnings that were on hold for this order will not be released.${waivedNote} If you believe this outcome is incorrect, please contact our support team.`;
  const intro = completed
    ? `The dispute on your ${orderLabel} has been resolved and the order is now marked as <strong>completed</strong>.`
    : `The dispute on your ${orderLabel} could not be resolved and the order has been <strong>refunded</strong> to the buyer.`;
  const nextSteps = completed
    ? data.role === 'publisher'
      ? `<strong>What this means for you:</strong> the issue is considered fixed, the dispute is closed, and the earnings that were on hold for this order have been released back to your available balance. No further action is needed.`
      : `<strong>What this means for you:</strong> the publisher has resolved the issue raised in the dispute and the order is closed as completed. If you still see a problem with the delivered work, please contact our support team.`
    : data.role === 'publisher'
      ? publisherRefundedCopy
      : `<strong>What this means for you:</strong> the order amount has been credited back to your Linkwatcher wallet balance. You can use it on any future marketplace order.`;
  return renderEmail({
    badge: completed ? 'Dispute resolved' : 'Order refunded',
    tone: completed ? 'green' : 'amber',
    title: completed
      ? `The dispute on order #${data.orderNumber} is resolved.`
      : `Order #${data.orderNumber} was refunded.`,
    name: data.fullName,
    paragraphs: [
      intro,
      nextSteps,
      'This dispute is now closed. You can view the order details anytime, or contact our support team if you have any questions.',
    ],
    details: [
      ['Order', `#${esc(data.orderNumber)}`],
      data.domainName ? ['Site', esc(data.domainName)] : null,
      data.disputeReason ? ['Original dispute reason', safe(data.disputeReason)] : null,
    ],
    button: { label: 'View order details', url },
  });
}

/**
 * Admin "Cancel & Refund" (in favour of the buyer). Buyer copy: the full amount
 * is back in the wallet. Publisher copy: nothing to do, the order is void and
 * does NOT count against their completion rate; it is hidden from their orders
 * page, so the CTA goes to the orders list rather than the order page.
 */
export function formatOrderCancelledEmail(data: {
  role: 'publisher' | 'buyer';
  fullName?: string | null;
  orderNumber: string;
  orderId: string;
  domainName?: string | null;
  reason?: string | null;
  refundAmount?: number | null;
}) {
  const orderLabel = orderPhrase(data.orderNumber, data.domainName);
  const refunded = Number(data.refundAmount || 0) > 0;
  const amount = refunded ? `$${Number(data.refundAmount).toFixed(2)}` : null;
  const isBuyer = data.role === 'buyer';
  const url = isBuyer
    ? `https://app.linkwatcher.io/marketplace/orders/${data.orderId}`
    : 'https://app.linkwatcher.io/marketplace/publisher/orders';
  const intro = isBuyer
    ? `Your ${orderLabel} has been <strong>cancelled</strong> by the Linkwatcher team${refunded ? ` and <strong>${amount}</strong> has been credited back to your Linkwatcher wallet balance` : ''}.`
    : `The ${orderLabel} placed with you has been <strong>cancelled</strong> by the Linkwatcher team in favour of the buyer.`;
  const nextSteps = isBuyer
    ? refunded
      ? `<strong>What this means for you:</strong> the full order amount is available in your wallet right away and can be used on any future marketplace order. No further action is needed.`
      : `<strong>What this means for you:</strong> this order is closed and nothing was charged. No further action is needed.`
    : `<strong>What this means for you:</strong> please do not publish or continue any work for this order. It has been removed from your orders page, it is not counted as a rejected or failed order, and it does <strong>not</strong> affect your completion rate or publisher rating. Nothing is charged to your publisher balance for this cancellation.`;
  return renderEmail({
    badge: isBuyer && refunded ? 'Order cancelled and refunded' : 'Order cancelled',
    tone: 'red',
    title: `Order #${data.orderNumber} was cancelled.`,
    name: data.fullName,
    paragraphs: [
      intro,
      nextSteps,
      isBuyer
        ? 'You can view the order details anytime, or contact our support team if you have any questions.'
        : 'If you have any questions about this cancellation, please contact our support team.',
    ],
    details: [
      ['Order', `#${esc(data.orderNumber)}`],
      data.domainName ? ['Site', esc(data.domainName)] : null,
      isBuyer && refunded ? ['Refunded to your wallet', esc(amount)] : null,
      data.reason ? ['Reason', safe(data.reason)] : null,
    ],
    button: { label: isBuyer ? 'View order details' : 'Go to my orders', url },
  });
}

/**
 * Notification sent to a user when an admin suspends their account, with the
 * admin's suspension reason in the details box.
 */
export function formatAccountSuspendedEmail(data: {
  fullName?: string | null;
  suspensionReason?: string | null;
}) {
  return renderEmail({
    badge: 'Account suspended',
    tone: 'red',
    title: 'Your account has been suspended.',
    name: data.fullName,
    paragraphs: [
      'Your Linkwatcher account has been <strong>suspended</strong> by our team. While your account is suspended, access to Linkwatcher features is restricted: new marketplace orders, offers and payouts are paused, and any marketplace listings you own are hidden from buyers.',
      '<strong>What happens next:</strong> if you believe this suspension is a mistake, or you would like to appeal it, please reply to this email or write to support@linkwatcher.io with any details that can help us review your case.',
      'Our team reviews every appeal and will get back to you within 24-48 hours.',
    ],
    details: data.suspensionReason ? [['Reason for the suspension', safe(data.suspensionReason)]] : undefined,
    button: { label: 'Contact support', url: 'mailto:support@linkwatcher.io' },
  });
}

/**
 * Notification sent to a user when an admin lifts the suspension on their
 * account.
 */
export function formatAccountUnsuspendedEmail(data: { fullName?: string | null }) {
  return renderEmail({
    badge: 'Account reactivated',
    tone: 'green',
    title: 'Your account is active again.',
    name: data.fullName,
    paragraphs: [
      'Good news: your Linkwatcher account has been <strong>reactivated</strong> and the suspension has been lifted.',
      '<strong>What this means for you:</strong> full access to your account has been restored. Marketplace orders, offers and payouts work again, and any marketplace listings you own are visible to buyers.',
      'Thanks for your patience while this was resolved. If you have any questions, just reply to this email and our team will help you out.',
    ],
    button: { label: 'Open your dashboard', url: 'https://app.linkwatcher.io/dashboard' },
  });
}

const AFFILIATE_PORTAL_URL = 'https://affiliate.linkwatcher.io';

/**
 * Welcome email sent to a newly created affiliate partner. Carries the portal
 * login link plus the initial (temporary) credentials the admin set; the portal
 * forces a password change on first login (affiliates."mustChangePassword").
 */
export function formatAffiliateWelcomeEmail(data: {
  name: string;
  email: string;
  password: string;
}) {
  const loginUrl = `${AFFILIATE_PORTAL_URL}/login`;
  return renderEmail({
    badge: 'Welcome aboard',
    tone: 'blue',
    title: 'Welcome to the Linkwatcher Affiliate Program.',
    name: data.name,
    paragraphs: [
      'Your partner account is ready. Use the details below to sign in to your affiliate dashboard.',
    ],
    detailsTitle: 'Your login details',
    details: [
      ['Portal', `<a href="${loginUrl}" style="color:#1D54C3; text-decoration:none;">${esc(AFFILIATE_PORTAL_URL.replace('https://', ''))}</a>`],
      ['Email', esc(data.email)],
      [
        'Temporary password',
        `<code style="font-family:SFMono-Regular,Menlo,Consolas,monospace; background:#ffffff; border:1px solid #ebebef; border-radius:4px; padding:2px 6px;">${esc(data.password)}</code>`,
      ],
    ],
    after: ['You will be asked to choose a new password the first time you sign in.'],
    button: { label: 'Sign in to the Affiliate Portal', url: loginUrl },
    reason: 'You get this email because Linkwatcher created an affiliate account for you.',
    settingsLink: false,
  });
}

/**
 * Partner API access enabled: tells the user where to create keys and where
 * the docs live. Sent from marketplace@linkwatcher.io by the api-access route.
 */
export function formatApiAccessEnabledEmail(data: { fullName?: string | null }) {
  return renderEmail({
    badge: 'Partner API enabled',
    tone: 'blue',
    title: 'Partner API access is now enabled.',
    name: data.fullName,
    paragraphs: [
      'Partner API access is now enabled on your Linkwatcher account. You can create API keys under <strong>Marketplace Settings &gt; API Access</strong> and connect your own platform to the marketplace.',
      'With the API you can:',
    ],
    items: [
      'Read the full catalog with prices and per-publisher delivery stats',
      'Place orders paid from your Linkwatcher wallet balance',
      'Track every order and approve or revise delivered work',
      'Limit each key with scopes, an IP allowlist, spend caps and an expiry',
    ],
    button: { label: 'Create your first API key', url: 'https://app.linkwatcher.io/marketplace/settings?tab=api' },
    after: [
      'Documentation: <a href="https://www.linkwatcher.io/docs/partner-api/overview" style="color:#1D54C3;">linkwatcher.io/docs/partner-api/overview</a>',
    ],
  });
}

const money = (n: number) => `${n < 0 ? '-' : ''}$${Math.abs(n).toFixed(2)}`;

/**
 * Earnings recovered (publisher ledger 'recovery'): the work of a delivered
 * order stopped standing (link removed, post deleted, ...) and Linkwatcher took
 * the earnings back. Sent from the publisher ledger route.
 */
export function formatEarningsRecoveredEmail(data: {
  fullName?: string | null;
  amount: number;
  orderNumber?: string | null;
  domainName?: string | null;
  reasonLabel?: string | null;
  publicNote?: string | null;
  balanceAfter: number;
  suspended?: boolean;
  activityUrl: string;
}) {
  const owed = data.balanceAfter < 0 ? -data.balanceAfter : 0;
  const intro = data.orderNumber
    ? `We recovered <strong>${esc(money(data.amount))}</strong> of the earnings from your ${orderPhrase(data.orderNumber, data.domainName)} because the delivered work no longer meets the order terms${data.reasonLabel ? `: ${esc(data.reasonLabel.toLowerCase())}` : ''}.`
    : `We recovered <strong>${esc(money(data.amount))}</strong> from your publisher balance.`;
  const balanceLine = owed > 0
    ? `<strong>Your balance is now ${esc(money(data.balanceAfter))}</strong>, so you owe Linkwatcher <strong>${esc(money(owed))}</strong>. Payouts are paused until this is paid. To settle it, contact <strong>support@linkwatcher.io</strong> and ask for an invoice: you can pay it by PayPal, Stripe (card) or crypto.`
    : `Your publisher balance is now <strong>${esc(money(data.balanceAfter))}</strong>.`;
  return renderEmail({
    badge: 'Earnings recovered',
    tone: 'red',
    title: `We recovered ${money(data.amount)} of your earnings.`,
    name: data.fullName,
    paragraphs: [
      intro,
      balanceLine,
      data.suspended
        ? '<strong>Your account is suspended</strong> until the amount you owe is paid. Once your invoice is paid, we reactivate your account.'
        : '',
      'If you restore the link or believe this is a mistake, reply to this email with the details and our team will review it.',
    ].filter(Boolean),
    details: [
      data.orderNumber ? ['Order', `#${esc(data.orderNumber)}`] : null,
      data.domainName ? ['Site', esc(data.domainName)] : null,
      ['Amount recovered', esc(money(data.amount))],
      data.reasonLabel ? ['Reason', esc(data.reasonLabel)] : null,
      data.publicNote ? ['Note from our team', safe(data.publicNote)] : null,
      ['Balance now', esc(money(data.balanceAfter))],
    ],
    button: { label: 'View account activity', url: data.activityUrl },
  });
}

/**
 * Repayment received (publisher ledger 'repayment'): the publisher paid back
 * money they owed, outside the platform. Sent only when the admin asks for it.
 */
export function formatRepaymentReceivedEmail(data: {
  fullName?: string | null;
  amount: number;
  methodLabel: string;
  reference?: string | null;
  balanceAfter: number;
  unsuspended?: boolean;
  activityUrl: string;
}) {
  const owed = data.balanceAfter < 0 ? -data.balanceAfter : 0;
  return renderEmail({
    badge: 'Payment received',
    tone: 'green',
    title: `We received your payment of ${money(data.amount)}.`,
    name: data.fullName,
    paragraphs: [
      `Thank you. We received <strong>${esc(money(data.amount))}</strong> by ${esc(data.methodLabel)} and added it to your publisher balance.`,
      owed > 0
        ? `Your balance is now <strong>${esc(money(data.balanceAfter))}</strong>: you still owe <strong>${esc(money(owed))}</strong>. Contact <strong>support@linkwatcher.io</strong> for an invoice for the rest: you can pay it by PayPal, Stripe (card) or crypto.`
        : `Your publisher balance is now <strong>${esc(money(data.balanceAfter))}</strong> and nothing is owed.`,
      data.unsuspended ? '<strong>Your account is active again.</strong> Marketplace orders, offers and payouts work as before.' : '',
    ].filter(Boolean),
    details: [
      ['Amount', esc(money(data.amount))],
      ['Paid by', esc(data.methodLabel)],
      data.reference ? ['Reference', esc(data.reference)] : null,
      ['Balance now', esc(money(data.balanceAfter))],
    ],
    button: { label: 'View account activity', url: data.activityUrl },
  });
}
