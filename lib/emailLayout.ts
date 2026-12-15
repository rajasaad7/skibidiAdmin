// The email layout of Linkwatcher (the design the owner chose on 2026-12-15):
// a TypeScript port of renderEmail in App-Linkwatcher/src/lib/emailLayout.js.
// Keep the markup of the copies in step. Differences from the app copy: no
// unsubscribe links (the fine print links to the notification settings, where
// every kind can be turned off).
//
// Text that comes from people or from the database must be passed through
// esc() by the caller before it goes into an HTML slot; plain text slots
// (title, preheader, badge, button labels, detail labels) are escaped here.

const ASSETS = 'https://app.linkwatcher.io/email';
export const NOTIFICATION_SETTINGS_URL = 'https://app.linkwatcher.io/settings/notifications';

export const esc = (value: unknown): string =>
  String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

type Tone = 'blue' | 'green' | 'amber' | 'red' | 'gray';

const TONES: Record<Tone, [string, string]> = {
  blue: ['#1D54C3', '#eaf1ff'],
  green: ['#15803d', '#e7f6ec'],
  amber: ['#a15c07', '#fff4dc'],
  red: ['#b42318', '#fdecea'],
  gray: ['#57606a', '#f0f1f4'],
};

const P = 'margin:0 0 26px; font-size:17px; line-height:28px; color:#24292f;';
const BOX = 'background-color:#f7f8fb; border:1px solid #ebebef; border-radius:12px;';
const row = (content: string, padding = '0 56px') => `
    <tr><td class="px" style="padding: ${padding};">${content}
    </td></tr>`;

export interface EmailButton {
  label: string;
  url: string;
}

export interface EmailBox {
  title: string;
  text?: string;
  note?: string;
}

export interface RenderEmailOptions {
  /** Preview text in the inbox (plain text). */
  preheader?: string;
  /** Small label above the headline (plain text). */
  badge?: string;
  /** Badge colour. */
  tone?: Tone;
  /** Headline (plain text). */
  title: string;
  /** First name for "Hi <name>,"; null leaves the greeting out. */
  name?: string | null;
  /** Body paragraphs (HTML). */
  paragraphs?: string[];
  /** A block of the caller's own HTML after the paragraphs (trusted). */
  html?: string;
  /** A code to copy, shown large (plain text). */
  code?: string;
  /** Heading of the details box (plain text). */
  detailsTitle?: string;
  /** Label (plain text) and value (HTML) rows. */
  details?: Array<[string, string] | null | undefined | false>;
  /** Check list (HTML). */
  items?: string[];
  /** Feature boxes (HTML). */
  boxes?: EmailBox[];
  /** Main button. */
  button?: EmailButton;
  /** Show the main button's address as a copyable link. */
  linkFallback?: boolean;
  /** Paragraphs after the button (HTML). */
  after?: string[];
  secondaryButton?: EmailButton;
  /** Extra fine print paragraphs (HTML). */
  finePrint?: string[];
  /** The recipient (kept for the shape of the options; the line is the same for every admin email). */
  recipient?: { email?: string } | null;
  /** Replaces the "You get this email because..." sentence (HTML). */
  reason?: string;
  /** false leaves out "Manage notification settings". */
  settingsLink?: boolean;
}

const primaryButton = ({ label, url }: EmailButton) => `
      <table role="presentation" cellpadding="0" cellspacing="0" border="0" class="btn">
        <tr><td align="center" bgcolor="#2456cc" style="background-color:#2456cc; background-image:linear-gradient(90deg,#3B82F6,#1D54C3); border-radius:28px;">
          <a href="${esc(url)}" target="_blank" style="display:inline-block; padding:16px 38px; font-size:17px; font-weight:600; color:#ffffff; text-decoration:none; border-radius:28px;">${esc(label)}</a>
        </td></tr>
      </table>`;

const secondaryButtonHtml = ({ label, url }: EmailButton) => `
      <table role="presentation" cellpadding="0" cellspacing="0" border="0" class="btn">
        <tr><td align="center" style="border:1px solid #d0d3d9; border-radius:28px;">
          <a href="${esc(url)}" target="_blank" style="display:inline-block; padding:15px 36px; font-size:17px; font-weight:600; color:#1f2328; text-decoration:none; border-radius:28px;">${esc(label)}</a>
        </td></tr>
      </table>`;

// Why the person gets this email, with the link to the notification settings.
const subscriptionLine = (recipient: RenderEmailOptions['recipient'], reason: string | undefined, settingsLink = true) => {
  const manage = settingsLink
    ? ` <a href="${NOTIFICATION_SETTINGS_URL}" style="color:#57606a; text-decoration:underline;">Manage notification settings</a>`
    : '';
  void recipient;
  const why = reason || 'You get this email because of your Linkwatcher account. You can turn these emails off at any time.';
  return `${why}${manage}`;
};

