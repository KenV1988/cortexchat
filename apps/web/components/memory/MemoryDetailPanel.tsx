'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { api } from '../../lib/client/api';
import { KINDS, KIND_LABEL, TRUST_HINT, formatDate, type Kind, type MemoryDetail, type ProjectRow } from '../../lib/client/memoryTypes';

const PROVENANCE: Record<string, string> = {
  user_explicit: 'You said this',
  user_confirmed: 'You confirmed this',
  user_stated: 'You said this in a conversation (not confirmed as a lasting fact)',
  tool_verified: 'Recorded from the results of an agent task (not confirmed by you)',
  inferred: 'Worked out from a conversation (not stated by you)',
  assistant: 'Said by the assistant (unverified)',
  external: 'From outside content (unverified)',
  system: 'Written by cortexchat (for example a conversation summary)',
};
const CREATED_BY: Record<string, string> = {
  manual: 'added by hand in the Memory Center',
  command: 'saved because you asked in a conversation',
  extraction: 'picked up automatically from a conversation',
  import: 'imported from a file',
  system: 'created by cortexchat',
};

interface Props {
  id: string;
  projects: ProjectRow[];
  readOnly: boolean;
  onChanged: () => void;
  onClose: () => void;
  onOpen: (id: string) => void;
}

const btn = 'rounded-md border border-[var(--border)] px-2.5 py-1 text-xs hover:bg-[var(--bg-subtle)] disabled:opacity-50';
const field = 'w-full rounded-md border border-[var(--border)] bg-[var(--bg)] px-2 py-1 text-sm';

