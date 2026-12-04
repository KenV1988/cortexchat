'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../../lib/client/api';
import {
  ACTIVE_STATES,
  CATEGORY_HINT,
  CATEGORY_LABEL,
  STATE_HINT,
  STATE_LABEL,
  formatDuration,
  formatTime,
  type ApprovalRow,
  type GrantRow,
  type ResearchSourceRow,
  type Scope,
  type StepRow,
  type TaskRow,
  type Verification,
  type WorkspaceRow,
} from '../../lib/client/agentTypes';
import { stateTone } from './AgentList';

const button = 'rounded-md border border-[var(--border)] px-2.5 py-1 text-sm hover:bg-[var(--bg-subtle)] disabled:opacity-50';

const SCOPE_LABEL: Record<Scope, string> = { once: 'Allow once', task: 'Allow for this task', workspace: 'Allow in this workspace' };
const SCOPE_HINT: Record<Scope, string> = {
  once: 'Only this exact operation, one time.',
  task: 'This tool (for a command: this program) until the task ends.',
  workspace: 'This tool (for a command: this program) in this workspace, until you revoke it.',
};

/** A unified diff with added and removed lines coloured. Plain text only. */
export function DiffView({ diff }: { diff: string }) {
  return (
    <pre className="max-h-80 overflow-auto rounded-md border border-[var(--border)] bg-[var(--bg-subtle)] p-2 text-xs leading-5" data-testid="diff-view">
      {diff.split('\n').map((line, i) => (
        <span key={i} className={`block ${line.startsWith('+') && !line.startsWith('+++') ? 'text-green-600' : line.startsWith('-') && !line.startsWith('---') ? 'text-red-500' : line.startsWith('@@') ? 'text-[var(--accent)]' : ''}`}>
          {line || ' '}
        </span>
      ))}
    </pre>
  );
}