export function renderEmail(o: RenderEmailOptions): string {
  const [toneText, toneBg] = TONES[o.tone || 'blue'] || TONES.blue;
  const paragraphs = o.paragraphs || [];
  const blocks: string[] = [];

  if (o.name !== null) {
    const name = String(o.name ?? '').trim().split(/\s+/)[0] || 'there';
    blocks.push(`<p style="${P}">Hi ${esc(name)},</p>`);
  }
  paragraphs.forEach((html) => blocks.push(`<p style="${P}">${html}</p>`));

  const sections: string[] = [];
  if (blocks.length) sections.push(row(`\n      ${blocks.join('\n      ')}`, '0 56px 4px'));

  if (o.html) sections.push(row(`\n      ${o.html}`, '0 56px 30px'));

  if (o.code) {
    sections.push(
      row(
        `
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="${BOX}">
        <tr><td align="center" style="padding:24px 22px; font-size:32px; line-height:40px; font-weight:800; letter-spacing:8px; color:#1f2328; font-family:'SFMono-Regular', Menlo, Consolas, monospace;">${esc(o.code)}</td></tr>
      </table>`,
        '0 56px 30px'
      )
    );
  }

  if (o.details?.length) {
    const rows = (o.details.filter(Boolean) as Array<[string, string]>)
      .map(
        ([label, value], index) => `
          <tr>
            <td valign="top" style="padding:${index ? '10px' : '0'} 12px 0 0; font-size:14px; line-height:22px; color:#57606a; white-space:nowrap;">${esc(label)}</td>
            <td valign="top" style="padding:${index ? '10px' : '0'} 0 0; font-size:15px; line-height:22px; color:#1f2328; font-weight:600; word-break:break-word;">${value}</td>
          </tr>`
      )
      .join('');
    sections.push(
      row(
        `
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="${BOX}">
        <tr><td style="padding:20px 22px;">
          ${o.detailsTitle ? `<p style="margin:0 0 12px; font-size:16px; line-height:24px; color:#1f2328; font-weight:700;">${esc(o.detailsTitle)}</p>` : ''}
          <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">${rows}
          </table>
        </td></tr>
      </table>`,
        '0 56px 30px'
      )
    );
  }

  if (o.items?.length) {
    const items = o.items
      .map(
        (html) => `
          <tr>
            <td valign="top" style="padding:0 10px 10px 0; font-size:15px; line-height:24px; color:#1D54C3; font-weight:700;">&#10003;</td>
            <td valign="top" style="padding:0 0 10px; font-size:15px; line-height:24px; color:#24292f;">${html}</td>
          </tr>`
      )
      .join('');
    sections.push(
      row(
        `
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="${BOX}">
        <tr><td style="padding:20px 22px 10px;">
          <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">${items}
          </table>
        </td></tr>
      </table>`,
        '0 56px 30px'
      )
    );
  }

  if (o.boxes?.length) {
    const boxes = o.boxes
      .map(
        (box) => `
        <tr><td style="padding:0 0 14px;">
          <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="${BOX}">
            <tr><td style="padding:20px 22px;">
              <p style="margin:0${box.text || box.note ? ' 0 6px' : ''}; font-size:16px; line-height:24px; color:#1f2328; font-weight:700;">${box.title}</p>
              ${box.text ? `<p style="margin:0${box.note ? ' 0 12px' : ''}; font-size:15px; line-height:24px; color:#57606a;">${box.text}</p>` : ''}
              ${box.note ? `<p style="margin:0; font-size:14px; line-height:22px; color:#1D54C3; font-style:italic;">${box.note}</p>` : ''}
            </td></tr>
          </table>
        </td></tr>`
      )
      .join('');
    sections.push(
      row(
        `
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">${boxes}
      </table>`,
        '0 56px 16px'
      )
    );
  }

  if (o.button?.url) {
    sections.push(row(primaryButton(o.button), o.linkFallback ? '4px 56px 24px' : '4px 56px 40px'));
    if (o.linkFallback) {
      sections.push(
        row(
          `
      <p style="margin:0 0 8px; font-size:14px; line-height:22px; color:#57606a;">Button not working? Copy this link into your browser:</p>
      <p style="margin:0; font-size:13px; line-height:20px; word-break:break-all;"><a href="${esc(o.button.url)}" style="color:#1D54C3; text-decoration:underline;">${esc(o.button.url)}</a></p>`,
          '0 56px 40px'
        )
      );
    }
  }

  if (o.after?.length) {
    sections.push(
      row(`\n      ${o.after.map((html) => `<p style="${P}">${html}</p>`).join('\n      ')}`, '0 56px 4px')
    );
  }

  if (o.secondaryButton?.url) sections.push(row(secondaryButtonHtml(o.secondaryButton), '0 56px 48px'));

  const finePrint = [...(o.finePrint || []), subscriptionLine(o.recipient, o.reason, o.settingsLink !== false)];

  return `<!DOCTYPE html>
<html lang="en" xmlns="http://www.w3.org/1999/xhtml">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="X-UA-Compatible" content="IE=edge">
<title>Linkwatcher</title>
<style>
  body, table, td, a { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; }
  @media only screen and (max-width: 640px) {
    .container { width: 100% !important; }
    .px { padding-left: 28px !important; padding-right: 28px !important; }
    .h1 { font-size: 30px !important; line-height: 36px !important; }
    .btn a { display: block !important; }
  }
</style>
</head>
<body style="margin:0; padding:0; background-color:#f7f7f9;">

<div style="display:none; max-height:0; overflow:hidden; mso-hide:all;">
  ${esc(o.preheader || o.title || '')}&nbsp;&#8199;&#847;&nbsp;&#8199;&#847;&nbsp;&#8199;&#847;&nbsp;&#8199;&#847;&nbsp;&#8199;&#847;
</div>

<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="#f7f7f9">
<tr><td align="center" style="padding: 40px 16px;">

  <table role="presentation" class="container" width="600" cellpadding="0" cellspacing="0" border="0" bgcolor="#ffffff" style="width:600px; max-width:600px; background-color:#ffffff; border-radius:16px; border:1px solid #ebebef;">

    <tr><td class="px" style="padding: 48px 56px 32px;">
      <img src="${ASSETS}/linkwatcher-mark.png" width="42" height="38" alt="Linkwatcher" style="display:block; border:0;">
    </td></tr>
${
  o.badge
    ? row(
        `
      <span style="display:inline-block; padding:6px 14px; font-size:12px; line-height:16px; font-weight:700; letter-spacing:0.6px; text-transform:uppercase; color:${toneText}; background-color:${toneBg}; border-radius:20px;">${esc(o.badge)}</span>`,
        '0 56px 16px'
      )
    : ''
}
${row(
  `
      <h1 class="h1" style="margin:0; font-size:38px; line-height:44px; color:#1f2328; font-weight:800; letter-spacing:-1px;">${esc(o.title || '')}</h1>`,
  '0 56px 28px'
)}
${sections.join('\n')}

    <tr><td class="px" style="padding: 0 56px;"><div style="border-top:1px solid #e8e8ec; font-size:0; line-height:0;">&nbsp;</div></td></tr>

    <tr><td class="px" style="padding: 32px 56px 8px;">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
        <tr>
          <td align="left" valign="middle">
            <img src="${ASSETS}/linkwatcher-logo.png" width="152" height="21" alt="Linkwatcher" style="display:block; border:0;">
          </td>
        </tr>
        <tr>
          <td align="left" valign="middle" style="padding-top:18px; font-size:13px; line-height:24px;">
            <a href="https://www.linkedin.com/company/linkwatcher-io" style="color:#57606a; text-decoration:none; font-weight:600; white-space:nowrap;">LinkedIn</a>&nbsp;<span style="color:#d0d3d9;">&bull;</span>
            <a href="https://x.com/linkwatcher_io" style="color:#57606a; text-decoration:none; font-weight:600; white-space:nowrap;">X</a>&nbsp;<span style="color:#d0d3d9;">&bull;</span>
            <a href="https://www.facebook.com/linkwatcher.io" style="color:#57606a; text-decoration:none; font-weight:600; white-space:nowrap;">Facebook</a>&nbsp;<span style="color:#d0d3d9;">&bull;</span>
            <a href="https://www.instagram.com/linkwatcher.io" style="color:#57606a; text-decoration:none; font-weight:600; white-space:nowrap;">Instagram</a>&nbsp;<span style="color:#d0d3d9;">&bull;</span>
            <a href="https://www.tiktok.com/@linkwatcher.io" style="color:#57606a; text-decoration:none; font-weight:600; white-space:nowrap;">TikTok</a>
          </td>
        </tr>
      </table>
    </td></tr>

    <tr><td class="px" style="padding: 20px 56px 28px;">
      <p style="margin:0 0 4px; font-size:14px; line-height:22px; color:#57606a;">
        Linkwatcher<br>
        7901 4th Street North<br>
        St. Petersburg, FL 33702
      </p>
    </td></tr>

    <tr><td class="px" style="padding: 0 56px;"><div style="border-top:1px solid #e8e8ec; font-size:0; line-height:0;">&nbsp;</div></td></tr>

    <tr><td class="px" style="padding: 24px 56px 44px;">
${finePrint
  .map(
    (html, index) =>
      `      <p style="margin:0${index < finePrint.length - 1 ? ' 0 10px' : ''}; font-size:13px; line-height:20px; color:#8b949e;">${html}</p>`
  )
  .join('\n')}
    </td></tr>

  </table>

</td></tr>
</table>
</body>
</html>`;
}
