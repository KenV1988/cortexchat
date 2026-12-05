'use client';

import { useEffect, useRef, useState } from 'react';
import { api } from '../../lib/client/api';
import type { SourceRow } from '../../lib/client/knowledgeTypes';
import { useT } from '../../lib/i18n/client';

interface Props {
  /** Known from the live stream. */
  sources?: SourceRow[] | undefined;
  /** For a stored reply: how many there are; the list is fetched when opened. */
  count?: number | undefined;
  messageId?: string | undefined;
  /** Markers the model wrote that matched nothing supplied; they were removed from the reply. */
  removedMarkers?: number[] | undefined;
}

interface Passage {
  document: { id: string; filename: string; chunkCount: number };
  focus?: number;
  parts: Array<{ id: number; seq: number; heading: string; where: string; text: string }>;
}

/**
 * The evidence that was placed in a reply's prompt under citation markers,
 * and which markers the reply actually wrote. A marker shows where a
 * statement was taken from; it does not prove the statement is right, and
 * text without a marker is the model's own wording or inference.
 */
export function SourcesPanel({ sources, count, messageId, removedMarkers }: Props) {
  const t = useT();
  const root = useRef<HTMLDetailsElement>(null);
  const [loaded, setLoaded] = useState<SourceRow[] | undefined>();
  const [failed, setFailed] = useState(false);
  const [open, setOpen] = useState<{ n: number; passage?: Passage; error?: string } | undefined>();
  const [wanted, setWanted] = useState<number | undefined>();
  const items = sources ?? loaded;
  const total = items?.length ?? count ?? 0;
  const cited = items?.filter((s) => s.cited).length;

  async function load() {
    if (items || !messageId) return;
    try {
      setLoaded((await api<{ sources: SourceRow[] }>(`/api/messages/${encodeURIComponent(messageId)}/sources`)).sources);
    } catch {
      setFailed(true);
    }
  }

  async function show(source: SourceRow) {
    setOpen({ n: source.n });
    if (!source.documentId || !source.refId) return;
    try {
      const passage = await api<Passage>(`/api/documents/${encodeURIComponent(source.documentId)}/chunks?chunk=${encodeURIComponent(source.refId)}`);
      setOpen({ n: source.n, passage });
    } catch {
      setOpen({ n: source.n, error: t('chat.sources.passageFailed') });
    }
  }

  // A citation marker in the reply was clicked: open the list and that source.
  useEffect(() => {
    if (!messageId) return;
    const onOpen = (event: Event) => {
      const detail = (event as CustomEvent<{ messageId: string; n: number }>).detail;
      if (!detail || detail.messageId !== messageId) return;
      if (root.current) root.current.open = true;
      setWanted(detail.n);
      root.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    };
    window.addEventListener('cortex:open-source', onOpen);
    return () => window.removeEventListener('cortex:open-source', onOpen);
  }, [messageId]);

  useEffect(() => {
    if (wanted === undefined || !items) return;
    const source = items.find((s) => s.n === wanted);
    setWanted(undefined);
    if (source) void show(source);
    // `show` only reads its argument and `t`.
  }, [wanted, items]);

  if (total === 0 && !removedMarkers?.length) return null;

  return (
    <details ref={root} className="text-fg-muted mt-1 px-1 text-xs" onToggle={(e) => (e.currentTarget.open ? void load() : undefined)} data-testid="sources-panel">
      <summary className="hover:text-fg cursor-pointer">
        {t('chat.sources.summary', { count: total })}
        {cited !== undefined ? ` · ${t('chat.sources.citedCount', { count: cited })}` : ''}
      </summary>
      <p className="mt-1">{t('chat.sources.explain')}</p>
      {removedMarkers && removedMarkers.length > 0 && (
        <p className="text-warning mt-1" data-testid="sources-removed">
          {t('chat.sources.removed', { count: removedMarkers.length, markers: removedMarkers.map((n) => `[S${n}]`).join(', ') })}
        </p>
      )}
      {failed && <p>{t('chat.sources.loadFailed')}</p>}
      {items && items.length === 0 && <p>{t('chat.sources.gone')}</p>}
      <ul className="mt-1 space-y-2">
        {items?.map((s) => (
          <li key={s.n} data-testid="source-item" data-cited={s.cited}>
            <button type="button" className="text-fg text-left hover:underline" onClick={() => (open?.n === s.n ? setOpen(undefined) : void show(s))} aria-expanded={open?.n === s.n}>
              <span className="font-mono">[S{s.n}]</span> {s.title}
              {s.where ? ` — ${s.where}` : ''}
            </button>{' '}
            <span className={s.cited ? 'text-success' : ''}>{s.cited ? t('chat.sources.cited') : t('chat.sources.notCited')}</span>
            {open?.n === s.n && (
              <div className="border-line bg-surface-2 mt-1 rounded-md border p-2" data-testid="source-passage">
                {open.error && <p className="text-danger">{open.error}</p>}
                {!open.passage && !open.error && <p className="text-fg whitespace-pre-wrap">{s.snippet}</p>}
                {open.passage?.parts.map((part) => (
                  <div key={part.id} className={`mb-2 last:mb-0 ${part.seq === open.passage?.focus ? 'border-accent border-l-2 pl-2' : 'opacity-70'}`}>
                    <p className="text-2xs">
                      {part.where || t('chat.sources.part', { n: part.seq + 1 })}
                      {' — '}
                      {part.seq === open.passage?.focus ? t('chat.sources.citedPassage') : t('chat.sources.neighbour')}
                    </p>
                    <p className="text-fg whitespace-pre-wrap">{part.text}</p>
                  </div>
                ))}
                {s.url && (
                  <p className="mt-1 break-all">
                    {t('chat.sources.address')} <span className="font-mono">{s.url}</span>
                  </p>
                )}
                {s.documentId && (
                  <p className="mt-1">
                    <a className="underline" href={`/api/documents/${encodeURIComponent(s.documentId)}/file`}>
                      {t('chat.sources.download')}
                    </a>
                  </p>
                )}
              </div>
            )}
          </li>
        ))}
      </ul>
    </details>
  );
}
