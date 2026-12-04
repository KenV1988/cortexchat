'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useState } from 'react';
import { api } from '../../lib/client/api';
import { ACTIVE_STATES, STATE_LABEL, type ProfileRow, type TaskRow, type WorkspaceRow } from '../../lib/client/agentTypes';

const input = 'rounded-md border border-[var(--border)] bg-[var(--bg)] px-2 py-1 text-sm';

export function stateTone(state: TaskRow['state']): string {
  if (state === 'COMPLETED') return 'text-green-600';
  if (state === 'FAILED' || state === 'INTERRUPTED') return 'text-red-500';
  if (state === 'WAITING_FOR_PERMISSION') return 'text-amber-600';
  return 'text-[var(--text-muted)]';
}

/** All agent tasks, and the form that starts one. */
export function AgentList() {
  const router = useRouter();
  const [tasks, setTasks] = useState<TaskRow[] | undefined>();
  const [recovery, setRecovery] = useState<{ interrupted: string[]; unknownCalls: number } | undefined>();
  const [profiles, setProfiles] = useState<ProfileRow[]>([]);
  const [workspaces, setWorkspaces] = useState<WorkspaceRow[]>([]);
  const [localOnly, setLocalOnly] = useState(true);
  const [objective, setObjective] = useState('');
  const [profile, setProfile] = useState('auto');
  const [workspaceId, setWorkspaceId] = useState('');
  const [temporary, setTemporary] = useState(false);
  const [allowCloud, setAllowCloud] = useState(false);
  const [error, setError] = useState<string | undefined>();
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const data = await api<{ tasks: TaskRow[]; recovery: { interrupted: string[]; unknownCalls: number } }>('/api/agent/tasks');
      setTasks(data.tasks);
      setRecovery(data.recovery);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not load tasks.');
    }
  }, []);

  useEffect(() => {
    void load();
    void api<{ profiles: ProfileRow[] }>('/api/agent/tools').then((d) => setProfiles(d.profiles)).catch(() => undefined);
    void api<{ workspaces: WorkspaceRow[] }>('/api/workspaces').then((d) => setWorkspaces(d.workspaces)).catch(() => undefined);
    void api<{ privacy: { localOnly: boolean } }>('/api/system').then((d) => setLocalOnly(d.privacy.localOnly)).catch(() => undefined);
  }, [load]);

  // The list is refreshed while something is in progress; nothing is polled when every task is at rest.
  const anyActive = (tasks ?? []).some((t) => ACTIVE_STATES.includes(t.state));
  useEffect(() => {
    if (!anyActive) return;
    const timer = setInterval(() => void load(), 2500);
    return () => clearInterval(timer);
  }, [anyActive, load]);

  async function create() {
    setError(undefined);
    setBusy(true);
    try {
      const { task } = await api<{ task: TaskRow }>('/api/agent/tasks', {
        method: 'POST',
        body: { objective: objective.trim(), profile, ...(workspaceId ? { workspaceId } : {}), ...(temporary ? { temporary: true } : {}), ...(allowCloud ? { allowCloud: true } : {}) },
      });
      router.push(`/agents/${task.id}`);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'The task could not be created.');
      setBusy(false);
    }
  }

  const chosen = profiles.find((p) => p.id === profile);

  return (
    <div className="mx-auto w-full max-w-3xl overflow-y-auto p-4 md:p-6" data-testid="agent-list">
      <div className="flex items-baseline justify-between gap-2">
        <h1 className="text-xl font-semibold">Agent tasks</h1>
        <Link href="/agents/setup" className="text-sm text-[var(--accent)] hover:underline">
          Workspaces, permissions and tools
        </Link>
      </div>
      <p className="mt-1 text-sm text-[var(--text-muted)]">
        A task works towards an objective in steps: it reads files, proposes changes and runs checks inside a folder you approved, and asks before anything that changes files or runs a program. Every step and its real
        result is recorded. It runs on a model on this computer.
      </p>

      {recovery && recovery.interrupted.length > 0 && (
        <p className="mt-3 rounded-md border border-amber-500/50 bg-amber-500/10 p-2 text-sm" data-testid="recovery-notice">
          cortexchat was restarted while {recovery.interrupted.length === 1 ? 'a task was' : `${recovery.interrupted.length} tasks were`} running. {recovery.interrupted.length === 1 ? 'It is' : 'They are'} marked
          Interrupted and nothing was resumed by itself.
          {recovery.unknownCalls > 0 ? ` ${recovery.unknownCalls} operation${recovery.unknownCalls === 1 ? ' was' : 's were'} in progress at that moment; whether ${recovery.unknownCalls === 1 ? 'it' : 'they'} finished is not known.` : ''}
        </p>
      )}

      <form
        className="mt-4 space-y-2 rounded-lg border border-[var(--border)] p-3"
        data-testid="agent-create"
        onSubmit={(e) => {
          e.preventDefault();
          if (objective.trim().length >= 3 && !busy) void create();
        }}
      >
        <textarea
          value={objective}
          onChange={(e) => setObjective(e.target.value)}
          rows={3}
          maxLength={8000}
          aria-label="Objective"
          placeholder="What should be done? For example: find why the date test fails in this project, fix it and run the tests."
          className={`${input} w-full`}
        />
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <label className="flex items-center gap-1">
            Profile
            <select value={profile} onChange={(e) => setProfile(e.target.value)} className={input} aria-label="Agent profile" data-testid="agent-profile">
              {profiles.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name.en} · {p.name.et}
                </option>
              ))}
              {profiles.length === 0 && <option value="auto">Auto</option>}
            </select>
          </label>
          <label className="flex items-center gap-1">
            Workspace
            <select value={workspaceId} onChange={(e) => setWorkspaceId(e.target.value)} className={input} aria-label="Workspace" data-testid="agent-workspace">
              <option value="">None (no file access)</option>
              {workspaces.map((w) => (
                <option key={w.id} value={w.id}>
                  {w.name}
                  {w.readOnly ? ' (read-only)' : ''}
                </option>
              ))}
            </select>
          </label>
          <label className="flex items-center gap-1" title="The task neither reads nor writes long-term memory.">
            <input type="checkbox" checked={temporary} onChange={(e) => setTemporary(e.target.checked)} /> No memory
          </label>
          {!localOnly && (
            <label className="flex items-center gap-1" title="Only if no model on this computer can run the task. File contents and command output would then be sent to the hosted model.">
              <input type="checkbox" checked={allowCloud} onChange={(e) => setAllowCloud(e.target.checked)} /> Allow a hosted model
            </label>
          )}
          <button type="submit" disabled={objective.trim().length < 3 || busy} className="ml-auto rounded-md bg-[var(--accent)] px-3 py-1 text-sm text-white disabled:opacity-50" data-testid="agent-start">
            Start task
          </button>
        </div>
        {chosen && (
          <p className="text-xs text-[var(--text-muted)]">
            {chosen.description.en} Limits: {chosen.budget.maxModelCalls} model calls, {chosen.budget.maxToolCalls} tool calls, {Math.round(chosen.budget.maxDurationMs / 60000)} minutes.
          </p>
        )}
        {workspaces.length === 0 && (
          <p className="text-xs text-[var(--text-muted)]">
            No folder is approved yet, so a task can calculate and reason but cannot read or change files.{' '}
            <Link href="/agents/setup" className="text-[var(--accent)] hover:underline">
              Approve a workspace folder
            </Link>
            .
          </p>
        )}
      </form>
      {error && (
        <p className="mt-2 text-sm text-red-500" role="alert">
          {error}
        </p>
      )}

      <ul className="mt-4 space-y-1" data-testid="agent-tasks">
        {tasks === undefined && <li className="text-sm text-[var(--text-muted)]">Loading…</li>}
        {tasks?.length === 0 && <li className="text-sm text-[var(--text-muted)]">No tasks yet.</li>}
        {tasks?.map((t) => (
          <li key={t.id}>
            <Link href={`/agents/${t.id}`} className="block rounded-md border border-[var(--border)] px-3 py-2 hover:bg-[var(--bg-subtle)]">
              <span className="line-clamp-2 text-sm">{t.objective}</span>
              <span className="mt-0.5 flex flex-wrap gap-x-3 text-xs text-[var(--text-muted)]">
                <span className={stateTone(t.state)} data-testid="task-state">
                  {STATE_LABEL[t.state]}
                </span>
                <span>{t.profile}</span>
                {t.pendingApprovals ? <span className="text-amber-600">{t.pendingApprovals} waiting for you</span> : null}
                {t.temporary && <span>no memory</span>}
                <span>{new Date(t.createdAt).toISOString().slice(0, 16).replace('T', ' ')}</span>
              </span>
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
}
