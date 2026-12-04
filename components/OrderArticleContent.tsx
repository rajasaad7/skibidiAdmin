'use client';

import { useMemo, useRef, useState } from 'react';
import ReactMarkdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { Check, ChevronDown, Copy } from 'lucide-react';
import { toArticleMarkdown } from '@/lib/article-markdown';

// Styled Markdown for the inline article. Mirrors the app's order page
// (OverviewSection.jsx); react-markdown never renders raw HTML, so user
// supplied content cannot inject markup.
const articleMd: Components = {
  h1: ({ children }) => <h2 className="text-lg font-semibold text-gray-900 mt-5 mb-2 first:mt-0">{children}</h2>,
  h2: ({ children }) => <h2 className="text-lg font-semibold text-gray-900 mt-5 mb-2 first:mt-0">{children}</h2>,
  h3: ({ children }) => <h3 className="text-base font-semibold text-gray-900 mt-4 mb-1.5 first:mt-0">{children}</h3>,
  h4: ({ children }) => <h4 className="text-sm font-semibold text-gray-900 mt-3 mb-1">{children}</h4>,
  p: ({ children }) => <p className="text-sm text-gray-700 leading-relaxed mb-3 last:mb-0">{children}</p>,
  ul: ({ children }) => <ul className="list-disc pl-5 mb-3 space-y-1 text-sm text-gray-700">{children}</ul>,
  ol: ({ children }) => <ol className="list-decimal pl-5 mb-3 space-y-1 text-sm text-gray-700">{children}</ol>,
  li: ({ children }) => <li>{children}</li>,
  strong: ({ children }) => <strong className="font-semibold text-gray-900">{children}</strong>,
  blockquote: ({ children }) => <blockquote className="border-l-2 border-gray-300 pl-3 text-sm text-gray-600 italic mb-3">{children}</blockquote>,
  a: ({ href, children }) => <a href={href} target="_blank" rel="noopener noreferrer nofollow" className="text-blue-600 underline break-all">{children}</a>,
  hr: () => <hr className="my-4 border-gray-200" />,
  code: ({ children }) => <code className="rounded bg-gray-100 px-1 py-0.5 text-xs">{children}</code>,
};

const copyButtonClass =
  'inline-flex items-center gap-1 rounded-full border border-gray-300 bg-white px-3 py-1 text-xs font-medium text-gray-700 hover:bg-gray-50';

// Article sent inline with the order (partner API / AI assistant orders that
// carry no Google Docs link). Read-only.
export default function OrderArticleContent({ content, title }: { content: string; title?: string | null }) {
  const [expanded, setExpanded] = useState(false);
  const [copied, setCopied] = useState<'md' | 'html' | null>(null);
  const articleRef = useRef<HTMLDivElement>(null);

  const markdown: string = useMemo(() => toArticleMarkdown(content, { title: title || null }), [content, title]);
  const words = content.split(/\s+/).filter(Boolean).length;

  // Copy as Markdown (text) or as formatted HTML (for a CMS editor such as
  // WordPress, which keeps headings and links when pasting rich text).
  const copyArticle = async (kind: 'md' | 'html') => {
    try {
      if (kind === 'html' && articleRef.current && typeof ClipboardItem !== 'undefined') {
        await navigator.clipboard.write([
          new ClipboardItem({
            'text/html': new Blob([articleRef.current.innerHTML], { type: 'text/html' }),
            'text/plain': new Blob([articleRef.current.innerText], { type: 'text/plain' }),
          }),
        ]);
      } else {
        await navigator.clipboard.writeText(markdown || content);
      }
      setCopied(kind);
      setTimeout(() => setCopied(null), 2000);
    } catch {
      /* clipboard blocked: the text is selectable */
    }
  };

  return (
    <div>
      <div className="flex flex-wrap items-center justify-between gap-2 mb-1">
        <label className="block text-sm font-medium text-gray-700">
          Article Content
          <span className="ml-2 text-xs font-normal text-gray-500">
            {words.toLocaleString()} words · sent with the order, no Google Docs link
          </span>
        </label>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => copyArticle('html')}
            title="Copies the formatted article (headings, links) for pasting into WordPress or another editor"
            className={copyButtonClass}
          >
            {copied === 'html' ? <Check className="w-3.5 h-3.5 text-green-600" /> : <Copy className="w-3.5 h-3.5" />}
            {copied === 'html' ? 'Copied' : 'Copy for CMS'}
          </button>
          <button
            type="button"
            onClick={() => copyArticle('md')}
            title="Copies the article as Markdown text"
            className={copyButtonClass}
          >
            {copied === 'md' ? <Check className="w-3.5 h-3.5 text-green-600" /> : <Copy className="w-3.5 h-3.5" />}
            {copied === 'md' ? 'Copied' : 'Copy Markdown'}
          </button>
        </div>
      </div>
      <div className="bg-gray-50 border border-gray-300 rounded-lg">
        <div className={`p-4 ${expanded ? '' : 'max-h-72 overflow-hidden relative'}`}>
          <div ref={articleRef}>
            <ReactMarkdown remarkPlugins={[remarkGfm]} components={articleMd}>{markdown}</ReactMarkdown>
          </div>
          {!expanded && (
            <div className="pointer-events-none absolute inset-x-0 bottom-0 h-16 bg-gradient-to-t from-gray-50 to-transparent" />
          )}
        </div>
        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          className="w-full inline-flex items-center justify-center gap-1 border-t border-gray-200 px-4 py-2 text-sm font-medium text-blue-600 hover:bg-blue-50 rounded-b-lg"
        >
          {expanded ? 'Show less' : 'Show full article'}
          <ChevronDown className={`w-4 h-4 transition-transform ${expanded ? 'rotate-180' : ''}`} />
        </button>
      </div>
    </div>
  );
}
