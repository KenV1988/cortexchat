'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { api } from '../../lib/client/api';
import type { MemorySettings, ProjectRow } from '../../lib/client/memoryTypes';
import type { ConversationMemoryInfo } from '../../lib/client/types';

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

const select = 'rounded-md border border-[var(--border)] bg-[var(--bg)] px-1.5 py-0.5 text-xs';
const RANK = { normal: 0, read_only: 1, disabled: 2 } as const;

/**
 * What this conversation may do with long-term memory: its project,
 * whether only that project's memory is visible, and how much is remembered.
 * Each control writes to the server; the server decides what is allowed.
 */
export function ConversationMemoryBar({ conversationId, value, onChange, onError, onEnd, disabled }: Props) {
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
    } catch (e) {
      onError(e instanceof Error ? e.message : 'That setting could not be changed.');
    }
  }

  const appMode = app?.mode ?? 'normal';
  // A conversation can only be stricter than the app setting.
  const effective = value.memoryMode && RANK[value.memoryMode] > RANK[appMode] ? value.memoryMode : appMode;
  const project = projects.find((p) => p.id === value.projectId);

  if (value.temporary) {
    return (
      <div className="flex flex-wrap items-center gap-2 border-b border-[var(--border)] bg-[var(--bg-subtle)] px-4 py-1.5 text-xs" data-testid="memory-bar">
        <span className="font-medium">Temporary chat</span>
        <span className="text-[var(--text-muted)]">
          Long-term memory is not read and nothing here is remembered. The conversation is deleted when you end it, when cortexchat restarts, or after a day without activity.
        </span>
        {conversationId && onEnd && (
          <button onClick={onEnd} className="rounded-md border border-[var(--border)] px-2 py-0.5 hover:text-red-500">
            End and delete now
          </button>
        )}
      </div>
    );
  }

  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-[var(--border)] px-4 py-1.5 text-xs" data-testid="memory-bar">
      <label className="flex items-center gap-1">
        Project
        <select value={value.projectId ?? ''} disabled={disabled} onChange={(e) => void change({ projectId: e.target.value || null })} className={select} aria-label="Project of this conversation">
          <option value="">None</option>
          {projects.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
          {value.projectId && !project && <option value={value.projectId}>(archived project)</option>}
        </select>
      </label>
      {value.projectId && (
        <label className="flex items-center gap-1" title="Only this project's memory is used here; other projects and general memories are left out (except general memories you allowed).">
          <input type="checkbox" checked={value.isolated} disabled={disabled} onChange={(e) => void change({ isolated: e.target.checked })} />
          Only this project&apos;s memory
        </label>
      )}
      {conversationId && (
        <>
          <label className="flex items-center gap-1">
            Memory
            <select
              value={effective}
              disabled={disabled}
              onChange={(e) => void change({ memoryMode: e.target.value === appMode ? null : (e.target.value as ConversationMemoryInfo['memoryMode']) })}
              className={select}
              aria-label="Memory in this conversation"
            >
              {RANK.normal >= RANK[appMode] && <option value="normal">On</option>}
              {RANK.read_only >= RANK[appMode] && <option value="read_only">Read-only</option>}
              <option value="disabled">Off</option>
            </select>
          </label>
          {effective === 'normal' && (
            <label className="flex items-center gap-1" title="Nothing said here is learned automatically. Explicit “remember that…” still works.">
              <input type="checkbox" checked={value.noMemory} disabled={disabled} onChange={(e) => void change({ noMemory: e.target.checked })} />
              Don&apos;t learn from this conversation
            </label>
          )}
        </>
      )}
      {!conversationId && (
        <label className="flex items-center gap-1" title="Memory is not read and nothing is remembered; the conversation is deleted afterwards.">
          <input type="checkbox" checked={false} disabled={disabled} onChange={() => void change({ temporary: true, projectId: null, isolated: false })} />
          Temporary chat
        </label>
      )}
      {appMode !== 'normal' && <span className="text-[var(--text-muted)]">App-wide memory is {appMode === 'disabled' ? 'off' : 'read-only'}.</span>}
      <Link href="/memory" className="ml-auto text-[var(--text-muted)] underline">
        Memory
      </Link>
    </div>
  );
}
