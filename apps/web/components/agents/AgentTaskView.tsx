'use client';

import {
  ArrowLeft,
  Ban,
  CheckCircle2,
  CircleHelp,
  Cloud,
  Cpu,
  Globe,
  GlobeLock,
  Pause,
  Play,
  RotateCcw,
  Trash2,
  XCircle,
} from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../../lib/client/api';
import {
  ACTIVE_STATES,
  type GrantRow,
  type Scope,
  type StepRow,
  type TaskRow,
  type Verification,
  type WorkspaceRow,
} from '../../lib/client/agentTypes';
import type { MessageKey } from '../../lib/i18n';
import { useI18n } from '../../lib/i18n/client';
import {
  Badge,
  Button,
  Card,
  ConfirmDialog,
  ErrorNotice,
  Notice,
  Page,
  Skeleton,
  useToast,
} from '../ui';
import { parseReport, shortHash } from './agentView';
import { ApprovalCard, type Approval } from './ApprovalCard';
import type { SystemStatus } from './EnvironmentStatus';
import { ReportText, ResearchPanel, type ResearchState } from './ResearchPanel';
import { KindBadge, TaskStateBadge } from './status';
import { Timeline } from './Timeline';

export { DiffView } from './ApprovalCard';

type Task = TaskRow & {
  options?: { internet?: boolean; collectionIds?: string[] };
  usage: TaskRow['usage'] & { tainted?: boolean };
};

interface Detail {
  task: Task;
  workspace: WorkspaceRow | null;
  steps: StepRow[];
  approvals: Approval[];
  grants: GrantRow[];
}

interface ModelRow {
  id: string;
  local: boolean;
  hosted: boolean;
}

function VerificationReport({ items }: { items: Verification[] }) {
  const { t } = useI18n();
  if (items.length === 0) return null;
  const deterministic = items.filter((v) => v.kind === 'deterministic');
  const model = items.filter((v) => v.kind === 'model');
  const row = (v: Verification, i: number) => {
    const Icon = v.passed === true ? CheckCircle2 : v.passed === false ? XCircle : CircleHelp;
    return (
      <li
        key={i}
        className="flex gap-2.5 py-2 text-sm"
        data-testid="verification-item"
        data-passed={String(v.passed)}
      >
        <Icon
          size={16}
          aria-hidden
          className={
            v.passed === true
              ? 'text-success mt-0.5 shrink-0'
              : v.passed === false
                ? 'text-danger mt-0.5 shrink-0'
                : 'text-warning mt-0.5 shrink-0'
          }
        />
        <div className="min-w-0">
          <p className="text-fg">
            <span className="font-medium">
              {v.passed === true
                ? t('agents.verification.passed')
                : v.passed === false
                  ? t('agents.verification.failed')
                  : t('agents.verification.undetermined')}
            </span>
            {' — '}
            <span lang="en">{v.check}</span>
          </p>
          <p className="text-fg-muted text-xs break-words" lang="en">
            {v.evidence}
          </p>
        </div>
      </li>
    );
  };
  return (
    <Card data-testid="verification-report" aria-labelledby="verification-title">
      <h2 id="verification-title" className="text-fg text-md font-semibold">
        {t('agents.verification.title')}
      </h2>
      {deterministic.length > 0 && (
        <>
          <p className="text-fg-muted mt-1 text-xs">{t('agents.verification.deterministic')}</p>
          <ul className="divide-line divide-y">{deterministic.map(row)}</ul>
        </>
      )}
      {model.length > 0 && (
        <>
          <p className="text-fg-muted mt-3 text-xs">{t('agents.verification.model')}</p>
          <ul className="divide-line divide-y">{model.map(row)}</ul>
        </>
      )}
    </Card>
  );
}

function Meter({ label, used, max }: { label: string; used: string; max: string }) {
  const { t } = useI18n();
  return (
    <div className="flex items-baseline justify-between gap-3 py-1.5 text-sm">
      <dt className="text-fg-muted">{label}</dt>
      <dd className="text-fg font-medium tabular-nums">{t('agents.usage.of', { used, max })}</dd>
    </div>
  );
}

