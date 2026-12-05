'use client';

import { Clock } from 'lucide-react';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { api } from '../../lib/client/api';
import type { MemorySettings, ProjectRow } from '../../lib/client/memoryTypes';
import type { ConversationMemoryInfo } from '../../lib/client/types';
import { useT } from '../../lib/i18n/client';
import { Button } from '../ui';

interface Props {
  /** Absent before the first message of a new conversation. */
  conversationId?: string | undefined;
  value: ConversationMemoryInfo;
  /** Called with the new state after the server accepted it (or at once for a conversation that does not exist yet). */
  onChange: (next: ConversationMemoryInfo) => void;
  onError: (message: string) => void;
  onEnd?: () => void;
  disabled?: boolean;
}

const select = 'border-line bg-surface text-fg h-6 rounded-md border px-1.5 text-xs disabled:opacity-60';
const RANK = { normal: 0, read_only: 1, disabled: 2 } as const;

/**
 * What this conversation may do with long-term memory: its project,
 * whether only that project's memory is visible, and how much is remembered.
 * Each control writes to the server; the server decides what is allowed.
 */
export function ConversationMemoryBar({ conversationId, value, onChange, onError, onEnd, disabled }: Props) {
  const t = useT();
  const [projects, setProjects] = useState<ProjectRow[]>([]);
  const [app, setApp] = useState<MemorySettings | undefined>();

  useEffect(() => {
    let cancelled = false;
    Promise.all([api<{ projects: ProjectRow[] }>('/api/projects'), api<{ settings: { memory: MemorySettings } }>('/api/settings')])
      .then(([p, s]) => {
        if (cancelled) return;
        setProjects(p.projects);
        setApp(s.settings.memory);
      })
      .catch(() => undefined); // the chat works without the bar
    return () => {
      cancelled = true;
    };
  }, []);

  async function change(patch: Partial<ConversationMemoryInfo>) {
    const next = { ...value, ...patch };
    if (patch.projectId === null) next.isolated = false;
    if (!conversationId) {
      onChange(next);
      return;
    }
    try {
      await api(`/api/conversations/${conversationId}`, { method: 'PATCH', body: patch });
      onChange(next);
    } catch {
      onError(t('chat.bar.failed'));
    }
  }

  const appMode = app?.mode ?? 'normal';
  // A conversation can only be stricter than the app setting.
  const effective = value.memoryMode && RANK[value.memoryMode] > RANK[appMode] ? value.memoryMode : appMode;
  const project = projects.find((p) => p.id === value.projectId);

  if (value.temporary) {
    return (
      <div className="border-line bg-surface-2 flex flex-wrap items-center gap-2 border-b px-4 py-1.5 text-xs" data-testid="memory-bar">
        <span className="text-fg flex items-center gap-1 font-medium">
          <Clock size={13} aria-hidden />
          {t('chat.bar.temporary')}
        </span>
        <span className="text-fg-muted min-w-0 flex-1">{t('chat.bar.temporaryHint')}</span>
        {conversationId && onEnd && (
          <Button size="sm" variant="secondary" onClick={onEnd} data-testid="end-temporary">
            {t('chat.bar.end')}
          </Button>
        )}
      </div>
    );
  }

  return (
    <div className="border-line text-fg-muted flex flex-wrap items-center gap-x-3 gap-y-1 border-b px-4 py-1.5 text-xs" data-testid="memory-bar">
      <label className="flex items-center gap-1">
        {t('chat.bar.project')}
        <select value={value.projectId ?? ''} disabled={disabled} onChange={(e) => void change({ projectId: e.target.value || null })} className={select} aria-label={t('chat.bar.projectLabel')}>
          <option value="">{t('common.none')}</option>
          {projects.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
          {value.projectId && !project && <option value={value.projectId}>{t('chat.bar.archivedProject')}</option>}
        </select>
      </label>
      {value.projectId && (
        <label className="flex items-center gap-1" title={t('chat.bar.isolatedHint')}>
          <input type="checkbox" className="accent-accent" checked={value.isolated} disabled={disabled} onChange={(e) => void change({ isolated: e.target.checked })} />
          {t('chat.bar.isolated')}
        </label>
      )}
      {conversationId && (
        <>
          <label className="flex items-center gap-1">
            {t('chat.bar.memory')}
            <select value={effective} disabled={disabled} onChange={(e) => void change({ memoryMode: e.target.value === appMode ? null : (e.target.value as ConversationMemoryInfo['memoryMode']) })} className={select} aria-label={t('chat.bar.memoryLabel')}>
              {RANK.normal >= RANK[appMode] && <option value="normal">{t('common.on')}</option>}
              {RANK.read_only >= RANK[appMode] && <option value="read_only">{t('chat.bar.readOnly')}</option>}
              <option value="disabled">{t('common.off')}</option>
            </select>
          </label>
          {effective === 'normal' && (
            <label className="flex items-center gap-1" title={t('chat.bar.noLearnHint')}>
              <input type="checkbox" className="accent-accent" checked={value.noMemory} disabled={disabled} onChange={(e) => void change({ noMemory: e.target.checked })} />
              {t('chat.bar.noLearn')}
            </label>
          )}
        </>
      )}
      {!conversationId && (
        <label className="flex items-center gap-1" title={t('chat.bar.temporaryToggleHint')}>
          <input type="checkbox" className="accent-accent" checked={false} disabled={disabled} onChange={() => void change({ temporary: true, projectId: null, isolated: false })} />
          {t('chat.bar.temporary')}
        </label>
      )}
      {appMode !== 'normal' && <span>{appMode === 'disabled' ? t('chat.bar.appOff') : t('chat.bar.appReadOnly')}</span>}
      <Link href="/memory" className="hover:text-fg ml-auto underline">
        {t('chat.bar.memoryLink')}
      </Link>
    </div>
  );
}
