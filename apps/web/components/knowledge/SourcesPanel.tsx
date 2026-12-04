'use client';

import { useState } from 'react';
import { api } from '../../lib/client/api';
import type { SourceRow } from '../../lib/client/knowledgeTypes';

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
  const [loaded, setLoaded] = useState<SourceRow[] | undefined>();
  const [failed, setFailed] = useState(false);
  const [open, setOpen] = useState<{ n: number; passage?: Passage; error?: string } | undefined>();
  const items = sources ?? loaded;
  const total = items?.length ?? count ?? 0;
  if (total === 0 && !removedMarkers?.length) return null;
  const cited = items?.filter((s) => s.cited).length;

  async function load() {
    if (items || !messageId) return;
    try {
      setLoaded((await api<{ sources: SourceRow[] }>(`/api/messages/${encodeURIComponent(messageId)}/sources`)).sources);
    } catch {
      setFailed(true);
    }
  }

  async function openPassage(source: SourceRow) {
    if (open?.n === source.n) {
      setOpen(undefined);
      return;
    }
    if (!source.documentId || !source.refId) {
      setOpen({ n: source.n });
      return;
    }
    setOpen({ n: source.n });
    try {
      const passage = await api<Passage>(`/api/documents/${encodeURIComponent(source.documentId)}/chunks?chunk=${encodeURIComponent(source.refId)}`);
      setOpen({ n: source.n, passage });
    } catch (e) {
      setOpen({ n: source.n, error: e instanceof Error ? e.message : 'The passage could not be opened.' });
    }
  }

  return (
    <details className="mt-1 px-1 text-xs text-[var(--text-muted)]" onToggle={(e) => (e.currentTarget.open ? void load() : undefined)} data-testid="sources-panel">
      <summary className="cursor-pointer">
        Sources supplied to this reply ({total}){cited !== undefined ? ` · ${cited} cited` : ''}
      </summary>
      <p className="mt-1">
        These passages were placed in the prompt. A marker such as [S1] in the reply points at one of them; it shows where a statement comes from, not that the statement is correct. Text without a marker is the model&apos;s own wording or inference.
      </p>
      {removedMarkers && removedMarkers.length > 0 && (
        <p className="mt-1 text-amber-600" data-testid="sources-removed">
          The model wrote {removedMarkers.length === 1 ? 'a marker' : 'markers'} that matched nothing it was given ({removedMarkers.map((n) => `[S${n}]`).join(', ')}). {removedMarkers.length === 1 ? 'It was' : 'They were'} removed from the reply.
        </p>
      )}
      {failed && <p>Could not load the list.</p>}
      {items && items.length === 0 && <p>The documents these sources came from have since been deleted.</p>}
      <ul className="mt-1 space-y-2">
        {items?.map((s) => (
          <li key={s.n} data-testid="source-item" data-cited={s.cited}>
            <button type="button" className="text-left text-[var(--text)] hover:underline" onClick={() => void openPassage(s)} aria-expanded={open?.n === s.n}>
              <span className="font-mono">[S{s.n}]</span> {s.title}
              {s.where ? ` — ${s.where}` : ''}
            </button>{' '}
            <span className={s.cited ? 'text-green-600' : ''}>{s.cited ? 'cited in the reply' : 'supplied, not cited'}</span>
            {open?.n === s.n && (
              <div className="mt-1 rounded-md border border-[var(--border)] bg-[var(--bg-subtle)] p-2" data-testid="source-passage">
                {open.error && <p className="text-red-500">{open.error}</p>}
                {!open.passage && !open.error && <p className="whitespace-pre-wrap text-[var(--text)]">{s.snippet}</p>}
                {open.passage?.parts.map((part) => (
                  <div key={part.id} className={`mb-2 last:mb-0 ${part.seq === open.passage?.focus ? 'border-l-2 border-[var(--accent)] pl-2' : 'opacity-70'}`}>
                    <p className="text-[11px]">
                      {part.where || `part ${part.seq + 1}`}
                      {part.seq === open.passage?.focus ? ' — the cited passage' : ' — neighbouring text'}
                    </p>
                    <p className="whitespace-pre-wrap text-[var(--text)]">{part.text}</p>
                  </div>
                ))}
                {s.url && (
                  <p className="mt-1 break-all">
                    Address: <span className="font-mono">{s.url}</span>
                  </p>
                )}
                {s.documentId && (
                  <p className="mt-1">
                    <a className="underline" href={`/api/documents/${encodeURIComponent(s.documentId)}/file`}>
                      Download the original file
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