/** One task: its state, what it asks permission for, everything it did, and what was verified. */
export function AgentTaskView({ id }: { id: string }) {
  const { t, fmt } = useI18n();
  const toast = useToast();
  const router = useRouter();
  const [detail, setDetail] = useState<Detail | undefined>();
  const [loadError, setLoadError] = useState<unknown>();
  const [actionError, setActionError] = useState<unknown>();
  const [busy, setBusy] = useState(false);
  const [research, setResearch] = useState<ResearchState | undefined>();
  const [researchFailed, setResearchFailed] = useState(false);
  const [models, setModels] = useState<ModelRow[] | undefined>();
  const [system, setSystem] = useState<SystemStatus | undefined>();
  const [confirm, setConfirm] = useState<'delete' | 'cancel' | undefined>();
  const missing = useRef(false);

  const load = useCallback(async () => {
    if (missing.current) return;
    try {
      setDetail(await api<Detail>(`/api/agent/tasks/${id}`));
      setLoadError(undefined);
    } catch (e) {
      missing.current = true;
      setLoadError(e);
    }
  }, [id]);

  useEffect(() => {
    void load();
    void api<{ models: ModelRow[] }>('/api/models')
      .then((d) => setModels(d.models))
      .catch(() => setModels([]));
    void api<SystemStatus>('/api/system')
      .then(setSystem)
      .catch(() => undefined);
  }, [load]);

  const state = detail?.task.state;
  const live = state !== undefined && ACTIVE_STATES.includes(state);
  useEffect(() => {
    if (!live) return;
    const timer = setInterval(() => void load(), 1500);
    return () => clearInterval(timer);
  }, [live, load]);

  const isResearch = detail?.task.kind === 'research' || detail?.task.kind === 'deep_research';
  const stepCount = detail?.steps.length ?? 0;
  useEffect(() => {
    if (!isResearch) return;
    let alive = true;
    api<ResearchState>(`/api/agent/tasks/${id}/sources`)
      .then((r) => {
        if (!alive) return;
        setResearch(r);
        setResearchFailed(false);
      })
      .catch(() => alive && setResearchFailed(true));
    return () => {
      alive = false;
    };
  }, [id, isResearch, stepCount, state]);

  const report = useMemo(
    () =>
      detail?.task.outcome?.agentSummary
        ? parseReport(detail.task.outcome.agentSummary)
        : undefined,
    [detail?.task.outcome?.agentSummary],
  );

  async function act(action: 'pause' | 'resume' | 'cancel' | 'retry') {
    setActionError(undefined);
    setBusy(true);
    try {
      await api(`/api/agent/tasks/${id}`, { method: 'POST', body: { action } });
    } catch (e) {
      setActionError(e);
    }
    setBusy(false);
    setConfirm(undefined);
    void load();
  }

  async function answer(approvalId: string, decision: 'approved' | 'denied', scope: Scope) {
    setActionError(undefined);
    setBusy(true);
    try {
      await api(`/api/agent/approvals/${approvalId}`, {
        method: 'POST',
        body: { decision, scope },
      });
    } catch (e) {
      setActionError(e);
    }
    setBusy(false);
    void load();
  }

  async function revoke(grantId: string) {
    try {
      await api(`/api/agent/grants/${grantId}`, { method: 'DELETE' });
      toast({ tone: 'success', message: t('permissions.grants.revoked') });
    } catch (e) {
      setActionError(e);
    }
    void load();
  }

  async function remove() {
    setBusy(true);
    try {
      await api(`/api/agent/tasks/${id}`, { method: 'DELETE' });
      router.push('/agents');
    } catch (e) {
      setActionError(e);
      setBusy(false);
      setConfirm(undefined);
    }
  }

  const back = (
    <Link
      href="/agents"
      className="text-accent-fg inline-flex items-center gap-1 text-sm font-medium hover:underline"
    >
      <ArrowLeft size={14} aria-hidden />
      {t('agents.backToList')}
    </Link>
  );

  if (!detail) {
    return (
      <Page width="wide">
        {back}
        {loadError !== undefined ? (
          <ErrorNotice error={loadError} className="mt-4" />
        ) : (
          <Skeleton className="mt-4 h-40 w-full" />
        )}
      </Page>
    );
  }

  const { task, workspace, steps, approvals, grants } = detail;
  const pending = approvals.filter((a) => a.status === 'pending');
  const answered = approvals.filter((a) => a.status !== 'pending');
  const s = task.state;
  const canPause =
    s === 'CLASSIFYING' ||
    s === 'PLANNING' ||
    s === 'RUNNING' ||
    s === 'VERIFYING' ||
    s === 'WAITING_FOR_PERMISSION';
  const canResume = s === 'PAUSED' || s === 'INTERRUPTED';
  const canCancel = s !== 'COMPLETED' && s !== 'FAILED' && s !== 'CANCELLED';
  const outcome = task.outcome;
  const verification = outcome?.verification ?? task.verification;
  const unknownSteps = steps.filter((step) => step.status === 'unknown').length;
  const tainted = task.usage.tainted === true;
  const localOnly = system?.privacy?.localOnly === true;

  // Where the model runs comes from the live model list, not from the model's name.
  const modelRows = task.model && models ? models.filter((m) => m.id === task.model) : [];
  const where: 'local' | 'hosted' | 'unknown' | undefined = !task.model
    ? undefined
    : models === undefined
      ? undefined
      : modelRows.some((m) => m.hosted)
        ? 'hosted'
        : modelRows.some((m) => m.local)
          ? 'local'
          : 'unknown';

  const stateHint =
    s === 'INTERRUPTED' && unknownSteps > 0
      ? t('agents.stateHint.INTERRUPTED_unknown', { count: unknownSteps })
      : s === 'INTERRUPTED' ||
          s === 'WAITING_FOR_PERMISSION' ||
          s === 'PAUSED' ||
          s === 'CANCELLED' ||
          s === 'FAILED'
        ? t(`agents.stateHint.${s}` as MessageKey)
        : undefined;
  const hintTone =
    s === 'FAILED'
      ? 'danger'
      : s === 'INTERRUPTED' || s === 'WAITING_FOR_PERMISSION'
        ? 'warning'
        : 'info';

  const planDone = task.plan.filter((p) => p.status === 'done').length;
  const planUntracked = task.plan.some((p) => p.status === 'untracked');

  return (
    <Page width="wide">
      <div data-testid="agent-task">
        {back}

        <header className="mt-3 mb-5">
          <div className="flex flex-wrap items-center gap-1.5">
            <TaskStateBadge state={s} />
            <KindBadge kind={task.kind} />
            {where === 'local' && (
              <Badge
                tone="local"
                icon={<Cpu size={12} aria-hidden />}
                title={t('agents.inference.localHint')}
              >
                {t('agents.inference.local')}
              </Badge>
            )}
            {where === 'hosted' && (
              <Badge
                tone="cloud"
                icon={<Cloud size={12} aria-hidden />}
                title={t('agents.inference.hostedHint')}
              >
                {t('agents.inference.hosted')}
              </Badge>
            )}
            {task.options?.internet ? (
              <Badge tone="info" icon={<Globe size={12} aria-hidden />}>
                {t('agents.inference.internetOn')}
              </Badge>
            ) : (
              <Badge tone="neutral" icon={<GlobeLock size={12} aria-hidden />}>
                {t('agents.inference.internetOff')}
              </Badge>
            )}
          </div>
          <h1 className="text-fg mt-2 text-xl font-semibold break-words whitespace-pre-wrap">
            {task.objective}
          </h1>
        </header>

        <div
          className="mb-4 flex flex-wrap gap-2"
          role="group"
          aria-label={t('agents.actions.label')}
        >
          {canPause && (
            <Button
              size="sm"
              disabled={busy}
              icon={<Pause size={14} aria-hidden />}
              onClick={() => void act('pause')}
              data-testid="task-pause"
            >
              {t('agents.actions.pause')}
            </Button>
          )}
          {canResume && (
            <Button
              size="sm"
              variant="primary"
              disabled={busy}
              icon={<Play size={14} aria-hidden />}
              onClick={() => void act('resume')}
              data-testid="task-resume"
            >
              {t('agents.actions.resume')}
            </Button>
          )}
          {s === 'FAILED' && (
            <Button
              size="sm"
              disabled={busy}
              icon={<RotateCcw size={14} aria-hidden />}
              onClick={() => void act('retry')}
              data-testid="task-retry"
            >
              {t('agents.actions.retry')}
            </Button>
          )}
          {canCancel && (
            <Button
              size="sm"
              variant="danger-ghost"
              disabled={busy}
              icon={<Ban size={14} aria-hidden />}
              onClick={() => setConfirm('cancel')}
              data-testid="task-cancel"
            >
              {t('agents.actions.cancel')}
            </Button>
          )}
          {!canCancel && (
            <Button
              size="sm"
              variant="danger-ghost"
              disabled={busy}
              icon={<Trash2 size={14} aria-hidden />}
              onClick={() => setConfirm('delete')}
              data-testid="task-delete"
            >
              {t('agents.actions.delete')}
            </Button>
          )}
        </div>

        {actionError !== undefined && <ErrorNotice error={actionError} className="mb-4" />}
        {stateHint && (
          <Notice tone={hintTone} className="mb-4" data-testid="task-state-hint">
            {stateHint}
          </Notice>
        )}
        {task.error && (
          <Notice
            tone="danger"
            title={t('agents.view.error')}
            className="mb-4"
            data-testid="task-error"
          >
            <span lang="en" className="break-words">
              {task.error}
            </span>
          </Notice>
        )}

        <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_20rem]">
          <div className="min-w-0 space-y-6">
            {pending.length > 0 && (
              <section
                className="space-y-3"
                data-testid="approvals"
                aria-label={t('permissions.request.heading', { count: pending.length })}
              >
                {pending.map((a) => (
                  <ApprovalCard
                    key={a.id}
                    approval={a}
                    busy={busy}
                    tainted={tainted}
                    onAnswer={(decision, scope) => void answer(a.id, decision, scope)}
                  />
                ))}
              </section>
            )}

            {outcome && (
              <Card data-testid="task-outcome" aria-labelledby="outcome-title">
                <h2 id="outcome-title" className="text-fg text-md font-semibold">
                  {isResearch ? t('research.report.title') : t('agents.outcome.title')}
                </h2>
                {outcome.blocker && outcome.blocker !== task.error && (
                  <p className="text-danger mt-1 text-sm" lang="en">
                    {t('agents.outcome.blocker', { reason: outcome.blocker })}
                  </p>
                )}
                {!isResearch && (
                  <div className="mt-3">
                    <p className="text-fg-muted text-xs font-medium">{t('agents.outcome.facts')}</p>
                    <ul className="mt-1 space-y-1 text-sm" data-testid="outcome-facts">
                      {outcome.filesChanged.length === 0 &&
                        outcome.commands.length === 0 &&
                        outcome.commits.length === 0 && (
                          <li className="text-fg-muted">{t('agents.outcome.nothing')}</li>
                        )}
                      {outcome.filesChanged.map((f, i) => (
                        <li key={`f${i}`} className="break-words">
                          {['created', 'modified', 'deleted'].includes(f.action)
                            ? t(`agents.outcome.fileActions.${f.action}` as MessageKey)
                            : f.action}
                          : <span className="font-mono text-xs">{f.path}</span>
                        </li>
                      ))}
                      {outcome.commands.map((c, i) => (
                        <li
                          key={`c${i}`}
                          className="flex flex-wrap items-center gap-x-2 break-words"
                        >
                          {c.exitCode === 0 ? (
                            <CheckCircle2 size={14} aria-hidden className="text-success" />
                          ) : (
                            <XCircle size={14} aria-hidden className="text-danger" />
                          )}
                          <span className="font-mono text-xs">{c.command}</span>
                          <span className="text-fg-muted text-xs">
                            —{' '}
                            {c.exitCode === 0
                              ? t('agents.outcome.exit0')
                              : c.exitCode === null
                                ? t('agents.outcome.exitNone')
                                : t('agents.outcome.exitN', { code: c.exitCode })}
                          </span>
                        </li>
                      ))}
                      {outcome.commits.map((c, i) => (
                        <li key={`g${i}`}>
                          {t('agents.outcome.commit', {
                            hash: c.hash.slice(0, 10),
                            branch: c.branch,
                          })}
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
                {outcome.agentSummary && (
                  <div className="mt-3">
                    <p className="text-fg-muted mb-1 text-xs">
                      {isResearch
                        ? t('agents.outcome.researchSummary')
                        : t('agents.outcome.summary')}
                    </p>
                    {isResearch && report && research ? (
                      <ReportText
                        body={report.body}
                        entries={report.entries}
                        sources={research.sources}
                      />
                    ) : (
                      <p
                        className="text-fg text-sm whitespace-pre-wrap"
                        data-testid="agent-summary"
                      >
                        {isResearch && report ? report.body : outcome.agentSummary}
                      </p>
                    )}
                  </div>
                )}
              </Card>
            )}

            {isResearch && !research && researchFailed && (
              <Notice tone="warning" data-testid="research-not-loaded">
                {t('research.notLoaded')}
              </Notice>
            )}
            {isResearch && research && (
              <ResearchPanel state={research} steps={steps} entries={report?.entries ?? []} />
            )}

            <VerificationReport items={verification} />

            {task.plan.length > 0 && (
              <Card data-testid="task-plan" aria-labelledby="plan-title">
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <h2 id="plan-title" className="text-fg text-md font-semibold">
                    {t('agents.plan.title')}
                  </h2>
                  {!planUntracked && (
                    <span className="text-fg-muted text-xs tabular-nums">
                      {t('agents.plan.counts', { done: planDone, total: task.plan.length })}
                    </span>
                  )}
                </div>
                <p className="text-fg-muted mt-0.5 text-xs">{t('agents.plan.hint')}</p>
                {planUntracked && (
                  <p className="text-fg-muted mt-0.5 text-xs" data-testid="plan-untracked">
                    {t('agents.plan.untrackedHint')}
                  </p>
                )}
                <ol className="mt-2 space-y-1.5">
                  {task.plan.map((p, i) => (
                    <li key={i} className="flex items-start gap-2 text-sm" data-status={p.status}>
                      <span className="text-fg-subtle w-5 shrink-0 text-right tabular-nums">
                        {i + 1}.
                      </span>
                      <span
                        className={
                          p.status === 'done' || p.status === 'skipped' || p.status === 'untracked'
                            ? 'text-fg-muted min-w-0 flex-1 break-words'
                            : p.status === 'active'
                              ? 'text-fg min-w-0 flex-1 font-medium break-words'
                              : 'text-fg min-w-0 flex-1 break-words'
                        }
                      >
                        {p.title}
                      </span>
                      <Badge
                        tone={
                          p.status === 'done'
                            ? 'success'
                            : p.status === 'active'
                              ? 'info'
                              : 'neutral'
                        }
                      >
                        {t(`agents.plan.status.${p.status}` as MessageKey)}
                      </Badge>
                    </li>
                  ))}
                </ol>
              </Card>
            )}

            <Timeline steps={steps} approvals={approvals} />
          </div>

          <aside className="min-w-0 space-y-6">
            <Card aria-labelledby="facts-title">
              <h2 id="facts-title" className="sr-only">
                {t('agents.view.profile')}
              </h2>
              <dl className="divide-line divide-y text-sm">
                <div className="flex justify-between gap-3 py-1.5">
                  <dt className="text-fg-muted">{t('agents.view.profile')}</dt>
                  <dd className="text-fg text-right">{task.profile}</dd>
                </div>
                <div className="flex justify-between gap-3 py-1.5">
                  <dt className="text-fg-muted">{t('agents.view.model')}</dt>
                  <dd
                    className="text-fg min-w-0 text-right font-mono text-xs break-all"
                    data-testid="task-model"
                  >
                    {task.model ?? t('agents.view.modelNone')}
                  </dd>
                </div>
                <div className="flex justify-between gap-3 py-1.5">
                  <dt className="text-fg-muted">{t('agents.view.workspace')}</dt>
                  <dd className="text-fg min-w-0 text-right break-words">
                    {workspace
                      ? `${workspace.name}${workspace.readOnly ? ` (${t('agents.view.workspaceReadOnly')})` : ''}`
                      : t('agents.view.workspaceNone')}
                  </dd>
                </div>
                <div className="flex justify-between gap-3 py-1.5">
                  <dt className="text-fg-muted">{t('agents.view.memory')}</dt>
                  <dd className="text-fg text-right">
                    {task.temporary ? t('agents.view.memoryOff') : t('agents.view.memoryOn')}
                  </dd>
                </div>
                {task.conversationId && !task.temporary && (
                  <div className="flex justify-between gap-3 py-1.5">
                    <dt className="text-fg-muted">{t('agents.view.conversation')}</dt>
                    <dd>
                      <Link
                        href={`/c/${task.conversationId}`}
                        className="text-accent-fg hover:underline"
                      >
                        {t('agents.view.openConversation')}
                      </Link>
                    </dd>
                  </div>
                )}
                <div className="flex justify-between gap-3 py-1.5">
                  <dt className="text-fg-muted">{t('agents.view.started')}</dt>
                  <dd className="text-fg text-right tabular-nums">
                    {fmt.date(task.startedAt ?? task.createdAt, 'datetime')}
                  </dd>
                </div>
                {task.finishedAt && (
                  <div className="flex justify-between gap-3 py-1.5">
                    <dt className="text-fg-muted">{t('agents.view.finished')}</dt>
                    <dd className="text-fg text-right tabular-nums">
                      {fmt.date(task.finishedAt, 'datetime')}
                    </dd>
                  </div>
                )}
              </dl>
            </Card>

            <Card data-testid="task-inference" aria-labelledby="inference-title">
              <h2 id="inference-title" className="text-fg text-md font-semibold">
                {t('agents.inference.title')}
              </h2>
              <ul className="mt-2 space-y-2 text-sm">
                <li className="text-fg-muted text-xs">
                  {where === 'local'
                    ? t('agents.inference.localHint')
                    : where === 'hosted'
                      ? t('agents.inference.hostedHint')
                      : where === 'unknown'
                        ? t('agents.inference.unknownHint')
                        : t('agents.view.modelNone')}
                </li>
                <li>
                  {task.allowCloud
                    ? t('agents.inference.hostedAllowed')
                    : t('agents.inference.hostedNotAllowed')}
                </li>
                <li>
                  {task.options?.internet
                    ? t('agents.inference.internetOn')
                    : t('agents.inference.internetOff')}
                </li>
                {localOnly && (
                  <li className="text-fg-muted text-xs">{t('agents.inference.offline')}</li>
                )}
              </ul>
            </Card>

            <Card data-testid="task-usage" aria-labelledby="usage-title">
              <h2 id="usage-title" className="text-fg text-md font-semibold">
                {t('agents.usage.title')}
              </h2>
              <p className="text-fg-muted mt-0.5 text-xs">{t('agents.usage.hint')}</p>
              <dl className="divide-line mt-2 divide-y">
                <Meter
                  label={t('agents.usage.modelCalls')}
                  used={fmt.number(task.usage.modelCalls)}
                  max={fmt.number(task.budget.maxModelCalls)}
                />
                <Meter
                  label={t('agents.usage.toolCalls')}
                  used={fmt.number(task.usage.toolCalls)}
                  max={fmt.number(task.budget.maxToolCalls)}
                />
                <Meter
                  label={t('agents.usage.rounds')}
                  used={fmt.number(task.usage.iterations)}
                  max={fmt.number(task.budget.maxIterations)}
                />
                <Meter
                  label={t('agents.usage.time')}
                  used={fmt.duration(task.usage.activeMs)}
                  max={fmt.duration(task.budget.maxDurationMs)}
                />
              </dl>
              {(task.usage.deniedToolCalls > 0 || task.usage.invalidToolCalls > 0) && (
                <p className="text-fg-muted mt-2 text-xs">
                  {task.usage.deniedToolCalls > 0
                    ? t('agents.usage.refused', { count: task.usage.deniedToolCalls })
                    : ''}
                  {task.usage.deniedToolCalls > 0 && task.usage.invalidToolCalls > 0 ? ' · ' : ''}
                  {task.usage.invalidToolCalls > 0
                    ? t('agents.usage.malformed', { count: task.usage.invalidToolCalls })
                    : ''}
                </p>
              )}
            </Card>

            {grants.length > 0 && (
              <Card data-testid="task-grants" aria-labelledby="grants-title">
                <h2 id="grants-title" className="text-fg text-md font-semibold">
                  {t('permissions.grants.title')}
                </h2>
                <p className="text-fg-muted mt-0.5 text-xs">{t('permissions.grants.hint')}</p>
                <ul className="divide-line mt-2 divide-y">
                  {grants.map((g) => (
                    <li key={g.id} className="flex items-center justify-between gap-2 py-2 text-sm">
                      <span className="min-w-0">
                        <span className="font-mono text-xs">{g.toolId}</span>
                        {g.command
                          ? ` — ${t('permissions.grants.program', { command: g.command })}`
                          : ''}
                        <span className="text-fg-muted block text-xs">
                          {g.scope === 'task'
                            ? t('permissions.grants.scopeTask')
                            : t('permissions.grants.scopeWorkspace')}{' '}
                          · {t(`permissions.category.${g.category}` as MessageKey)}
                        </span>
                      </span>
                      <Button
                        size="sm"
                        onClick={() => void revoke(g.id)}
                        data-testid="grant-revoke"
                      >
                        {t('permissions.grants.revoke')}
                      </Button>
                    </li>
                  ))}
                </ul>
              </Card>
            )}

            {answered.length > 0 && (
              <Card data-testid="approval-history" aria-labelledby="history-title">
                <h2 id="history-title" className="text-fg text-md font-semibold">
                  {t('permissions.history.title')}
                </h2>
                <ul className="divide-line mt-2 divide-y">
                  {answered.map((a) => (
                    <li key={a.id} className="py-2 text-sm" data-status={a.status}>
                      <div className="flex flex-wrap items-center gap-1.5">
                        <Badge
                          tone={
                            a.status === 'denied'
                              ? 'danger'
                              : a.status === 'expired'
                                ? 'neutral'
                                : 'success'
                          }
                          icon={
                            a.status === 'denied' ? (
                              <XCircle size={12} aria-hidden />
                            ) : a.status === 'expired' ? (
                              <Ban size={12} aria-hidden />
                            ) : (
                              <CheckCircle2 size={12} aria-hidden />
                            )
                          }
                        >
                          {t(`permissions.history.status.${a.status}` as MessageKey)}
                          {a.scope && a.status !== 'denied' && a.status !== 'expired'
                            ? ` · ${t(`permissions.history.scope.${a.scope}` as MessageKey)}`
                            : ''}
                        </Badge>
                        <span className="font-mono text-xs">{a.toolId}</span>
                      </div>
                      <p className="text-fg mt-1 text-xs break-words" lang="en">
                        {a.preview.action}: <span className="font-mono">{a.preview.resource}</span>
                      </p>
                      {a.argsHash && (
                        <p className="text-fg-subtle mt-0.5 font-mono text-2xs">
                          {t('permissions.history.hash', { hash: shortHash(a.argsHash) })}
                        </p>
                      )}
                    </li>
                  ))}
                </ul>
              </Card>
            )}
          </aside>
        </div>

        <ConfirmDialog
          open={confirm === 'delete'}
          onOpenChange={(open) => !open && setConfirm(undefined)}
          title={t('agents.actions.deleteTitle')}
          description={t('agents.actions.deleteBody')}
          confirmLabel={t('agents.actions.delete')}
          variant="danger"
          busy={busy}
          onConfirm={() => void remove()}
        />
        <ConfirmDialog
          open={confirm === 'cancel'}
          onOpenChange={(open) => !open && setConfirm(undefined)}
          title={t('agents.actions.cancelTitle')}
          description={t('agents.actions.cancelBody')}
          confirmLabel={t('agents.actions.cancelConfirm')}
          variant="danger"
          busy={busy}
          onConfirm={() => void act('cancel')}
        />
      </div>
    </Page>
  );
}
