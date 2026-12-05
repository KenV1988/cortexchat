'use client';

import Link from 'next/link';
import { useState } from 'react';
import { api } from '../../lib/client/api';
import type { UsedMemory } from '../../lib/client/memoryTypes';
import type { MessageKey } from '../../lib/i18n';
import { useT } from '../../lib/i18n/client';

interface Props {
  /** Known from the live stream. */
  used?: UsedMemory[] | undefined;
  /** For a stored reply: how many there are; the list is fetched when opened. */
  count?: number | undefined;
  messageId?: string | undefined;
}

const REASONS = new Set(['standing', 'keyword', 'identifier', 'meaning', 'entity', 'related', 'project', 'time', 'topic', 'conflict']);

/**
 * The memories that were placed in a reply's prompt. This is a record of
 * what the model was given — not a claim about what it relied on, which
 * cannot be measured.
 */
export function MemoryUsed({ used, count, messageId }: Props) {
  const t = useT();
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
    <details className="text-fg-muted mt-1 px-1 text-xs" onToggle={(e) => (e.currentTarget.open ? void load() : undefined)} data-testid="memory-used">
      <summary className="hover:text-fg cursor-pointer">{t('chat.memoryUsed.summary', { count: n })}</summary>
      <p className="mt-1">{t('chat.memoryUsed.explain')}</p>
      {failed && <p>{t('chat.memoryUsed.loadFailed')}</p>}
      {items && items.length === 0 && <p>{t('chat.memoryUsed.gone')}</p>}
      <ul className="mt-1 space-y-1">
        {items?.map((m) => (
          <li key={m.id}>
            <Link href={`/memory#${encodeURIComponent(m.id)}`} className="text-fg hover:underline">
              {m.content.length > 200 ? `${m.content.slice(0, 200)}…` : m.content}
            </Link>{' '}
            <span>
              — {m.historical ? `${t('chat.memoryUsed.historical')}; ` : ''}
              {m.reasons.map((r) => (REASONS.has(r) ? t(`chat.memoryUsed.reason.${r}` as MessageKey) : r)).join(', ')}
              {m.projectName ? `; ${t('chat.memoryUsed.project', { name: m.projectName })}` : ''}
            </span>
          </li>
        ))}
      </ul>
    </details>
  );
}
