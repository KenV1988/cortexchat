'use client';

import { useEffect, useState } from 'react';
import type { MemoryItem, MemoryKind } from '@cortexchat/core';

const KINDS: MemoryKind[] = ['fact', 'preference', 'project', 'goal', 'summary', 'entity_relation'];

type ListedMemory = Omit<MemoryItem, 'embedding' | 'embeddingModel'> & { indexed: boolean };

interface IndexStatus {
  embeddingModel: string | null;
  backend: string;
  total: number;
  indexed: number;
  pending: number;
  failed: number;
}

async function errorText(res: Response): Promise<string> {
  const body = (await res.json().catch(() => ({}))) as { error?: string };
  return body.error ?? `Request failed (${res.status})`;
}

export function MemoryPanel() {
  const [items, setItems] = useState<ListedMemory[]>([]);
  const [index, setIndex] = useState<IndexStatus | undefined>();
  const [content, setContent] = useState('');
  const [kind, setKind] = useState<MemoryKind>('fact');
  const [error, setError] = useState<string | undefined>();

  async function refresh() {
    try {
      const [list, status] = await Promise.all([fetch('/api/memory'), fetch('/api/memory/index')]);
      if (list.ok) setItems(await list.json());
      else setError(await errorText(list));
      if (status.ok) setIndex(await status.json());
    } catch {
      setError('Could not load memories. Is cortexchat still running?');
    }
  }

  useEffect(() => {
    refresh();
  }, []);

  async function mutate(request: () => Promise<Response>) {
    setError(undefined);
    try {
      const res = await request();
      if (!res.ok) setError(await errorText(res));
    } catch {
      setError('Could not reach cortexchat. Nothing was changed.');
    }
    await refresh();
  }

  async function addItem() {
    if (!content.trim()) return;
    const body = JSON.stringify({ kind, content });
    setContent('');
    await mutate(() => fetch('/api/memory', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body }));
  }

  const removeItem = (id: string) => mutate(() => fetch(`/api/memory?id=${encodeURIComponent(id)}`, { method: 'DELETE' }));
  const rebuildIndex = () => mutate(() => fetch('/api/memory/index', { method: 'POST' }));

  function exportJson() {
    const blob = new Blob([JSON.stringify(items, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'cortexchat-memory-export.json';
    a.click();
    URL.revokeObjectURL(url);
  }

  return (
    <div>
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <select
          value={kind}
          aria-label="Memory kind"
          onChange={(e) => setKind(e.target.value as MemoryKind)}
          className="rounded-md border border-[var(--border)] bg-[var(--bg)] px-2 py-1 text-sm"
        >
          {KINDS.map((k) => (
            <option key={k} value={k}>
              {k}
            </option>
          ))}
        </select>
        <input
          value={content}
          aria-label="New memory"
          onChange={(e) => setContent(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') addItem();
          }}
          placeholder="Add a memory manually (e.g. 'prefers concise answers')"
          className="min-w-64 flex-1 rounded-md border border-[var(--border)] bg-[var(--bg)] px-2 py-1 text-sm"
        />
        <button onClick={addItem} className="rounded-md bg-[var(--accent)] px-3 py-1 text-sm text-white">
          Add
        </button>
        <button onClick={exportJson} className="rounded-md border border-[var(--border)] px-3 py-1 text-sm">
          Export JSON
        </button>
      </div>

      {error && (
        <p role="alert" className="mb-2 text-sm text-red-500">
          {error}
        </p>
      )}

      {index && (
        <p className="mb-2 text-xs text-[var(--text-muted)]">
          {index.embeddingModel
            ? `Semantic search: ${index.indexed} of ${index.total} indexed with ${index.embeddingModel}` +
              (index.pending ? `, ${index.pending} waiting` : '') +
              (index.failed ? `, ${index.failed} failed` : '') +
              '. '
            : `Semantic search is off (${index.backend}). `}
          Every memory is always found by keyword, indexed or not.{' '}
          <button onClick={rebuildIndex} className="underline">
            Rebuild index
          </button>
        </p>
      )}

      {items.length === 0 && <p className="text-sm text-[var(--text-muted)]">No memories stored yet.</p>}

      <ul className="divide-y divide-[var(--border)] rounded-md border border-[var(--border)]">
        {items.map((item) => (
          <li key={item.id} className="flex items-center justify-between gap-2 px-3 py-2 text-sm">
            <div className="min-w-0">
              <span className="mr-2 rounded bg-[var(--bg-subtle)] px-1.5 py-0.5 text-xs">{item.kind}</span>
              <span className="break-words">{item.content}</span>
              <span className="ml-2 text-xs text-[var(--text-muted)]">
                score {item.score.toFixed(2)} · {item.indexed ? 'indexed' : 'keyword only'}
              </span>
            </div>
            <button onClick={() => removeItem(item.id)} className="shrink-0 text-xs text-[var(--text-muted)] hover:text-red-500">
              Forget
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}
