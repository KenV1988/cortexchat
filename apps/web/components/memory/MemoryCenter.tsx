'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../../lib/client/api';
import {
  KINDS,
  KIND_LABEL,
  TRUST_HINT,
  formatDate,
  type Kind,
  type MemoryList,
  type MemorySettings,
  type MemoryStatus,
  type ProjectRow,
} from '../../lib/client/memoryTypes';
import { MemoryDetailPanel } from './MemoryDetailPanel';

type View = 'current' | 'unconfirmed' | 'pending' | 'conflicts' | 'superseded' | 'archived' | 'pinned';

const VIEWS: Array<{ id: View; label: string; hint: string; query: string }> = [
  { id: 'current', label: 'Current', hint: 'What holds now.', query: 'status=current' },
  { id: 'unconfirmed', label: 'Not confirmed', hint: 'Extracted or inferred; you have not confirmed these.', query: 'status=current&confirmation=unconfirmed' },
  { id: 'pending', label: 'Awaiting approval', hint: 'Sensitive details that are not used until you approve them.', query: 'status=current&confirmation=pending' },
  { id: 'conflicts', label: 'Contradictions', hint: 'Memories that disagree with each other.', query: 'status=current&conflicts=true' },
  { id: 'superseded', label: 'History', hint: 'No longer true; kept as history.', query: 'status=superseded' },
  { id: 'archived', label: 'Archived', hint: 'Set aside or merged; can be restored.', query: 'status=archived,merged' },
  { id: 'pinned', label: 'Pinned', hint: 'Protected from tidy-up.', query: 'status=current&pinned=true' },
];

const PAGE = 50;
const btn = 'rounded-md border border-[var(--border)] px-2.5 py-1 text-xs hover:bg-[var(--bg-subtle)] disabled:opacity-50';
const input = 'rounded-md border border-[var(--border)] bg-[var(--bg)] px-2 py-1 text-sm';

interface ImportReport {
  imported: number;
  duplicates: number;
  skipped: { secret: number; instruction_like: number; suppressed: number };
  projectsCreated: number;
  relations: number;
}

