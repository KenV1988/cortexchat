'use client';

import { Check, Copy, ImageOff } from 'lucide-react';
import { memo, useState, type ReactNode } from 'react';
import ReactMarkdown, { type Components } from 'react-markdown';
import rehypeHighlight from 'rehype-highlight';
import remarkGfm from 'remark-gfm';
import { useT } from '../../lib/i18n/client';

interface HastNode {
  type: string;
  value?: string;
  tagName?: string;
  properties?: Record<string, unknown>;
  children?: HastNode[];
}

function textOf(node: HastNode | undefined): string {
  if (!node) return '';
  if (node.type === 'text') return node.value ?? '';
  return (node.children ?? []).map(textOf).join('');
}

const MARKER = /\[S(\d{1,3})\]/g;

/**
 * Turns citation markers ([S1]) in prose into <cite data-n> elements so they
 * can be drawn as chips. Code is left alone. The markers were already
 * validated by the application before the reply was stored.
 */
function rehypeCitations() {
  const walk = (node: HastNode) => {
    if (!node.children || node.tagName === 'code' || node.tagName === 'pre') return;
    const next: HastNode[] = [];
    for (const child of node.children) {
      if (child.type !== 'text' || !child.value || !child.value.includes('[S')) {
        walk(child);
        next.push(child);
        continue;
      }
      let last = 0;
      for (const match of child.value.matchAll(MARKER)) {
        const at = match.index ?? 0;
        if (at > last) next.push({ type: 'text', value: child.value.slice(last, at) });
        next.push({ type: 'element', tagName: 'cite', properties: { dataN: match[1] }, children: [{ type: 'text', value: `S${match[1]}` }] });
        last = at + match[0].length;
      }
      if (last < child.value.length) next.push({ type: 'text', value: child.value.slice(last) });
    }
    node.children = next;
  };
  return (tree: HastNode) => walk(tree);
}

function CodeBlock({ node, children }: { node?: HastNode | undefined; children?: ReactNode }) {
  const t = useT();
  const [copied, setCopied] = useState(false);
  const code = node?.children?.find((c) => c.tagName === 'code');
  const classes = (code?.properties?.className as string[] | undefined) ?? [];
  const language = classes.find((c) => c.startsWith('language-'))?.slice(9) ?? '';
  const copy = () => {
    void navigator.clipboard.writeText(textOf(code).replace(/\n$/, '')).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    });
  };
  return (
    <div className="border-line bg-code my-2.5 overflow-hidden rounded-lg border" data-testid="code-block">
      <div className="border-line text-fg-muted flex h-8 items-center justify-between border-b pr-1 pl-3 text-xs">
        <span className="font-mono">{language || t('chat.code')}</span>
        <button type="button" onClick={copy} className="hover:bg-surface-3 hover:text-fg flex h-6 items-center gap-1 rounded-sm px-1.5" data-testid="copy-code">
          {copied ? <Check size={13} aria-hidden /> : <Copy size={13} aria-hidden />}
          <span aria-live="polite">{copied ? t('common.copied') : t('chat.copyCode')}</span>
        </button>
      </div>
      <pre className="!my-0 !rounded-none !border-0">{children}</pre>
    </div>
  );
}

function SafeImage({ src, alt }: { src?: unknown; alt?: string | undefined }) {
  const t = useT();
  const url = typeof src === 'string' ? src : '';
  // Only pictures the app itself serves are loaded; the Content-Security-Policy refuses the rest anyway.
  if (url.startsWith('/') || url.startsWith('blob:') || url.startsWith('data:image/')) {
    // eslint-disable-next-line @next/next/no-img-element
    return <img src={url} alt={alt ?? ''} loading="lazy" />;
  }
  return (
    <span className="border-line bg-surface-2 text-fg-muted inline-flex max-w-full items-center gap-1.5 rounded-md border px-2 py-1 text-sm" data-testid="remote-image">
      <ImageOff size={14} className="shrink-0" aria-hidden />
      <span className="min-w-0 break-all">
        {t('chat.remoteImage')}
        {alt ? `: ${alt}` : ''}
        {url ? ` (${url.slice(0, 200)})` : ''}
      </span>
    </span>
  );
}

function makeComponents(onCite: ((n: number) => void) | undefined): Components {
  return {
    pre: ({ node, children }) => <CodeBlock node={node as unknown as HastNode}>{children}</CodeBlock>,
    table: ({ children }) => (
      <div className="table-wrap my-2.5 overflow-x-auto">
        <table className="!my-0 !table w-max min-w-full">{children}</table>
      </div>
    ),
    img: ({ src, alt }) => <SafeImage src={src} alt={alt} />,
    a: ({ href, children }) => (
      <a href={href} target="_blank" rel="noopener noreferrer">
        {children}
      </a>
    ),
    cite: ({ node, children }) => {
      const n = Number((node as unknown as HastNode | undefined)?.properties?.dataN);
      if (!Number.isFinite(n) || n <= 0) return <cite>{children}</cite>;
      return (
        <button
          type="button"
          onClick={() => onCite?.(n)}
          data-testid="citation"
          className="bg-accent-soft text-accent-fg hover:bg-accent hover:text-fg-on-accent mx-0.5 inline-flex h-[1.15rem] min-w-[1.4rem] items-center justify-center rounded-sm px-1 align-[0.1em] font-sans text-2xs font-semibold not-italic"
        >
          {children}
        </button>
      );
    },
  };
}

const REMARK = [remarkGfm];
const REHYPE = [rehypeHighlight, rehypeCitations] as never;

/** A reply's text rendered as Markdown. Memoized: it re-renders only when its own text changes. */
export const Markdown = memo(function Markdown({ content, onCite }: { content: string; onCite?: ((n: number) => void) | undefined }) {
  return (
    <div className="prose-chat">
      <ReactMarkdown remarkPlugins={REMARK} rehypePlugins={REHYPE} components={makeComponents(onCite)}>
        {content}
      </ReactMarkdown>
    </div>
  );
});
