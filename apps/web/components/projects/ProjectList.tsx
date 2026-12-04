'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useState } from 'react';
import { api } from '../../lib/client/api';
import { formatDate, type ProjectRow } from '../../lib/client/memoryTypes';

const input = 'rounded-md border border-[var(--border)] bg-[var(--bg)] px-2 py-1 text-sm';

/** All projects, with a form to create one. */
export function ProjectList() {
  const [projects, setProjects] = useState<ProjectRow[] | undefined>();
  const [showArchived, setShowArchived] = useState(false);
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [error, setError] = useState<string | undefined>();
  const router = useRouter();

  const load = useCallback(async () => {
    try {
      setProjects((await api<{ projects: ProjectRow[] }>(`/api/projects${showArchived ? '?archived=true' : ''}`)).projects);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not load projects.');
    }
  }, [showArchived]);

  useEffect(() => {
    void load();
  }, [load]);

  async function create() {
    setError(undefined);
    try {
      const { project } = await api<{ project: ProjectRow }>('/api/projects', { method: 'POST', body: { name: name.trim(), ...(description.trim() ? { description: description.trim() } : {}) } });
      router.push(`/projects/${project.id}`);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'The project could not be created.');
    }
  }

  return (
    <div className="mx-auto w-full max-w-3xl overflow-y-auto p-4 md:p-6" data-testid="project-list">
      <h1 className="text-xl font-semibold">Projects</h1>
      <p className="mt-1 text-sm text-[var(--text-muted)]">
        A project keeps its own conversations, decisions, tasks and facts together. Inside a project, cortexchat looks at that project&apos;s memory first; with isolation on, it looks at nothing else.
      </p>

      <form
        className="mt-4 flex flex-wrap items-center gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (name.trim()) void create();
        }}
      >
        <input value={name} onChange={(e) => setName(e.target.value)} placeholder="New project name" aria-label="New project name" className={`${input} min-w-48 flex-1`} maxLength={120} />
        <input value={description} onChange={(e) => setDescription(e.target.value)} placeholder="What it is (optional)" aria-label="Project description" className={`${input} min-w-48 flex-1`} maxLength={2000} />
        <button type="submit" disabled={!name.trim()} className="rounded-md bg-[var(--accent)] px-3 py-1 text-sm text-white disabled:opacity-50">
          Create project
        </button>
      </form>
      {error && (
        <p role="alert" className="mt-2 text-sm text-red-500">
          {error}
        </p>
      )}

      <label className="mt-4 flex items-center gap-2 text-xs text-[var(--text-muted)]">
        <input type="checkbox" checked={showArchived} onChange={(e) => setShowArchived(e.target.checked)} /> Show archived projects
      </label>

      {projects && projects.length === 0 && <p className="mt-3 text-sm text-[var(--text-muted)]">No projects yet.</p>}
      <ul className="mt-3 space-y-2">
        {projects?.map((p) => (
          <li key={p.id}>
            <Link href={`/projects/${p.id}`} className="block rounded-lg border border-[var(--border)] p-3 hover:bg-[var(--bg-subtle)]">
              <span className="font-medium">{p.name}</span>
              <span className="ml-2 rounded bg-[var(--bg-subtle)] px-1.5 py-0.5 text-xs">{p.status}</span>
              {!p.confirmed && <span className="ml-2 text-xs text-amber-600">suggested automatically — open to accept</span>}
              {p.description && <span className="mt-1 block text-sm text-[var(--text-muted)]">{p.description.slice(0, 200)}</span>}
              <span className="mt-1 block text-xs text-[var(--text-muted)]">
                {p.stats?.conversations ?? 0} conversation(s) · {p.stats?.memories ?? 0} memor{p.stats?.memories === 1 ? 'y' : 'ies'} · {p.stats?.openTasks ?? 0} open task(s) · updated {formatDate(p.updatedAt)}
              </span>
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
}