/** Everything about one memory: what it says, how far it is trusted, where it came from, and its history. */
export function MemoryDetailPanel({ id, projects, readOnly, onChanged, onClose, onOpen }: Props) {
  const [detail, setDetail] = useState<MemoryDetail | undefined>();
  const [error, setError] = useState<string | undefined>();
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState({ content: '', kind: 'fact' as Kind, projectId: '' });
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setDetail(undefined);
    setEditing(false);
    setError(undefined);
    api<MemoryDetail>(`/api/memory/${encodeURIComponent(id)}`)
      .then((d) => !cancelled && setDetail(d))
      .catch((e: unknown) => !cancelled && setError(e instanceof Error ? e.message : 'Could not load this memory.'));
    return () => {
      cancelled = true;
    };
  }, [id]);

  async function act(run: () => Promise<MemoryDetail | undefined>, closes = false) {
    setBusy(true);
    setError(undefined);
    try {
      const next = await run();
      if (next) setDetail(next);
      onChanged();
      if (closes) onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'That did not work. Nothing was changed.');
    } finally {
      setBusy(false);
    }
  }

  const patch = (body: Record<string, unknown>) => act(() => api<MemoryDetail>(`/api/memory/${encodeURIComponent(id)}`, { method: 'PATCH', body }));
  const reload = () => api<MemoryDetail>(`/api/memory/${encodeURIComponent(id)}`);

  if (error && !detail) {
    return (
      <div className="p-4 text-sm">
        <p role="alert" className="text-red-500">
          {error}
        </p>
        <button onClick={onClose} className={`${btn} mt-2`}>
          Close
        </button>
      </div>
    );
  }
  if (!detail) return <p className="p-4 text-sm text-[var(--text-muted)]">Loading…</p>;

  const m = detail.memory;
  const live = m.status === 'current';

  return (
    <div className="space-y-4 p-4 text-sm" data-testid="memory-detail">
      <div className="flex items-start justify-between gap-2">
        <div>
          <span className="mr-2 rounded bg-[var(--bg-subtle)] px-1.5 py-0.5 text-xs">{KIND_LABEL[m.kind] ?? m.kind}</span>
          <span className="rounded border border-[var(--border)] px-1.5 py-0.5 text-xs" title={TRUST_HINT[m.trust]}>
            {m.trust}
          </span>
          {m.pinned && <span className="ml-2 text-xs">★ pinned</span>}
          {m.sensitivity !== 'normal' && <span className="ml-2 text-xs text-amber-600">sensitive — never sent to hosted models</span>}
        </div>
        <button onClick={onClose} className={btn} aria-label="Close details">
          Close
        </button>
      </div>

      {editing ? (
        <div className="space-y-2">
          <textarea value={draft.content} onChange={(e) => setDraft({ ...draft, content: e.target.value })} rows={4} className={field} aria-label="Memory text" />
          <div className="flex flex-wrap gap-2">
            <select value={draft.kind} onChange={(e) => setDraft({ ...draft, kind: e.target.value as Kind })} className={`${field} w-auto`} aria-label="Kind">
              {KINDS.map((k) => (
                <option key={k} value={k}>
                  {KIND_LABEL[k]}
                </option>
              ))}
            </select>
            <select value={draft.projectId} onChange={(e) => setDraft({ ...draft, projectId: e.target.value })} className={`${field} w-auto`} aria-label="Project">
              <option value="">No project (general)</option>
              {projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </div>
          <div className="flex gap-2">
            <button
              disabled={busy || !draft.content.trim()}
              className={`${btn} bg-[var(--accent)] text-white`}
              onClick={() =>
                act(async () => {
                  const next = await api<MemoryDetail>(`/api/memory/${encodeURIComponent(id)}`, {
                    method: 'PATCH',
                    body: { ...(draft.content.trim() !== m.content ? { content: draft.content.trim() } : {}), kind: draft.kind, projectId: draft.projectId || null },
                  });
                  setEditing(false);
                  return next;
                })
              }
            >
              Save correction
            </button>
            <button className={btn} onClick={() => setEditing(false)}>
              Cancel
            </button>
          </div>
          <p className="text-xs text-[var(--text-muted)]">Saving keeps the old wording as an earlier version and marks this as confirmed by you.</p>
        </div>
      ) : (
        <p className="whitespace-pre-wrap break-words text-base">{m.content}</p>
      )}

      {error && (
        <p role="alert" className="text-red-500">
          {error}
        </p>
      )}

      {!live && (
        <p className="rounded-md border border-[var(--border)] bg-[var(--bg-subtle)] p-2 text-xs">
          {TRUST_HINT[m.trust]}
          {detail.replacedBy && (
            <>
              {' '}
              Replaced by:{' '}
              <button className="underline" onClick={() => onOpen(detail.replacedBy!.id)}>
                {detail.replacedBy.content.slice(0, 120)}
              </button>
            </>
          )}
        </p>
      )}

      {detail.conflictsWith && (
        <div className="rounded-md border border-amber-500/60 p-2 text-xs">
          <p className="font-medium">This disagrees with another memory:</p>
          <button className="mt-1 text-left underline" onClick={() => onOpen(detail.conflictsWith!.id)}>
            {detail.conflictsWith.content}
          </button>
          {!readOnly && (
            <div className="mt-2 flex flex-wrap gap-2">
              <button disabled={busy} className={btn} onClick={() => patch({ resolveConflict: 'keep_this' })}>
                This one is right
              </button>
              <button disabled={busy} className={btn} onClick={() => patch({ resolveConflict: 'keep_both' })}>
                Both are true
              </button>
            </div>
          )}
        </div>
      )}

      {!readOnly && !editing && (
        <div className="flex flex-wrap gap-2">
          {live && (
            <button
              className={btn}
              onClick={() => {
                setDraft({ content: m.content, kind: m.kind, projectId: m.projectId ?? '' });
                setEditing(true);
              }}
            >
              Edit / correct
            </button>
          )}
          {live && m.confirmation !== 'confirmed' && (
            <button disabled={busy} className={btn} onClick={() => patch({ confirm: true })}>
              {m.confirmation === 'pending' ? 'Approve' : 'Confirm it is true'}
            </button>
          )}
          {live && (
            <button disabled={busy} className={btn} onClick={() => patch({ pinned: !m.pinned })}>
              {m.pinned ? 'Unpin' : 'Pin'}
            </button>
          )}
          {live && m.kind === 'task' && (
            <select
              value={m.taskState ?? 'open'}
              disabled={busy}
              onChange={(e) => patch({ taskState: e.target.value })}
              className="rounded-md border border-[var(--border)] bg-[var(--bg)] px-2 py-1 text-xs"
              aria-label="Task state"
            >
              <option value="open">open</option>
              <option value="in_progress">in progress</option>
              <option value="blocked">blocked</option>
              <option value="done">done</option>
            </select>
          )}
          {live && !m.projectId && (
            <button disabled={busy} className={btn} onClick={() => patch({ allowInIsolated: !m.allowInIsolated })} title="Whether project-isolated conversations may see this general memory">
              {m.allowInIsolated ? 'Hide from isolated projects' : 'Allow in isolated projects'}
            </button>
          )}
          {live && (
            <button disabled={busy} className={btn} onClick={() => patch({ archive: true })}>
              Archive
            </button>
          )}
          {!live && (
            <button
              disabled={busy}
              className={btn}
              onClick={() =>
                act(async () => {
                  await api(`/api/memory/${encodeURIComponent(id)}/restore`, { method: 'POST', body: {} });
                  return reload();
                })
              }
            >
              Make current again
            </button>
          )}
          <button
            disabled={busy}
            className={`${btn} hover:text-red-500`}
            onClick={() => {
              if (!confirm('Delete this memory? Its history, search-index entry and vector are deleted with it. The conversation it came from is not touched.')) return;
              void act(async () => {
                await api(`/api/memory/${encodeURIComponent(id)}`, { method: 'DELETE' });
                return undefined;
              }, true);
            }}
          >
            Delete
          </button>
          <button
            disabled={busy}
            className={`${btn} hover:text-red-500`}
            title="Deletes it and stops cortexchat from learning the same information again"
            onClick={() => {
              if (!confirm('Delete this memory and never learn it again? Automatic extraction will refuse the same information from now on. You can still add it back by hand.')) return;
              void act(async () => {
                await api(`/api/memory/${encodeURIComponent(id)}?suppress=true`, { method: 'DELETE' });
                return undefined;
              }, true);
            }}
          >
            Delete and never learn again
          </button>
        </div>
      )}

      <section>
        <h3 className="text-xs font-medium text-[var(--text-muted)]">Why this is remembered</h3>
        <ul className="mt-1 space-y-0.5 text-xs">
          <li>
            {PROVENANCE[m.provenance] ?? m.provenance}; {CREATED_BY[m.createdBy] ?? m.createdBy}.
          </li>
          <li>
            Confidence {Math.round(m.confidence * 100)}% · importance {Math.round(m.importance * 100)}% · kept: {m.longevity} · layer: {m.layer}
          </li>
          <li>
            Project: {m.projectName ?? 'none (general)'} · first stored {formatDate(m.createdAt)} · last changed {formatDate(m.updatedAt)}
            {m.verifiedAt ? ` · confirmed ${formatDate(m.verifiedAt)}` : ''}
          </li>
          <li>
            Placed in the prompt of {m.useCount} repl{m.useCount === 1 ? 'y' : 'ies'} · meaning search:{' '}
            {m.embeddingStatus === 'indexed' ? 'indexed' : m.embeddingStatus === 'failed' ? 'indexing failed (still found by keyword)' : 'not indexed yet (found by keyword)'}
          </li>
          {(m.subject || m.attribute) && (
            <li>
              About: {m.subject ?? '—'}
              {m.attribute ? ` → ${m.attribute}` : ''}
            </li>
          )}
        </ul>
      </section>

      <section>
        <h3 className="text-xs font-medium text-[var(--text-muted)]">Where it came from</h3>
        {detail.sources.length === 0 ? (
          <p className="mt-1 text-xs text-[var(--text-muted)]">No conversation is recorded as its source{m.createdBy === 'manual' ? ' (it was added by hand)' : m.createdBy === 'import' ? ' (it was imported)' : ''}.</p>
        ) : (
          <ul className="mt-1 space-y-1.5 text-xs" data-testid="memory-sources">
            {detail.sources.map((s) => (
              <li key={s.id} className="rounded-md border border-[var(--border)] p-2">
                {s.conversationExists && s.conversationId ? (
                  <Link href={`/c/${s.conversationId}`} className="underline">
                    {s.conversationTitle || 'Conversation'}
                  </Link>
                ) : (
                  <span className="text-[var(--text-muted)]">{s.conversationId ? 'A conversation that has since been deleted' : 'No conversation'}</span>
                )}
                {s.messageAt ? ` · ${s.messageRole === 'assistant' ? 'assistant' : 'your'} message of ${formatDate(s.messageAt)}` : s.messageId ? ' · the message has since been deleted' : ''}
                {s.quote && <blockquote className="mt-1 border-l-2 border-[var(--border)] pl-2 italic">“{s.quote}”</blockquote>}
              </li>
            ))}
          </ul>
        )}
      </section>

      {(detail.entities.length > 0 || detail.relations.length > 0) && (
        <section>
          <h3 className="text-xs font-medium text-[var(--text-muted)]">Connections</h3>
          {detail.entities.length > 0 && <p className="mt-1 text-xs">Mentions: {detail.entities.map((e) => `${e.name} (${e.type})`).join(', ')}</p>}
          <ul className="mt-1 space-y-0.5 text-xs">
            {detail.relations.map((r) => (
              <li key={r.id} className={r.status === 'superseded' ? 'text-[var(--text-muted)] line-through' : ''}>
                {r.subject.name} — {r.predicate.replace(/_/g, ' ')} → {r.object.name}
              </li>
            ))}
          </ul>
        </section>
      )}

      {detail.versions.length > 0 && (
        <section>
          <h3 className="text-xs font-medium text-[var(--text-muted)]">Earlier versions</h3>
          <ul className="mt-1 space-y-1 text-xs" data-testid="memory-versions">
            {detail.versions.map((v) => (
              <li key={v.version} className="flex items-start justify-between gap-2 rounded-md border border-[var(--border)] p-2">
                <span className="min-w-0 break-words">
                  <span className="text-[var(--text-muted)]">
                    v{v.version} · {formatDate(v.changedAt)}
                    {v.reason ? ` · ${v.reason}` : ''}:
                  </span>{' '}
                  {String(v.snapshot.content ?? '')}
                </span>
                {!readOnly && (
                  <button
                    disabled={busy}
                    className={`${btn} shrink-0`}
                    onClick={() =>
                      act(async () => {
                        await api(`/api/memory/${encodeURIComponent(id)}/restore`, { method: 'POST', body: { version: v.version } });
                        return reload();
                      })
                    }
                  >
                    Restore
                  </button>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}

      {detail.events.length > 0 && (
        <section>
          <h3 className="text-xs font-medium text-[var(--text-muted)]">History</h3>
          <ul className="mt-1 space-y-0.5 text-xs text-[var(--text-muted)]">
            {detail.events.slice(0, 15).map((e) => (
              <li key={e.id}>
                {formatDate(e.createdAt)} · {e.type}
                {typeof e.detail.reason === 'string' ? ` — ${e.detail.reason}` : ''}
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