export function MemoryCenter() {
  const [list, setList] = useState<MemoryList | undefined>();
  const [status, setStatus] = useState<MemoryStatus | undefined>();
  const [projects, setProjects] = useState<ProjectRow[]>([]);
  const [view, setView] = useState<View>('current');
  const [search, setSearch] = useState('');
  const [query, setQuery] = useState('');
  const [kind, setKind] = useState<Kind | ''>('');
  const [project, setProject] = useState('');
  const [offset, setOffset] = useState(0);
  const [selected, setSelected] = useState<string | undefined>();
  const [error, setError] = useState<string | undefined>();
  const [notice, setNotice] = useState<string | undefined>();
  const [draft, setDraft] = useState({ content: '', kind: 'fact' as Kind, projectId: '', pinned: false });
  const fileRef = useRef<HTMLInputElement>(null);

  const loadList = useCallback(async () => {
    const params = [VIEWS.find((v) => v.id === view)!.query, `limit=${PAGE}`, `offset=${offset}`];
    if (query) params.push(`q=${encodeURIComponent(query)}`);
    if (kind) params.push(`kind=${kind}`);
    if (project) params.push(`project=${encodeURIComponent(project)}`);
    try {
      setList(await api<MemoryList>(`/api/memory?${params.join('&')}`));
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not load memories. Is cortexchat still running?');
    }
  }, [view, query, kind, project, offset]);

  const loadStatus = useCallback(async () => {
    try {
      const [s, p] = await Promise.all([api<MemoryStatus>('/api/memory/status'), api<{ projects: ProjectRow[] }>('/api/projects?archived=true')]);
      setStatus(s);
      setProjects(p.projects);
    } catch {
      // The list shows its own error; status is secondary.
    }
  }, []);

  useEffect(() => {
    void loadList();
  }, [loadList]);
  useEffect(() => {
    void loadStatus();
  }, [loadStatus]);

  // Deep link: /memory#<id> opens that memory.
  useEffect(() => {
    const id = decodeURIComponent(window.location.hash.slice(1));
    if (id) setSelected(id);
  }, []);

  const refresh = () => {
    void loadList();
    void loadStatus();
  };

  async function run(action: () => Promise<string | undefined>) {
    setError(undefined);
    setNotice(undefined);
    try {
      const message = await action();
      if (message) setNotice(message);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'That did not work. Nothing was changed.');
    }
    refresh();
  }

  const saveSettings = (patch: Partial<MemorySettings>) =>
    run(async () => {
      await api('/api/settings', { method: 'PUT', body: { memory: patch } });
      return undefined;
    });

  const add = () =>
    run(async () => {
      const res = await api<{ results: Array<{ status: string; superseded: string[]; conflicts: string[] }> }>('/api/memory', {
        method: 'POST',
        body: { kind: draft.kind, content: draft.content.trim(), ...(draft.projectId ? { projectId: draft.projectId } : {}), ...(draft.pinned ? { pinned: true } : {}) },
      });
      setDraft({ ...draft, content: '' });
      const r = res.results[0];
      if (!r) return undefined;
      if (r.status === 'duplicate') return 'That was already remembered; nothing was added twice.';
      if (r.superseded.length > 0) return 'Saved. It replaced an older memory about the same thing, which is kept under History.';
      if (r.conflicts.length > 0) return 'Saved. It disagrees with an existing memory — see Contradictions.';
      return 'Saved. It can be found by keyword right away.';
    });

  const importFile = (file: File) =>
    run(async () => {
      if (file.size > 30 * 1024 * 1024) throw new Error('That file is larger than 30 MB.');
      let data: unknown;
      try {
        data = JSON.parse(await file.text());
      } catch {
        throw new Error('That file is not valid JSON. Nothing was imported.');
      }
      const r = await api<ImportReport>('/api/memory/import', { method: 'POST', body: data });
      const skipped = r.skipped.secret + r.skipped.instruction_like + r.skipped.suppressed;
      return (
        `Imported ${r.imported} memor${r.imported === 1 ? 'y' : 'ies'}; ${r.duplicates} already present` +
        (r.projectsCreated ? `; ${r.projectsCreated} project(s) created` : '') +
        (skipped
          ? `; ${skipped} refused (${r.skipped.secret} looked like secrets, ${r.skipped.instruction_like} read as instructions to the assistant, ${r.skipped.suppressed} you asked to forget)`
          : '') +
        '.'
      );
    });

  const s = status?.settings;
  const readOnly = s ? s.mode !== 'normal' : false;
  const counts = status?.counts;
  const failedJobs = status?.maintenance.jobs.filter((j) => j.failed > 0) ?? [];
  const activeJobs = status?.maintenance.jobs.filter((j) => j.running > 0 || j.pending > 0) ?? [];
  const countFor = (v: View): number | undefined =>
    !counts ? undefined : v === 'current' ? counts.current : v === 'pending' ? counts.pending : v === 'conflicts' ? counts.conflicts : v === 'superseded' ? counts.superseded : v === 'archived' ? counts.archived : undefined;

  return (
    <div className="mx-auto w-full max-w-6xl overflow-y-auto p-4 md:p-6" data-testid="memory-center">
      <h1 className="text-xl font-semibold">Memory</h1>
      <p className="mt-1 text-sm text-[var(--text-muted)]">
        What cortexchat remembers between conversations. Everything is stored on this computer. You can inspect, correct, pin and delete any of it.
      </p>

      {/* ---- Settings ---- */}
      {s && (
        <section className="mt-4 rounded-lg border border-[var(--border)] p-3 text-sm" aria-label="Memory settings">
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
            <label className="flex items-center gap-2">
              Memory
              <select value={s.mode} onChange={(e) => saveSettings({ mode: e.target.value as MemorySettings['mode'] })} className={input} aria-label="Memory mode">
                <option value="normal">On — remembers and recalls</option>
                <option value="read_only">Read-only — recalls, learns nothing new</option>
                <option value="disabled">Off — nothing is recalled or learned</option>
              </select>
            </label>
            <label className="flex items-center gap-2">
              <input type="checkbox" checked={s.autoExtract} disabled={s.mode !== 'normal'} onChange={(e) => saveSettings({ autoExtract: e.target.checked })} />
              Learn from conversations automatically
            </label>
            <label className="flex items-center gap-2">
              <input type="checkbox" checked={s.recallMessages} disabled={s.mode === 'disabled'} onChange={(e) => saveSettings({ recallMessages: e.target.checked })} />
              Look up earlier messages when I refer to them
            </label>
          </div>
          <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-2">
            <label className="flex items-center gap-2">
              Sensitive details found automatically
              <select value={s.sensitive} onChange={(e) => saveSettings({ sensitive: e.target.value as MemorySettings['sensitive'] })} className={input} aria-label="Sensitive details">
                <option value="ask">Hold for my approval</option>
                <option value="never">Never store</option>
                <option value="store">Store (marked sensitive)</option>
              </select>
            </label>
            <label className="flex items-center gap-2">
              Memory share of a prompt
              <select value={s.tokenBudget} onChange={(e) => saveSettings({ tokenBudget: Number(e.target.value) })} className={input} aria-label="Memory token budget">
                {[...new Set([400, 800, 1200, 2000, 3000, s.tokenBudget])]
                  .sort((a, b) => a - b)
                  .map((n) => (
                    <option key={n} value={n}>
                      up to {n} tokens
                    </option>
                  ))}
              </select>
            </label>
            <label className="flex items-center gap-2">
              Archive unconfirmed short-lived memories not used for
              <select value={s.archiveUnusedAfterDays} onChange={(e) => saveSettings({ archiveUnusedAfterDays: Number(e.target.value) })} className={input} aria-label="Retention">
                {[...new Set([0, 90, 180, 365, s.archiveUnusedAfterDays])]
                  .sort((a, b) => a - b)
                  .map((n) => (
                    <option key={n} value={n}>
                      {n === 0 ? 'never (keep everything)' : `${n} days`}
                    </option>
                  ))}
              </select>
            </label>
          </div>
          <p className="mt-2 text-xs text-[var(--text-muted)]">
            Passwords, keys and tokens are never stored. Sensitive memories are never sent to a hosted model. Pinned memories and anything you said or confirmed are never archived automatically; archiving is not deletion and
            can be undone.
          </p>
        </section>
      )}

      {/* ---- Status / maintenance ---- */}
      {status && (
        <section className="mt-3 rounded-lg border border-[var(--border)] p-3 text-xs" aria-label="Memory status" data-testid="memory-status">
          <p>
            {status.counts.current} current · {status.counts.superseded} historical · {status.counts.archived} archived · {status.counts.pending} awaiting approval · {status.counts.conflicts} in contradiction ·{' '}
            {status.forgotten} “never learn again” entr{status.forgotten === 1 ? 'y' : 'ies'}
          </p>
          <p className="mt-1 text-[var(--text-muted)]">
            {status.index.embeddingModel
              ? `Meaning search: ${status.index.indexed} of ${status.index.total} indexed with ${status.index.embeddingModel}${status.index.pending ? `, ${status.index.pending} waiting` : ''}${status.index.failed ? `, ${status.index.failed} failed` : ''}.`
              : `Meaning search is off (${status.index.backend}).`}{' '}
            Every memory is found by keyword whether indexed or not.
          </p>
          <p className="mt-1">
            Background work:{' '}
            {status.maintenance.paused
              ? 'paused (Settings → Hardware and performance).'
              : activeJobs.length === 0
                ? 'nothing waiting.'
                : activeJobs
                    .map((j) => `${j.label} — ${j.running > 0 ? 'running now' : j.nextRunAt && j.nextRunAt > Date.now() + 60_000 ? `next run ${new Date(j.nextRunAt).toLocaleTimeString()}` : 'waiting'}`)
                    .join('; ') + '.'}
          </p>
          {failedJobs.map((j) => (
            <p key={j.type} role="alert" className="mt-1 text-red-500">
              {j.label} failed {j.failed} time{j.failed === 1 ? '' : 's'} and stopped retrying{j.lastError ? `: ${j.lastError}` : '.'} Nothing stored was lost.
            </p>
          ))}
          <div className="mt-2 flex flex-wrap gap-2">
            <button
              className={btn}
              disabled={s?.mode === 'disabled'}
              onClick={() =>
                run(async () => {
                  await api('/api/memory/status', { method: 'POST', body: { action: 'consolidate' } });
                  return 'Tidy-up queued: duplicates are merged, contradictions flagged and project summaries refreshed. No model is used and nothing is deleted.';
                })
              }
            >
              Tidy up now
            </button>
            <button
              className={btn}
              onClick={() =>
                run(async () => {
                  await api('/api/memory/index', { method: 'POST', body: {} });
                  return 'Indexing queued.';
                })
              }
            >
              Rebuild meaning index
            </button>
            {failedJobs.length > 0 && (
              <button
                className={btn}
                onClick={() =>
                  run(async () => {
                    await api('/api/memory/status', { method: 'POST', body: { action: 'retry_failed' } });
                    return 'Failed background work was queued again.';
                  })
                }
              >
                Retry failed work
              </button>
            )}
            <a href="/api/memory/export" className={btn} download>
              Export all (JSON)
            </a>
            <button className={btn} disabled={readOnly} onClick={() => fileRef.current?.click()}>
              Import…
            </button>
            <input
              ref={fileRef}
              type="file"
              accept="application/json,.json"
              className="hidden"
              aria-label="Import memory file"
              onChange={(e) => {
                const file = e.target.files?.[0];
                e.target.value = '';
                if (file) void importFile(file);
              }}
            />
            {status.forgotten > 0 && (
              <button
                className={btn}
                onClick={() => {
                  if (!confirm('Clear the “never learn again” list? Information you asked to be forgotten could then be learned again from future conversations.')) return;
                  void run(async () => {
                    await api('/api/memory/suppressions', { method: 'DELETE' });
                    return 'The “never learn again” list was cleared.';
                  });
                }}
              >
                Clear “never learn again” list
              </button>
            )}
          </div>
        </section>
      )}

      {error && (
        <p role="alert" className="mt-3 text-sm text-red-500">
          {error}
        </p>
      )}
      {notice && !error && (
        <p className="mt-3 text-sm text-[var(--text-muted)]" aria-live="polite" data-testid="memory-notice">
          {notice}
        </p>
      )}

      {/* ---- Add ---- */}
      <section className="mt-4 flex flex-wrap items-center gap-2" aria-label="Add a memory">
        <select value={draft.kind} onChange={(e) => setDraft({ ...draft, kind: e.target.value as Kind })} className={input} aria-label="Kind of new memory">
          {KINDS.filter((k) => k !== 'summary' && k !== 'entity_relation').map((k) => (
            <option key={k} value={k}>
              {KIND_LABEL[k]}
            </option>
          ))}
        </select>
        <input
          value={draft.content}
          onChange={(e) => setDraft({ ...draft, content: e.target.value })}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && draft.content.trim() && !readOnly) void add();
          }}
          placeholder={readOnly ? 'Memory is read-only or off' : 'Add a memory, e.g. “The staging site is at https://stage.example.ee”'}
          disabled={readOnly}
          aria-label="New memory"
          className={`${input} min-w-64 flex-1`}
        />
        <select value={draft.projectId} onChange={(e) => setDraft({ ...draft, projectId: e.target.value })} className={input} aria-label="Project of new memory">
          <option value="">No project</option>
          {projects
            .filter((p) => p.status !== 'archived')
            .map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
        </select>
        <label className="flex items-center gap-1 text-xs">
          <input type="checkbox" checked={draft.pinned} onChange={(e) => setDraft({ ...draft, pinned: e.target.checked })} /> pin
        </label>
        <button onClick={() => void add()} disabled={readOnly || !draft.content.trim()} className="rounded-md bg-[var(--accent)] px-3 py-1 text-sm text-white disabled:opacity-50">
          Remember
        </button>
      </section>

      {/* ---- Filters ---- */}
      <div className="mt-4 flex flex-wrap gap-1" role="tablist" aria-label="Which memories to show">
        {VIEWS.map((v) => {
          const n = countFor(v.id);
          return (
            <button
              key={v.id}
              role="tab"
              aria-selected={view === v.id}
              title={v.hint}
              onClick={() => {
                setView(v.id);
                setOffset(0);
              }}
              className={`rounded-md px-2.5 py-1 text-xs ${view === v.id ? 'bg-[var(--accent)] text-white' : 'border border-[var(--border)] hover:bg-[var(--bg-subtle)]'}`}
            >
              {v.label}
              {n !== undefined ? ` (${n})` : ''}
            </button>
          );
        })}
      </div>
      <form
        className="mt-2 flex flex-wrap items-center gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          setOffset(0);
          setQuery(search.trim());
        }}
      >
        <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search memories (English or Estonian)" aria-label="Search memories" className={`${input} min-w-56 flex-1`} />
        <select
          value={kind}
          onChange={(e) => {
            setKind(e.target.value as Kind | '');
            setOffset(0);
          }}
          className={input}
          aria-label="Filter by kind"
        >
          <option value="">All kinds</option>
          {KINDS.map((k) => (
            <option key={k} value={k}>
              {KIND_LABEL[k]}
            </option>
          ))}
        </select>
        <select
          value={project}
          onChange={(e) => {
            setProject(e.target.value);
            setOffset(0);
          }}
          className={input}
          aria-label="Filter by project"
        >
          <option value="">All projects</option>
          <option value="none">No project (general)</option>
          {projects.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
        <button type="submit" className={btn}>
          Search
        </button>
        {(query || kind || project) && (
          <button
            type="button"
            className={btn}
            onClick={() => {
              setSearch('');
              setQuery('');
              setKind('');
              setProject('');
              setOffset(0);
            }}
          >
            Clear
          </button>
        )}
      </form>

      {/* ---- List + detail ---- */}
      <div className="mt-3 grid gap-4 lg:grid-cols-2">
        <div>
          {!list && !error && <p className="text-sm text-[var(--text-muted)]">Loading…</p>}
          {list && list.items.length === 0 && (
            <p className="text-sm text-[var(--text-muted)]">{query || kind || project ? 'Nothing matches.' : view === 'current' ? 'Nothing is remembered yet.' : 'Nothing here.'}</p>
          )}
          {list && list.items.length > 0 && (
            <ul className="divide-y divide-[var(--border)] rounded-md border border-[var(--border)]" data-testid="memory-list">
              {list.items.map((m) => (
                <li key={m.id}>
                  <button
                    onClick={() => setSelected(m.id)}
                    className={`block w-full px-3 py-2 text-left text-sm hover:bg-[var(--bg-subtle)] ${selected === m.id ? 'bg-[var(--bg-subtle)]' : ''}`}
                    aria-current={selected === m.id}
                  >
                    <span className="mr-2 rounded bg-[var(--bg-subtle)] px-1.5 py-0.5 text-xs">{KIND_LABEL[m.kind] ?? m.kind}</span>
                    <span className={`break-words ${m.status !== 'current' ? 'text-[var(--text-muted)]' : ''}`}>
                      {m.pinned ? '★ ' : ''}
                      {m.content.length > 220 ? `${m.content.slice(0, 220)}…` : m.content}
                    </span>
                    <span className="mt-0.5 block text-xs text-[var(--text-muted)]">
                      <span title={TRUST_HINT[m.trust]}>{m.trust}</span>
                      {m.conflictWith ? ' · contradiction' : ''}
                      {m.projectName ? ` · ${m.projectName}` : ''}
                      {m.kind === 'task' ? ` · ${(m.taskState ?? 'open').replace('_', ' ')}` : ''}
                      {m.sensitivity !== 'normal' ? ' · sensitive' : ''} · {formatDate(m.updatedAt)}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
          {list && list.total > PAGE && (
            <div className="mt-2 flex items-center gap-2 text-xs text-[var(--text-muted)]">
              <button className={btn} disabled={offset === 0} onClick={() => setOffset(Math.max(offset - PAGE, 0))}>
                Previous
              </button>
              <span>
                {offset + 1}–{Math.min(offset + PAGE, list.total)} of {list.total}
              </span>
              <button className={btn} disabled={offset + PAGE >= list.total} onClick={() => setOffset(offset + PAGE)}>
                Next
              </button>
            </div>
          )}
        </div>
        <div className="rounded-md border border-[var(--border)] lg:sticky lg:top-0 lg:max-h-[80vh] lg:overflow-y-auto">
          {selected ? (
            <MemoryDetailPanel id={selected} projects={projects} readOnly={false} onChanged={refresh} onClose={() => setSelected(undefined)} onOpen={setSelected} />
          ) : (
            <p className="p-4 text-sm text-[var(--text-muted)]">Select a memory to see where it came from, how far it is trusted, its earlier versions and what it is connected to.</p>
          )}
        </div>
      </div>
    </div>
  );
}
