'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useState } from 'react';
import { api } from '../../lib/client/api';
import { KIND_LABEL, formatDate, type MemoryRow, type ProjectDetail, type ProjectRow } from '../../lib/client/memoryTypes';

const input = 'w-full rounded-md border border-[var(--border)] bg-[var(--bg)] px-2 py-1 text-sm';
const btn = 'rounded-md border border-[var(--border)] px-2.5 py-1 text-xs hover:bg-[var(--bg-subtle)] disabled:opacity-50';

const lines = (text: string) =>
  text
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);

function MemoryLines({ items, empty }: { items: MemoryRow[]; empty: string }) {
  if (items.length === 0) return <p className="mt-1 text-xs text-[var(--text-muted)]">{empty}</p>;
  return (
    <ul className="mt-1 space-y-1 text-sm">
      {items.map((m) => (
        <li key={m.id}>
          <Link href={`/memory#${encodeURIComponent(m.id)}`} className="hover:underline">
            {m.kind === 'task' ? `[${(m.taskState ?? 'open').replace('_', ' ')}] ` : ''}
            {m.content}
          </Link>
          <span className="ml-2 text-xs text-[var(--text-muted)]">
            {KIND_LABEL[m.kind] ?? m.kind} · {m.trust}
            {m.conflictWith ? ' · contradiction' : ''} · {formatDate(m.updatedAt)}
          </span>
        </li>
      ))}
    </ul>
  );
}

