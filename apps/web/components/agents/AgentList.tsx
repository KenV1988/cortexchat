'use client';

import { Bot, ChevronRight, FolderCog, Hand, Play } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { api } from '../../lib/client/api';
import {
  ACTIVE_STATES,
  type ProfileRow,
  type TaskRow,
  type WorkspaceRow,
} from '../../lib/client/agentTypes';
import { useI18n } from '../../lib/i18n/client';
import {
  Badge,
  Button,
  Card,
  Checkbox,
  EmptyState,
  ErrorNotice,
  Field,
  Notice,
  Page,
  PageHeader,
  Section,
  Segmented,
  Select,
  Skeleton,
  Textarea,
} from '../ui';
import { FINISHED_STATES, STATE_TONE } from './agentView';
import { EnvironmentStatus, type SystemStatus } from './EnvironmentStatus';
import { KindBadge, TaskStateBadge } from './status';

type Filter = 'all' | 'active' | 'attention' | 'finished';

/** Text colour of a task state. Kept for callers that colour a label; the badge carries an icon and text as well. */
export function stateTone(state: TaskRow['state']): string {
  const tone = STATE_TONE[state];
  return tone === 'success'
    ? 'text-success'
    : tone === 'danger'
      ? 'text-danger'
      : tone === 'warning'
        ? 'text-warning'
        : tone === 'info'
          ? 'text-info'
          : 'text-fg-muted';
}

type ListedTask = TaskRow & { options?: { internet?: boolean } };

function matches(task: ListedTask, filter: Filter): boolean {
  if (filter === 'all') return true;
  if (filter === 'finished') return FINISHED_STATES.includes(task.state);
  if (filter === 'attention')
    return (
      task.state === 'WAITING_FOR_PERMISSION' ||
      task.state === 'INTERRUPTED' ||
      task.state === 'PAUSED' ||
      (task.pendingApprovals ?? 0) > 0
    );
  return ACTIVE_STATES.includes(task.state);
}

