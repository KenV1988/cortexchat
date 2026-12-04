'use client';

import Link from 'next/link';
import { useState } from 'react';
import { api } from '../../lib/client/api';
import { REASON_LABEL, type UsedMemory } from '../../lib/client/memoryTypes';

interface Props {
  /** Known from the live stream. */
  used?: UsedMemory[] | undefined;
  /** For a stored reply: how many there are; the list is fetched when opened. */
  count?: number | undefined;
  messageId?: string | undefined;
}

/**
 * The memories that were placed in a reply's prompt. This is a record of
 * what the model was given — not a claim about what it relied on, which
 * cannot be measured.
 */
export function MemoryUsed({ used, count, messageId }: Props) {
  const [loaded, setLoaded] = useState<UsedMemory[] | undefined>();
  const [failed, setFailed] = useState(false);
  const items = used ?? loaded;
  const n = items?.length ?? count ?? 0;
  if (n === 0) return null;

  async function load() {
    if (items || !messageId) return;
    try {
      setLoaded((await api<{ memories: UsedMemory[] }>(`/api/messages/${encodeURIComponent(messageId)}/memories`)).memories);
    } catch {
      setFailed(true);
    }
  }

  return (
    <details className="mt-1 px-1 text-xs text-[var(--text-muted)]" onToggle={(e) => (e.currentTarget.open ? void load() : undefined)} data-testid="memory-used">
      <summary className="cursor-pointer">
        Memory supplied to this reply ({n})
      </summary>
      <p className="mt-1">These were placed in the prompt. Whether the model actually relied on them cannot be measured.</p>
      {failed && <p>Could not load the list.</p>}
      {items && items.length === 0 && <p>The memories that were supplied have since been deleted.</p>}
      <ul className="mt-1 space-y-1">
        {items?.map((m) => (
          <li key={m.id}>
            <Link href={`/memory#${encodeURIComponent(m.id)}`} className="text-[var(--text)] hover:underline">
              {m.content.length > 200 ? `${m.content.slice(0, 200)}…` : m.content}
            </Link>{' '}
            <span>
              — {m.historical ? 'supplied as history (no longer true); ' : ''}
              {m.reasons.map((r) => REASON_LABEL[r] ?? r).join(', ')}
              {m.projectName ? `; project ${m.projectName}` : ''}
            </span>
          </li>
        ))}
      </ul>
    </details>
  );
}
