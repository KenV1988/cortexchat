'use client';

import 'katex/dist/katex.min.css';
import { Check, Copy, ImageOff, X } from 'lucide-react';
import { memo, useMemo, type ReactElement, type ReactNode } from 'react';
import ReactMarkdown, { type Components } from 'react-markdown';
import { useCopy } from '../../lib/client/clipboard';
import { REHYPE_PLUGINS, REMARK_PLUGINS, textOf, type HastNode } from '../../lib/client/markdownPlugins';
import { prepareMath } from '../../lib/client/mathText';
import { useT } from '../../lib/i18n/client';

/** Code blocks with at least this many lines get a second copy button at their end. */
const LONG_CODE_LINES = 20;

function CodeBlock({ node, children }: { node?: HastNode | undefined; children?: ReactNode }) {
  const t = useT();
  const { state, copy } = useCopy();
  const code = node?.children?.find((c) => c.tagName === 'code');
  const classes = (code?.properties?.className as string[] | undefined) ?? [];
  const language = classes.find((c) => c.startsWith('language-'))?.slice(9) ?? '';
  const source = textOf(code).replace(/\n$/, '');
  const long = source.split('\n').length >= LONG_CODE_LINES;
  const label = state === 'copied' ? t('common.copied') : state === 'failed' ? t('chat.copyFailed') : t('chat.copyCode');
  const icon = state === 'copied' ? <Check size={13} aria-hidden /> : state === 'failed' ? <X size={13} aria-hidden /> : <Copy size={13} aria-hidden />;
  return (
    // overflow-clip (not hidden) keeps the header sticky while a long block scrolls past.
    <div className="border-line bg-code my-2.5 overflow-clip rounded-lg border" data-testid="code-block">
      <div data-find-skip className="border-line text-fg-muted bg-code sticky top-0 z-[1] flex h-8 items-center justify-between border-b pr-1 pl-3 text-xs">
        <span className="font-mono">{language || t('chat.code')}</span>
        <button type="button" onClick={() => copy(source)} className="hover:bg-surface-3 hover:text-fg flex h-6 items-center gap-1 rounded-sm px-1.5" data-testid="copy-code" data-state={state}>
          {icon}
          <span aria-live="polite">{label}</span>
        </button>
      </div>
      <pre className="!my-0 !rounded-none !border-0">{children}</pre>
      {long && (
        <div data-find-skip className="border-line text-fg-muted flex h-8 items-center justify-end border-t pr-1 text-xs">
          <button type="button" onClick={() => copy(source)} className="hover:bg-surface-3 hover:text-fg flex h-6 items-center gap-1 rounded-sm px-1.5" data-testid="copy-code-end" data-state={state}>
            {icon}
            <span>{label}</span>
          </button>
        </div>
      )}
    </div>
  );
}

function SafeImage({ src, alt }: { src?: unknown; alt?: string | undefined }) {
  const t = useT();
  const url = typeof src === 'string' ? src : '';
  // Only pictures the app itself serves are loaded; the Content-Security-Policy refuses the rest anyway.
  if (url.startsWith('/') || url.startsWith('blob:') || url.startsWith('data:image/')) {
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

/** A citation chip opens its source in the message it belongs to (the row carries `data-message-id`). */
function openSource(button: HTMLElement, n: number) {
  const messageId = button.closest<HTMLElement>('[data-message-id]')?.dataset.messageId;
  if (messageId) window.dispatchEvent(new CustomEvent('cortex:open-source', { detail: { messageId, n } }));
}

/** The same for every message, so a rendered reply can be cached and reused. */
const COMPONENTS: Components = {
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
        onClick={(event) => openSource(event.currentTarget, n)}
        data-testid="citation"
        className="bg-accent-soft text-accent-fg hover:bg-accent hover:text-fg-on-accent mx-0.5 inline-flex h-[1.15rem] min-w-[1.4rem] items-center justify-center rounded-sm px-1 align-[0.1em] font-sans text-2xs font-semibold not-italic"
      >
        {children}
      </button>
    );
  },
};

/**
 * Parsed replies, newest last. In a long conversation rows leave and
 * re-enter the page as it scrolls; a finished reply is parsed (Markdown,
 * math, highlighting) once and its React elements are reused. Text that is
 * still streaming is never cached.
 */
const CACHE_SIZE = 400;
const rendered = new Map<string, ReactElement>();
function renderMarkdown(text: string, cache: boolean): ReactElement {
  const hit = cache ? rendered.get(text) : undefined;
  if (hit) {
    rendered.delete(text);
    rendered.set(text, hit);
    return hit;
  }
  // react-markdown's synchronous renderer is a plain function (no hooks), so its output can be kept.
  const element = ReactMarkdown({ remarkPlugins: REMARK_PLUGINS, rehypePlugins: REHYPE_PLUGINS, components: COMPONENTS, children: prepareMath(text) }) as ReactElement;
  if (cache) {
    rendered.set(text, element);
    if (rendered.size > CACHE_SIZE) rendered.delete(rendered.keys().next().value!);
  }
  return element;
}

/**
 * A reply's text rendered as Markdown, with math typeset by KaTeX (no
 * HTML from the text is ever rendered as HTML). Memoized: it re-renders
 * only when its own text changes.
 */
export const Markdown = memo(function Markdown({ content, streaming = false }: { content: string; streaming?: boolean | undefined }) {
  const element = useMemo(() => renderMarkdown(content, !streaming), [content, streaming]);
  return (
    // Display math scrolls sideways on its own instead of widening the page.
    <div className="prose-chat [&_.katex-display]:overflow-x-auto [&_.katex-display]:overflow-y-hidden [&_.katex-display]:py-1 [&_.katex-error]:font-mono [&_.katex-error]:text-sm">{element}</div>
  );
});