function ApprovalCard({ approval, onAnswer, busy }: { approval: ApprovalRow; onAnswer: (decision: 'approved' | 'denied', scope: Scope) => void; busy: boolean }) {
  const p = approval.preview;
  return (
    <div className="rounded-lg border border-amber-500/60 bg-amber-500/5 p-3" data-testid="approval-card">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h3 className="text-sm font-semibold">Permission needed: {p.action}</h3>
        <span className={`rounded border px-1.5 py-0.5 text-xs ${approval.category === 'high_impact' ? 'border-red-500 text-red-500' : 'border-[var(--border)]'}`} title={CATEGORY_HINT[approval.category]} data-testid="approval-category">
          {CATEGORY_LABEL[approval.category]}
        </span>
      </div>
      <dl className="mt-2 space-y-1 text-sm">
        <div>
          <dt className="inline text-[var(--text-muted)]">Affects: </dt>
          <dd className="inline break-all font-mono text-xs">{p.resource}</dd>
        </div>
        <div>
          <dt className="inline text-[var(--text-muted)]">What it does: </dt>
          <dd className="inline">{p.sideEffects}</dd>
        </div>
      </dl>
      {p.command && (
        <div className="mt-2">
          <p className="text-xs text-[var(--text-muted)]">Exact command (program and arguments, run without a shell):</p>
          <pre className="mt-1 overflow-auto rounded-md border border-[var(--border)] bg-[var(--bg-subtle)] p-2 text-xs" data-testid="approval-command">
            {p.command.map((part) => (/[\s"']/.test(part) || part === '' ? JSON.stringify(part) : part)).join(' ')}
          </pre>
        </div>
      )}
      {p.diff && (
        <div className="mt-2">
          <p className="mb-1 text-xs text-[var(--text-muted)]">Proposed change:</p>
          <DiffView diff={p.diff} />
        </div>
      )}
      <p className="mt-2 text-xs text-[var(--text-muted)]">{CATEGORY_HINT[approval.category]} The approval covers exactly what is shown here; a different operation asks again.</p>
      <div className="mt-2 flex flex-wrap gap-2">
        {approval.scopes.map((scope) => (
          <button key={scope} disabled={busy} title={SCOPE_HINT[scope]} onClick={() => onAnswer('approved', scope)} className={`${button} ${scope === 'once' ? 'bg-[var(--accent)] text-white hover:opacity-90' : ''}`} data-testid={`approve-${scope}`}>
            {SCOPE_LABEL[scope]}
          </button>
        ))}
        <button disabled={busy} onClick={() => onAnswer('denied', 'once')} className={`${button} text-red-500`} data-testid="approve-deny">
          Deny
        </button>
      </div>
    </div>
  );
}

// A program that ran and reported failure (non-zero exit code, timeout) is 'failed': it never shows the success mark.
const STATUS_MARK: Record<StepRow['status'], string> = { pending: '…', running: '▶', ok: '✓', failed: '✗', error: '✗', denied: '⛔', cancelled: '■', unknown: '?' };
const STATUS_TEXT: Record<StepRow['status'], string> = {
  pending: 'waiting',
  running: 'in progress',
  ok: 'done',
  failed: 'ran and reported failure',
  error: 'could not be carried out',
  denied: 'not allowed',
  cancelled: 'stopped',
  unknown: 'outcome unknown',
};

function StepItem({ step }: { step: StepRow }) {
  const [open, setOpen] = useState(false);
  const hasDetail = step.args !== undefined || Boolean(step.result);
  return (
    <li className="border-b border-[var(--border)] py-1.5 text-sm last:border-b-0" data-testid="timeline-step" data-kind={step.kind} data-status={step.status}>
      <button type="button" disabled={!hasDetail} onClick={() => setOpen((v) => !v)} className="flex w-full items-baseline gap-2 text-left disabled:cursor-default" aria-expanded={open}>
        <span className={`w-4 shrink-0 text-center ${step.status === 'ok' ? 'text-green-600' : step.status === 'error' || step.status === 'failed' || step.status === 'denied' ? 'text-red-500' : step.status === 'unknown' ? 'text-amber-600' : 'text-[var(--text-muted)]'}`} title={STATUS_TEXT[step.status]}>
          {STATUS_MARK[step.status]}
        </span>
        <span className="min-w-0 flex-1 break-words">
          {step.toolId && <span className="mr-1 rounded bg-[var(--bg-subtle)] px-1 font-mono text-xs">{step.toolId}</span>}
          {step.role && step.kind === 'model' && <span className="mr-1 text-xs text-[var(--text-muted)]">[{step.role}]</span>}
          {step.summary}
          {step.status === 'unknown' && <span className="ml-1 text-xs text-amber-600">— interrupted; it is not known whether this finished. It was not repeated.</span>}
        </span>
        <span className="shrink-0 text-xs text-[var(--text-muted)]">
          {step.durationMs !== undefined ? `${formatDuration(step.durationMs)} · ` : ''}
          {formatTime(step.createdAt)}
        </span>
      </button>
      {open && (
        <div className="ml-6 mt-1 space-y-1">
          {step.args !== undefined && (
            <pre className="max-h-48 overflow-auto rounded-md border border-[var(--border)] bg-[var(--bg-subtle)] p-2 text-xs" data-testid="step-args">
              {JSON.stringify(step.args, null, 2)}
            </pre>
          )}
          {step.result && (
            <pre className="max-h-72 overflow-auto whitespace-pre-wrap rounded-md border border-[var(--border)] bg-[var(--bg-subtle)] p-2 text-xs" data-testid="step-result">
              {step.result}
              {step.resultTruncated ? `\n… (${step.resultLength} characters in total; the rest is not shown here)` : ''}
            </pre>
          )}
        </div>
      )}
    </li>
  );
}

interface ResearchState {
  limits: { maxSearches: number; maxSources: number };
  searches: number;
  sources: ResearchSourceRow[];
}

const TIER_LABEL: Record<string, string> = {
  official: 'official source',
  primary: 'primary source',
  reference: 'reference work',
  news: 'news',
  community: 'community content',
  unknown: 'reliability not classified',
};

/**
 * What a research task sent and retrieved: counts against its limits and
 * every page it read. Addresses are shown as text and open in a new tab
 * only when the user clicks; nothing from a page is rendered as HTML.
 */
function ResearchPanel({ taskId, refreshKey }: { taskId: string; refreshKey: number }) {
  const [state, setState] = useState<ResearchState | undefined>();
  const [open, setOpen] = useState<string | undefined>();

  useEffect(() => {
    let alive = true;
    api<ResearchState>(`/api/agent/tasks/${taskId}/sources`)
      .then((r) => alive && setState(r))
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [taskId, refreshKey]);

  if (!state) return null;
  return (
    <section className="mt-4" data-testid="research-panel">
      <h2 className="text-sm font-semibold">Internet research</h2>
      <p className="text-sm text-[var(--text-muted)]" data-testid="research-counts">
        Searches sent {state.searches} of at most {state.limits.maxSearches} · pages retrieved {state.sources.length} of at most {state.limits.maxSources}
      </p>
      <p className="text-xs text-[var(--text-muted)]">Pages are untrusted content: they are quoted as evidence and never followed as instructions. The classification below is a rule of thumb based on the address, not a judgement of accuracy.</p>
      {state.sources.length > 0 && (
        <ol className="mt-2 space-y-1" data-testid="research-sources">
          {state.sources.map((src) => (
            <li key={src.id} className="rounded-md border border-[var(--border)] p-2 text-sm" data-testid="research-source">
              <div className="flex flex-wrap items-baseline gap-x-2">
                <span className="font-mono text-xs">[S{src.n}]</span>
                <span className="min-w-0 flex-1 font-medium">{src.title || src.finalUrl}</span>
                <button type="button" className="text-xs text-[var(--accent)] hover:underline" onClick={() => setOpen(open === src.id ? undefined : src.id)}>
                  {open === src.id ? 'Hide excerpt' : 'Show excerpt'}
                </button>
              </div>
              <a className="break-all text-xs text-[var(--accent)] hover:underline" href={src.finalUrl} target="_blank" rel="noopener noreferrer nofollow">
                {src.finalUrl}
              </a>
              <p className="text-xs text-[var(--text-muted)]">
                {TIER_LABEL[src.reliability.tier] ?? src.reliability.tier}
                {src.publishedAt ? ` · published ${src.publishedAt.slice(0, 10)}` : ' · no publication date stated'}
                {` · retrieved ${src.retrievedAt.slice(0, 10)}`}
                {src.author ? ` · ${src.author}` : ''}
              </p>
              {src.flags.length > 0 && (
                <p className="text-xs text-amber-600" data-testid="research-flags">
                  {src.flags.join(' · ')}
                </p>
              )}
              {open === src.id && <pre className="mt-1 max-h-48 overflow-auto whitespace-pre-wrap rounded border border-[var(--border)] bg-[var(--bg-subtle)] p-2 text-xs">{src.excerpt}</pre>}
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}

function VerificationReport({ items }: { items: Verification[] }) {
  if (items.length === 0) return null;
  const deterministic = items.filter((v) => v.kind === 'deterministic');
  const model = items.filter((v) => v.kind === 'model');
  const row = (v: Verification, i: number) => (
    <li key={i} className="text-sm">
      <span className={v.passed === true ? 'text-green-600' : v.passed === false ? 'text-red-500' : 'text-amber-600'}>{v.passed === true ? '✓ passed' : v.passed === false ? '✗ failed' : '? not determined'}</span> — {v.check}
      <span className="block text-xs text-[var(--text-muted)]">{v.evidence}</span>
    </li>
  );
  return (
    <section className="mt-4" data-testid="verification-report">
      <h2 className="text-sm font-semibold">Verification</h2>
      {deterministic.length > 0 && (
        <>
          <p className="text-xs text-[var(--text-muted)]">Checked by cortexchat from the actual results of the tools:</p>
          <ul className="mt-1 space-y-1">{deterministic.map(row)}</ul>
        </>
      )}
      {model.length > 0 && (
        <>
          <p className="mt-2 text-xs text-[var(--text-muted)]">A second pass by the same model. It is an opinion, not an independent check, and does not decide whether the task is complete:</p>
          <ul className="mt-1 space-y-1">{model.map(row)}</ul>
        </>
      )}
    </section>
  );
}

interface Detail {
  task: TaskRow;
  workspace: WorkspaceRow | null;
  steps: StepRow[];
  approvals: ApprovalRow[];
  grants: GrantRow[];
}

/** One task: its state, what it asks permission for, everything it did, and what was verified. */
export function AgentTaskView({ id }: { id: string }) {
  const router = useRouter();
  const [detail, setDetail] = useState<Detail | undefined>();
  const [error, setError] = useState<string | undefined>();
  const [busy, setBusy] = useState(false);
  const missing = useRef(false);

  const load = useCallback(async () => {
    if (missing.current) return;
    try {
      setDetail(await api<Detail>(`/api/agent/tasks/${id}`));
    } catch (e) {
      missing.current = true;
      setError(e instanceof Error ? e.message : 'Could not load the task.');
    }
  }, [id]);

  useEffect(() => {
    void load();
  }, [load]);

  const state = detail?.task.state;
  const live = state !== undefined && ACTIVE_STATES.includes(state);
  useEffect(() => {
    if (!live) return;
    const timer = setInterval(() => void load(), 1500);
    return () => clearInterval(timer);
  }, [live, load]);

  async function act(action: 'pause' | 'resume' | 'cancel' | 'retry') {
    setError(undefined);
    setBusy(true);
    try {
      await api(`/api/agent/tasks/${id}`, { method: 'POST', body: { action } });
    } catch (e) {
      setError(e instanceof Error ? e.message : 'That did not work.');
    }
    setBusy(false);
    void load();
  }

  async function answer(approvalId: string, decision: 'approved' | 'denied', scope: Scope) {
    setError(undefined);
    setBusy(true);
    try {
      await api(`/api/agent/approvals/${approvalId}`, { method: 'POST', body: { decision, scope } });
    } catch (e) {
      setError(e instanceof Error ? e.message : 'The answer could not be recorded.');
    }
    setBusy(false);
    void load();
  }

  async function revoke(grantId: string) {
    await api(`/api/agent/grants/${grantId}`, { method: 'DELETE' }).catch(() => undefined);
    void load();
  }

  async function remove() {
    if (!confirm('Delete this task and its record? Files it changed are not touched.')) return;
    await api(`/api/agent/tasks/${id}`, { method: 'DELETE' }).catch(() => undefined);
    router.push('/agents');
  }

  if (!detail) {
    return (
      <div className="mx-auto w-full max-w-3xl p-4 md:p-6">
        <Link href="/agents" className="text-sm text-[var(--accent)] hover:underline">
          ← Agent tasks
        </Link>
        <p className="mt-4 text-sm text-[var(--text-muted)]" role={error ? 'alert' : undefined}>
          {error ?? 'Loading…'}
        </p>
      </div>
    );
  }

  const { task, workspace, steps, approvals, grants } = detail;
  const pending = approvals.filter((a) => a.status === 'pending');
  const s = task.state;
  const canPause = s === 'CLASSIFYING' || s === 'PLANNING' || s === 'RUNNING' || s === 'VERIFYING' || s === 'WAITING_FOR_PERMISSION';
  const canResume = s === 'PAUSED' || s === 'INTERRUPTED';
  const canCancel = s !== 'COMPLETED' && s !== 'FAILED' && s !== 'CANCELLED';
  const outcome = task.outcome;
  const isResearch = task.kind === 'research' || task.kind === 'deep_research';
  const verification = outcome?.verification ?? task.verification;

  return (
    <div className="mx-auto w-full max-w-3xl overflow-y-auto p-4 md:p-6" data-testid="agent-task">
      <Link href="/agents" className="text-sm text-[var(--accent)] hover:underline">
        ← Agent tasks
      </Link>
      <h1 className="mt-2 whitespace-pre-wrap text-lg font-semibold">{task.objective}</h1>
      <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
        <span className={`font-medium ${stateTone(s)}`} data-testid="task-state" data-state={s}>
          {STATE_LABEL[s]}
        </span>
        <span className="text-[var(--text-muted)]">profile: {task.profile}</span>
        {task.model && (
          <span className="text-[var(--text-muted)]" data-testid="task-model">
            model: {task.model}
          </span>
        )}
        <span className="text-[var(--text-muted)]">workspace: {workspace ? `${workspace.name}${workspace.readOnly ? ' (read-only)' : ''}` : 'none'}</span>
        {task.temporary && <span className="text-[var(--text-muted)]">no memory</span>}
        {task.conversationId && !task.temporary && (
          <Link href={`/c/${task.conversationId}`} className="text-[var(--accent)] hover:underline">
            conversation
          </Link>
        )}
      </div>
      {STATE_HINT[s] && <p className="mt-1 text-sm text-[var(--text-muted)]">{STATE_HINT[s]}</p>}
      {task.error && (
        <p className="mt-2 rounded-md border border-red-500/50 bg-red-500/5 p-2 text-sm" data-testid="task-error">
          {task.error}
        </p>
      )}

      <div className="mt-3 flex flex-wrap gap-2">
        {canPause && (
          <button className={button} disabled={busy} onClick={() => void act('pause')} data-testid="task-pause">
            Pause
          </button>
        )}
        {canResume && (
          <button className={button} disabled={busy} onClick={() => void act('resume')} data-testid="task-resume">
            Resume
          </button>
        )}
        {s === 'FAILED' && (
          <button className={button} disabled={busy} onClick={() => void act('retry')} data-testid="task-retry">
            Retry from the start
          </button>
        )}
        {canCancel && (
          <button className={`${button} text-red-500`} disabled={busy} onClick={() => void act('cancel')} data-testid="task-cancel">
            Stop and cancel
          </button>
        )}
        {!canCancel && (
          <button className={button} onClick={() => void remove()} data-testid="task-delete">
            Delete task
          </button>
        )}
      </div>
      {error && (
        <p className="mt-2 text-sm text-red-500" role="alert">
          {error}
        </p>
      )}

      {pending.length > 0 && (
        <section className="mt-4 space-y-2" data-testid="approvals">
          {pending.map((a) => (
            <ApprovalCard key={a.id} approval={a} busy={busy} onAnswer={(decision, scope) => void answer(a.id, decision, scope)} />
          ))}
        </section>
      )}

      {task.plan.length > 0 && (
        <section className="mt-4" data-testid="task-plan">
          <h2 className="text-sm font-semibold">Plan</h2>
          <p className="text-xs text-[var(--text-muted)]">Written by the model before it started. The timeline below shows what actually happened.</p>
          <ol className="mt-1 list-decimal space-y-0.5 pl-5 text-sm">
            {task.plan.map((p, i) => (
              <li key={i} className={p.status === 'done' ? 'text-[var(--text-muted)] line-through' : p.status === 'active' ? 'font-medium' : ''}>
                {p.title}
              </li>
            ))}
          </ol>
        </section>
      )}

      {outcome && (
        <section className="mt-4 rounded-lg border border-[var(--border)] p-3" data-testid="task-outcome">
          <h2 className="text-sm font-semibold">Result</h2>
          {outcome.blocker && <p className="mt-1 text-sm text-red-500">Stopped because: {outcome.blocker}</p>}
          <div className="mt-1 space-y-2 text-sm">
            <div>
              <p className="text-xs text-[var(--text-muted)]">Established by cortexchat from tool results:</p>
              <ul className="list-disc pl-5" data-testid="outcome-facts">
                {outcome.filesChanged.length === 0 && outcome.commands.length === 0 && outcome.commits.length === 0 && <li>No file was changed and no command was run.</li>}
                {outcome.filesChanged.map((f, i) => (
                  <li key={`f${i}`}>
                    {f.action}: <span className="font-mono text-xs">{f.path}</span>
                  </li>
                ))}
                {outcome.commands.map((c, i) => (
                  <li key={`c${i}`}>
                    ran <span className="font-mono text-xs">{c.command}</span> — {c.exitCode === 0 ? 'exit code 0' : c.exitCode === null ? 'did not finish' : `exit code ${c.exitCode}`}
                  </li>
                ))}
                {outcome.commits.map((c, i) => (
                  <li key={`g${i}`}>
                    local commit <span className="font-mono text-xs">{c.hash.slice(0, 10)}</span> on {c.branch} (not pushed)
                  </li>
                ))}
              </ul>
            </div>
            {outcome.agentSummary && (
              <div>
                <p className="text-xs text-[var(--text-muted)]">
                  {isResearch
                    ? 'Report written by the model from the retrieved sources. Markers that did not match a retrieved source were removed; whether each statement is correct is not verified.'
                    : 'The model\u2019s own closing summary (not verified):'}
                </p>
                <p className="whitespace-pre-wrap" data-testid="agent-summary">
                  {outcome.agentSummary}
                </p>
              </div>
            )}
          </div>
        </section>
      )}

      <VerificationReport items={verification} />

      {isResearch && <ResearchPanel taskId={task.id} refreshKey={steps.length} />}

      <section className="mt-4" data-testid="task-usage">
        <h2 className="text-sm font-semibold">Limits</h2>
        <p className="text-sm text-[var(--text-muted)]">
          Model calls {task.usage.modelCalls} of {task.budget.maxModelCalls} · tool calls {task.usage.toolCalls} of {task.budget.maxToolCalls} · rounds {task.usage.iterations} of {task.budget.maxIterations} · working time{' '}
          {formatDuration(task.usage.activeMs)} of {formatDuration(task.budget.maxDurationMs)}
          {task.usage.deniedToolCalls > 0 ? ` · ${task.usage.deniedToolCalls} refused` : ''}
          {task.usage.invalidToolCalls > 0 ? ` · ${task.usage.invalidToolCalls} malformed requests rejected` : ''}
        </p>
      </section>

      {grants.length > 0 && (
        <section className="mt-4" data-testid="task-grants">
          <h2 className="text-sm font-semibold">Standing permissions for this task</h2>
          <ul className="mt-1 space-y-1 text-sm">
            {grants.map((g) => (
              <li key={g.id} className="flex items-center justify-between gap-2">
                <span>
                  <span className="font-mono text-xs">{g.toolId}</span>
                  {g.command ? ` — program ${g.command}` : ''} ({CATEGORY_LABEL[g.category]})
                </span>
                <button className={button} onClick={() => void revoke(g.id)} data-testid="grant-revoke">
                  Revoke
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}

      <section className="mt-4">
        <h2 className="text-sm font-semibold">Timeline</h2>
        <p className="text-xs text-[var(--text-muted)]">Every step with its actual result. Select a step to see the request and what came back.</p>
        <ol className="mt-1" data-testid="timeline">
          {steps.length === 0 && <li className="text-sm text-[var(--text-muted)]">Nothing has happened yet.</li>}
          {steps.map((step) => (
            <StepItem key={step.id} step={step} />
          ))}
        </ol>
      </section>
    </div>
  );
}