/** One project: its settings, instructions, conversations and what is remembered about it. */
export function ProjectWorkspace({ id }: { id: string }) {
  const [data, setData] = useState<ProjectDetail | undefined>();
  const [form, setForm] = useState({ name: '', description: '', instructions: '', aliases: '', urls: '', repository: '', status: 'active' as ProjectRow['status'] });
  const [error, setError] = useState<string | undefined>();
  const [notice, setNotice] = useState<string | undefined>();
  const [busy, setBusy] = useState(false);
  const router = useRouter();

  const load = useCallback(async () => {
    try {
      const d = await api<ProjectDetail>(`/api/projects/${encodeURIComponent(id)}`);
      setData(d);
      const p = d.project;
      setForm({ name: p.name, description: p.description, instructions: p.instructions, aliases: p.aliases.join('\n'), urls: p.urls.join('\n'), repository: p.repository ?? '', status: p.status });
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not load the project.');
    }
  }, [id]);

  useEffect(() => {
    void load();
  }, [load]);

  async function run(action: () => Promise<string | undefined>) {
    setBusy(true);
    setError(undefined);
    setNotice(undefined);
    try {
      const message = await action();
      if (message) setNotice(message);
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'That did not work. Nothing was changed.');
    } finally {
      setBusy(false);
    }
  }

  const save = () =>
    run(async () => {
      await api(`/api/projects/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        body: {
          name: form.name.trim(),
          description: form.description.trim(),
          instructions: form.instructions.trim(),
          aliases: lines(form.aliases),
          urls: lines(form.urls),
          repository: form.repository.trim() || null,
          status: form.status,
          confirmed: true,
        },
      });
      return 'Saved.';
    });

  async function startChat(isolated: boolean) {
    setError(undefined);
    try {
      const { id: conversationId } = await api<{ id: string }>('/api/conversations', { method: 'POST', body: { projectId: id, ...(isolated ? { isolated: true } : {}) } });
      router.push(`/c/${conversationId}`);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'The conversation could not be started.');
    }
  }

  if (!data) {
    return (
      <div className="p-6 text-sm">
        {error ? (
          <p role="alert" className="text-red-500">
            {error}
          </p>
        ) : (
          <p className="text-[var(--text-muted)]">Loading…</p>
        )}
        <Link href="/projects" className="mt-2 inline-block underline">
          All projects
        </Link>
      </div>
    );
  }

  const p = data.project;
  const openTasks = data.tasks.filter((t) => t.taskState !== 'done');
  const doneTasks = data.tasks.filter((t) => t.taskState === 'done');

  return (
    <div className="mx-auto w-full max-w-4xl overflow-y-auto p-4 md:p-6" data-testid="project-workspace">
      <Link href="/projects" className="text-xs text-[var(--text-muted)] underline">
        ← All projects
      </Link>
      <div className="mt-1 flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-xl font-semibold">{p.name}</h1>
        <div className="flex flex-wrap gap-2">
          <button onClick={() => void startChat(false)} className="rounded-md bg-[var(--accent)] px-3 py-1 text-sm text-white">
            New chat in this project
          </button>
          <button onClick={() => void startChat(true)} className={btn} title="The conversation sees only this project's memory">
            New isolated chat
          </button>
        </div>
      </div>
      <p className="mt-1 text-xs text-[var(--text-muted)]">
        {data.stats.conversations} conversation(s) · {data.stats.memories} current memor{data.stats.memories === 1 ? 'y' : 'ies'} · {data.stats.openTasks} open task(s)
      </p>
      {!p.confirmed && <p className="mt-2 rounded-md border border-amber-500/60 p-2 text-xs">This project was suggested automatically from a conversation. Saving it accepts it.</p>}

      {error && (
        <p role="alert" className="mt-2 text-sm text-red-500">
          {error}
        </p>
      )}
      {notice && !error && <p className="mt-2 text-sm text-[var(--text-muted)]">{notice}</p>}

      <section className="mt-4 grid gap-3 md:grid-cols-2" aria-label="Project settings">
        <label className="text-xs">
          Name
          <input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} className={`${input} mt-1`} maxLength={120} />
        </label>
        <label className="text-xs">
          Status
          <select value={form.status} onChange={(e) => setForm({ ...form, status: e.target.value as ProjectRow['status'] })} className={`${input} mt-1`}>
            <option value="active">active</option>
            <option value="paused">paused</option>
            <option value="done">done</option>
            <option value="archived">archived</option>
          </select>
        </label>
        <label className="text-xs md:col-span-2">
          Description
          <textarea value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} rows={2} className={`${input} mt-1`} maxLength={2000} />
        </label>
        <label className="text-xs md:col-span-2">
          Instructions for the assistant in this project
          <textarea
            value={form.instructions}
            onChange={(e) => setForm({ ...form, instructions: e.target.value })}
            rows={4}
            className={`${input} mt-1`}
            maxLength={8000}
            placeholder="e.g. Answer in Estonian. The site uses Astro; never suggest WordPress plugins."
          />
          <span className="mt-1 block text-[var(--text-muted)]">Followed in this project&apos;s conversations. They cannot override cortexchat&apos;s own safety and privacy rules.</span>
        </label>
        <label className="text-xs">
          Other names (one per line)
          <textarea value={form.aliases} onChange={(e) => setForm({ ...form, aliases: e.target.value })} rows={2} className={`${input} mt-1`} placeholder="How you refer to it, e.g. “the shop”" />
        </label>
        <label className="text-xs">
          Addresses (one per line)
          <textarea value={form.urls} onChange={(e) => setForm({ ...form, urls: e.target.value })} rows={2} className={`${input} mt-1`} />
        </label>
        <label className="text-xs md:col-span-2">
          Repository
          <input value={form.repository} onChange={(e) => setForm({ ...form, repository: e.target.value })} className={`${input} mt-1`} maxLength={500} />
        </label>
        <div className="flex flex-wrap gap-2 md:col-span-2">
          <button onClick={() => void save()} disabled={busy || !form.name.trim()} className="rounded-md bg-[var(--accent)] px-3 py-1 text-sm text-white disabled:opacity-50">
            Save project
          </button>
          <button
            className={`${btn} hover:text-red-500`}
            disabled={busy}
            onClick={() => {
              if (!confirm(`Delete the project "${p.name}"? Its conversations and memories are kept and become unassigned. Delete those separately if you want them gone.`)) return;
              void (async () => {
                try {
                  await api(`/api/projects/${encodeURIComponent(id)}`, { method: 'DELETE' });
                  router.push('/projects');
                } catch (e) {
                  setError(e instanceof Error ? e.message : 'The project could not be deleted.');
                }
              })();
            }}
          >
            Delete project
          </button>
        </div>
      </section>

      <section className="mt-6">
        <h2 className="text-sm font-medium text-[var(--text-muted)]">Summary</h2>
        {p.summary ? (
          <>
            <p className="mt-1 whitespace-pre-wrap text-sm">{p.summary}</p>
            <p className="mt-1 text-xs text-[var(--text-muted)]">Compiled from the stored memories below{p.summaryUpdatedAt ? ` on ${formatDate(p.summaryUpdatedAt)}` : ''}; no model wrote it.</p>
          </>
        ) : (
          <p className="mt-1 text-xs text-[var(--text-muted)]">No summary yet. It is compiled from this project&apos;s memories during tidy-up.</p>
        )}
      </section>

      <section className="mt-6">
        <h2 className="text-sm font-medium text-[var(--text-muted)]">Unfinished tasks ({openTasks.length})</h2>
        <MemoryLines items={openTasks} empty="No open tasks are remembered." />
        {doneTasks.length > 0 && (
          <details className="mt-2 text-sm">
            <summary className="cursor-pointer text-xs text-[var(--text-muted)]">Finished tasks ({doneTasks.length})</summary>
            <MemoryLines items={doneTasks} empty="" />
          </details>
        )}
      </section>

      <section className="mt-6">
        <h2 className="text-sm font-medium text-[var(--text-muted)]">Decisions ({data.decisions.length})</h2>
        <MemoryLines items={data.decisions} empty="No decisions are remembered." />
      </section>

      <section className="mt-6">
        <h2 className="text-sm font-medium text-[var(--text-muted)]">Facts and preferences ({data.facts.length})</h2>
        <MemoryLines items={data.facts} empty="Nothing else is remembered about this project." />
        <p className="mt-2 text-xs">
          <Link href="/memory" className="underline">
            Open the Memory Center
          </Link>{' '}
          to add, correct or delete memories, or to see history.
        </p>
      </section>

      {data.relations.length > 0 && (
        <section className="mt-6">
          <h2 className="text-sm font-medium text-[var(--text-muted)]">Connections</h2>
          <ul className="mt-1 space-y-0.5 text-sm">
            {data.relations.map((r) => (
              <li key={r.id} className={r.status === 'superseded' ? 'text-[var(--text-muted)] line-through' : ''}>
                {r.subject.name} — {r.predicate.replace(/_/g, ' ')} → {r.object.name}
              </li>
            ))}
          </ul>
        </section>
      )}

      <section className="mt-6">
        <h2 className="text-sm font-medium text-[var(--text-muted)]">Conversations ({data.conversations.length})</h2>
        {data.conversations.length === 0 && <p className="mt-1 text-xs text-[var(--text-muted)]">No conversations in this project yet.</p>}
        <ul className="mt-1 space-y-0.5 text-sm">
          {data.conversations.map((c) => (
            <li key={c.id}>
              <Link href={`/c/${c.id}`} className="hover:underline">
                {c.title || 'New chat'}
              </Link>
              <span className="ml-2 text-xs text-[var(--text-muted)]">{formatDate(c.updatedAt)}</span>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
