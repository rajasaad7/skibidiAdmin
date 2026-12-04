// Ported from App-Linkwatcher src/lib/orders/articleMarkdown.js (render-time part). Keep in sync.
// @ts-nocheck
// Inline article text (orders placed from an AI assistant or the partner API)
// is stored and rendered as Markdown. Assistants are asked to send Markdown,
// but plain text (the first Claude-web order) and HTML (ChatGPT tends to)
// still arrive. normalizeArticleContent turns both into Markdown at write
// time; toArticleMarkdown does the same at render time for legacy rows.

const MARKDOWN_MARKERS = /(^|\n)\s*(#{1,6}\s|[-*+]\s|\d+\.\s|>\s)|\*\*[^*]+\*\*|\[[^\]]+\]\([^)]+\)/;
const HTML_MARKERS = /<\s*(p|h[1-6]|br|ul|ol|li|strong|b|em|i|a|div|blockquote|span)\b[^>]*>/i;

export function looksLikeMarkdown(text) {
  return MARKDOWN_MARKERS.test(text || '');
}

export function looksLikeHtml(text) {
  return HTML_MARKERS.test(text || '');
}

function decodeEntities(s) {
  return s
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'");
}

// Minimal HTML -> Markdown for article markup (headings, paragraphs, lists,
// emphasis, links, quotes). Everything else is stripped to its text.
export function htmlToMarkdown(html) {
  let s = String(html || '').replace(/\r\n/g, '\n');
  s = s.replace(/<\s*(script|style)\b[^>]*>[\s\S]*?<\s*\/\s*\1\s*>/gi, '');
  s = s.replace(/<!--[\s\S]*?-->/g, '');
  s = s.replace(/<\s*br\s*\/?>/gi, '  \n');
  s = s.replace(/<\s*h([1-6])\b[^>]*>([\s\S]*?)<\s*\/\s*h\1\s*>/gi, (_, n, inner) => `\n\n${'#'.repeat(Math.min(Math.max(Number(n), 2), 4))} ${inner.replace(/\s+/g, ' ').trim()}\n\n`);
  s = s.replace(/<\s*(strong|b)\b[^>]*>([\s\S]*?)<\s*\/\s*\1\s*>/gi, (_, __, inner) => `**${inner.trim()}**`);
  s = s.replace(/<\s*(em|i)\b[^>]*>([\s\S]*?)<\s*\/\s*\1\s*>/gi, (_, __, inner) => `*${inner.trim()}*`);
  s = s.replace(/<\s*a\b[^>]*href\s*=\s*["']([^"']+)["'][^>]*>([\s\S]*?)<\s*\/\s*a\s*>/gi, (_, href, inner) => `[${inner.replace(/\s+/g, ' ').trim()}](${href})`);
  s = s.replace(/<\s*li\b[^>]*>([\s\S]*?)<\s*\/\s*li\s*>/gi, (_, inner) => `\n- ${inner.replace(/\s+/g, ' ').trim()}`);
  s = s.replace(/<\s*\/?\s*(ul|ol)\b[^>]*>/gi, '\n\n');
  s = s.replace(/<\s*blockquote\b[^>]*>([\s\S]*?)<\s*\/\s*blockquote\s*>/gi, (_, inner) => `\n\n> ${inner.replace(/\s+/g, ' ').trim()}\n\n`);
  s = s.replace(/<\s*\/\s*(p|div|section|article)\s*>/gi, '\n\n');
  s = s.replace(/<\s*(p|div|section|article)\b[^>]*>/gi, '\n\n');
  s = s.replace(/<[^>]+>/g, '');
  s = decodeEntities(s);
  s = s.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n');
  return s.trim();
}

// A standalone short line between blank lines, without sentence punctuation
// at the end, is a section heading in plain prose.
function isPlainHeading(line) {
  const t = line.trim();
  if (!t || t.length > 90) return false;
  if (/[.!?,;:]$/.test(t)) return false;
  if (t.split(/\s+/).length > 12) return false;
  if (/^https?:\/\//i.test(t)) return false;
  return true;
}

function stripLeadingTitle(markdown, title) {
  if (!title) return markdown;
  const t = String(title).trim().toLowerCase();
  const lines = markdown.split('\n');
  const first = (lines[0] || '').replace(/^#{1,6}\s*/, '').replace(/^\*\*|\*\*$/g, '').trim().toLowerCase();
  if (first && first === t) return lines.slice(1).join('\n').trim();
  return markdown;
}

export function toArticleMarkdown(text: string, { title = null }: { title?: string | null } = {}): string {
  let raw = String(text || '').replace(/\r\n/g, '\n').trim();
  if (!raw) return '';
  if (looksLikeHtml(raw)) raw = htmlToMarkdown(raw);
  if (looksLikeMarkdown(raw)) return stripLeadingTitle(raw, title);

  const blocks = raw.split(/\n{2,}/).map((b) => b.trim()).filter(Boolean);
  const out = [];
  blocks.forEach((block, i) => {
    const singleLine = !block.includes('\n');
    if (i === 0 && title && singleLine && block.toLowerCase() === String(title).trim().toLowerCase()) return; // title is shown above the article
    if (singleLine && isPlainHeading(block) && blocks.length > 1 && i < blocks.length - 1) {
      out.push(`## ${block}`);
    } else {
      // Single newlines inside a block are soft wraps in plain text.
      out.push(block.replace(/\n(?!\n)/g, '  \n'));
    }
  });
  return out.join('\n\n');
}