/** All agent and research tasks, the environment they run in, and the form that starts an agent task. */
export function AgentList() {
  const { t, fmt, lang } = useI18n();
  const router = useRouter();
  const [tasks, setTasks] = useState<ListedTask[] | undefined>();
  const [loadError, setLoadError] = useState<unknown>();
  const [recovery, setRecovery] = useState<
    { interrupted: string[]; unknownCalls: number } | undefined
  >();
  const [profiles, setProfiles] = useState<ProfileRow[]>([]);
  const [workspaces, setWorkspaces] = useState<WorkspaceRow[]>([]);
  const [system, setSystem] = useState<SystemStatus | undefined>();
  const [objective, setObjective] = useState('');
  const [profile, setProfile] = useState('auto');
  const [workspaceId, setWorkspaceId] = useState('');
  const [temporary, setTemporary] = useState(false);
  const [allowCloud, setAllowCloud] = useState(false);
  const [createError, setCreateError] = useState<unknown>();
  const [busy, setBusy] = useState(false);
  const [filter, setFilter] = useState<Filter>('all');

  const load = useCallback(async () => {
    try {
      const data = await api<{
        tasks: ListedTask[];
        recovery: { interrupted: string[]; unknownCalls: number };
      }>('/api/agent/tasks');
      setTasks(data.tasks);
      setRecovery(data.recovery);
      setLoadError(undefined);
    } catch (e) {
      setLoadError(e);
    }
  }, []);

  useEffect(() => {
    void load();
    void api<{ profiles: ProfileRow[] }>('/api/agent/tools')
      .then((d) => setProfiles(d.profiles))
      .catch(() => undefined);
    void api<{ workspaces: WorkspaceRow[] }>('/api/workspaces')
      .then((d) => setWorkspaces(d.workspaces))
      .catch(() => undefined);
    void api<SystemStatus>('/api/system')
      .then(setSystem)
      .catch(() => undefined);
  }, [load]);

  // The list is refreshed while something is in progress; nothing is polled when every task is at rest.
  const anyActive = (tasks ?? []).some((task) => ACTIVE_STATES.includes(task.state));
  useEffect(() => {
    if (!anyActive) return;
    const timer = setInterval(() => void load(), 2500);
    return () => clearInterval(timer);
  }, [anyActive, load]);

  // Until the server has answered, assume local-only: the hosted option is never offered on a guess.
  const localOnly = system?.privacy?.localOnly ?? true;

  async function create() {
    setCreateError(undefined);
    setBusy(true);
    try {
      const { task } = await api<{ task: TaskRow }>('/api/agent/tasks', {
        method: 'POST',
        body: {
          objective: objective.trim(),
          profile,
          ...(workspaceId ? { workspaceId } : {}),
          ...(temporary ? { temporary: true } : {}),
          ...(allowCloud && !localOnly ? { allowCloud: true } : {}),
        },
      });
      router.push(`/agents/${task.id}`);
    } catch (e) {
      setCreateError(e);
      setBusy(false);
    }
  }

  const chosen = profiles.find((p) => p.id === profile);
  const counts = useMemo(() => {
    const list = tasks ?? [];
    return {
      all: list.length,
      active: list.filter((x) => matches(x, 'active')).length,
      attention: list.filter((x) => matches(x, 'attention')).length,
      finished: list.filter((x) => matches(x, 'finished')).length,
    };
  }, [tasks]);
  const shown = (tasks ?? []).filter((task) => matches(task, filter));
  const canStart = objective.trim().length >= 3 && !busy;

  return (
    <Page width="wide">
      <div data-testid="agent-list">
        <PageHeader
          title={t('agents.title')}
          description={t('agents.intro')}
          actions={
            <Link
              href="/agents/setup"
              className="border-line-strong bg-surface text-fg hover:bg-surface-2 inline-flex h-control items-center gap-2 rounded-md border px-3.5 text-base font-medium"
            >
              <FolderCog size={16} aria-hidden />
              {t('agents.setupLink')}
            </Link>
          }
        />

        <EnvironmentStatus system={system} className="mb-6" />

        {recovery && recovery.interrupted.length > 0 && (
          <Notice
            tone="warning"
            title={t('agents.recovery.title')}
            className="mb-6"
            data-testid="recovery-notice"
          >
            {t('agents.recovery.body', { count: recovery.interrupted.length })}{' '}
            {recovery.unknownCalls > 0
              ? t('agents.recovery.unknown', { count: recovery.unknownCalls })
              : ''}
          </Notice>
        )}

        <div className="grid gap-x-8 lg:grid-cols-[minmax(0,1fr)_24rem]">
          <div className="min-w-0">
            <Section
              title={t('agents.list.heading')}
              actions={
                tasks && tasks.length > 0 ? (
                  <Segmented
                    size="sm"
                    label={t('agents.list.filter')}
                    value={filter}
                    onChange={setFilter}
                    options={(['all', 'active', 'attention', 'finished'] as const).map((value) => ({
                      value,
                      label: `${t(`agents.list.${value}`)} ${fmt.number(counts[value])}`,
                    }))}
                  />
                ) : undefined
              }
            >
              {loadError !== undefined && (
                <ErrorNotice error={loadError} onRetry={() => void load()} className="mb-3" />
              )}
              <ul className="space-y-2" data-testid="agent-tasks">
                {tasks === undefined && loadError === undefined && (
                  <li>
                    <Skeleton className="h-16 w-full" />
                  </li>
                )}
                {tasks?.length === 0 && (
                  <li>
                    <EmptyState
                      icon={<Bot size={28} aria-hidden />}
                      title={t('agents.list.empty')}
                    />
                  </li>
                )}
                {tasks && tasks.length > 0 && shown.length === 0 && (
                  <li className="text-fg-muted py-6 text-center text-sm">
                    {t('agents.list.emptyFilter')}
                  </li>
                )}
                {shown.map((task) => (
                  <li key={task.id}>
                    <Link
                      href={`/agents/${task.id}`}
                      className="border-line bg-surface hover:bg-surface-2 group flex items-start gap-3 rounded-lg border px-4 py-3"
                      data-testid="agent-task-row"
                      data-state={task.state}
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <TaskStateBadge state={task.state} />
                          <KindBadge kind={task.kind} />
                          {(task.pendingApprovals ?? 0) > 0 && (
                            <Badge tone="warning" icon={<Hand size={12} aria-hidden />}>
                              {t('agents.list.waiting', { count: task.pendingApprovals ?? 0 })}
                            </Badge>
                          )}
                        </div>
                        <p className="text-fg mt-1.5 line-clamp-2 text-sm font-medium break-words">
                          {task.objective}
                        </p>
                        <p className="text-fg-muted mt-1 flex flex-wrap gap-x-3 gap-y-0.5 text-xs">
                          <span>{task.profile}</span>
                          {task.model && <span className="font-mono">{task.model}</span>}
                          {task.options?.internet && <span>{t('agents.list.internet')}</span>}
                          {task.allowCloud && <span>{t('agents.list.hosted')}</span>}
                          {task.temporary && <span>{t('agents.list.noMemory')}</span>}
                          <time
                            dateTime={new Date(task.createdAt).toISOString()}
                            title={fmt.date(task.createdAt, 'datetime')}
                          >
                            {fmt.relative(task.createdAt)}
                          </time>
                        </p>
                      </div>
                      <ChevronRight
                        size={16}
                        aria-hidden
                        className="text-fg-subtle group-hover:text-fg mt-1 shrink-0"
                      />
                    </Link>
                  </li>
                ))}
              </ul>
            </Section>
          </div>
          <div className="min-w-0">
            <Section title={t('agents.create.title')} id="new-task" className="lg:sticky lg:top-0">
              <Card>
                <form
                  className="space-y-4"
                  data-testid="agent-create"
                  onSubmit={(e) => {
                    e.preventDefault();
                    if (canStart) void create();
                  }}
                >
                  <Field label={t('agents.create.objective')}>
                    {(ids) => (
                      <Textarea
                        {...ids}
                        value={objective}
                        onChange={(e) => setObjective(e.target.value)}
                        rows={3}
                        maxLength={8000}
                        placeholder={t('agents.create.objectivePlaceholder')}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && canStart) {
                            e.preventDefault();
                            void create();
                          }
                        }}
                      />
                    )}
                  </Field>
                  <div className="grid gap-4">
                    <Field
                      label={t('agents.create.profile')}
                      hint={
                        chosen
                          ? `${chosen.description[lang] ?? chosen.description.en} ${t('agents.create.limits', { modelCalls: chosen.budget.maxModelCalls, toolCalls: chosen.budget.maxToolCalls, minutes: Math.round(chosen.budget.maxDurationMs / 60000) })}`
                          : undefined
                      }
                    >
                      {(ids) => (
                        <Select
                          {...ids}
                          value={profile}
                          onChange={(e) => setProfile(e.target.value)}
                          data-testid="agent-profile"
                        >
                          {profiles.map((p) => (
                            <option key={p.id} value={p.id}>
                              {p.name[lang] ?? p.name.en}
                            </option>
                          ))}
                          {profiles.length === 0 && (
                            <option value="auto">{t('agents.create.profileAuto')}</option>
                          )}
                        </Select>
                      )}
                    </Field>
                    <Field
                      label={t('agents.create.workspace')}
                      hint={
                        workspaces.length === 0 ? (
                          <>
                            {t('agents.create.noWorkspace')}{' '}
                            <Link
                              href="/agents/setup"
                              className="text-accent-fg underline underline-offset-2"
                            >
                              {t('agents.create.approveFolder')}
                            </Link>
                          </>
                        ) : undefined
                      }
                    >
                      {(ids) => (
                        <Select
                          {...ids}
                          value={workspaceId}
                          onChange={(e) => setWorkspaceId(e.target.value)}
                          data-testid="agent-workspace"
                        >
                          <option value="">{t('agents.create.workspaceNone')}</option>
                          {workspaces.map((w) => (
                            <option key={w.id} value={w.id}>
                              {w.readOnly ? t('agents.create.readOnly', { name: w.name }) : w.name}
                            </option>
                          ))}
                        </Select>
                      )}
                    </Field>
                  </div>
                  <div className="space-y-2">
                    <label className="flex items-start gap-2 text-sm">
                      <Checkbox
                        checked={temporary}
                        onChange={(e) => setTemporary(e.target.checked)}
                        className="mt-0.5"
                        data-testid="agent-temporary"
                      />
                      <span>
                        <span className="text-fg font-medium">{t('agents.create.noMemory')}</span>
                        <span className="text-fg-muted block text-xs">
                          {t('agents.create.noMemoryHint')}
                        </span>
                      </span>
                    </label>
                    {localOnly ? (
                      <p className="text-fg-muted text-xs" data-testid="agent-hosted-off">
                        {t('agents.create.hostedOff')}
                      </p>
                    ) : (
                      <label className="flex items-start gap-2 text-sm">
                        <Checkbox
                          checked={allowCloud}
                          onChange={(e) => setAllowCloud(e.target.checked)}
                          className="mt-0.5"
                          data-testid="agent-allow-cloud"
                        />
                        <span>
                          <span className="text-fg font-medium">
                            {t('agents.create.allowHosted')}
                          </span>
                          <span className="text-fg-muted block text-xs">
                            {t('agents.create.allowHostedHint')}
                          </span>
                        </span>
                      </label>
                    )}
                  </div>
                  <div className="border-line flex flex-col items-stretch gap-3 border-t pt-4">
                    <p className="text-fg-muted text-xs">{t('agents.create.researchNote')}</p>
                    <Button
                      type="submit"
                      variant="primary"
                      disabled={!canStart}
                      busy={busy}
                      icon={<Play size={16} aria-hidden />}
                      data-testid="agent-start"
                    >
                      {t('agents.create.start')}
                    </Button>
                  </div>
                  {createError !== undefined && <ErrorNotice error={createError} />}
                </form>
              </Card>
            </Section>
          </div>
        </div>
      </div>
    </Page>
  );
}
