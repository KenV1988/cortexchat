'use client';

import {
  ArrowLeft,
  Brain,
  ExternalLink,
  FileText,
  FolderKanban,
  GitBranch,
  Library,
  ListTodo,
  Lock,
  MessageSquare,
  MessageSquarePlus,
  Pencil,
  Play,
  Sparkles,
  Bot,
} from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useState, type ReactNode } from 'react';
import type { TaskRow, WorkspaceRow } from '../../lib/client/agentTypes';
import { api } from '../../lib/client/api';
import type { ArtifactRow, CollectionRow } from '../../lib/client/knowledgeTypes';
import type { ProjectDetail } from '../../lib/client/memoryTypes';
import { useI18n } from '../../lib/i18n/client';
import type { MessageKey } from '../../lib/i18n';
import {
  Button,
  Card,
  cn,
  ErrorNotice,
  Notice,
  Page,
  Skeleton,
  TabPanel,
  Tabs,
  useToast,
} from '../ui';
import { ProjectStatusBadge } from './ProjectStatusBadge';
import {
  ProjectFiles,
  ProjectKnowledge,
  ProjectMemory,
  ProjectTasks,
  RecentConversations,
  MemoryLines,
  type Loaded,
} from './ProjectSections';
import { ProjectSettings } from './ProjectSettings';

type Tab = 'overview' | 'conversations' | 'memory' | 'knowledge' | 'tasks' | 'files' | 'settings';

/** Loads one related list for this project; each part fails on its own without hiding the rest. */
function useProjectList<T>(url: string, pick: (body: unknown) => T[]): Loaded<T> {
  const [state, setState] = useState<Loaded<T>>({ items: undefined, error: undefined });
  useEffect(() => {
    let cancelled = false;
    api<unknown>(url)
      .then((body) => !cancelled && setState({ items: pick(body), error: undefined }))
      .catch((error: unknown) => !cancelled && setState({ items: undefined, error }));
    return () => {
      cancelled = true;
    };
    // `pick` only reads the body; the address decides what is loaded.
  }, [url]);
  return state;
}

/**
 * One project: what it holds (conversations, instructions, memory,
 * collections, tasks, approved folders, files) and ways to continue. Every
 * number is a count the server returned; nothing is estimated.
 */
export function ProjectWorkspace({ id }: { id: string }) {
  const { t, fmt } = useI18n();
  const toast = useToast();
  const router = useRouter();
  const [data, setData] = useState<ProjectDetail | undefined>();
  const [error, setError] = useState<unknown>();
  const [tab, setTab] = useState<Tab>('overview');
  const [starting, setStarting] = useState<'chat' | 'isolated' | undefined>();
  const q = encodeURIComponent(id);

  const collections = useProjectList<CollectionRow>(
    `/api/collections?projectId=${q}`,
    (b) => (b as { collections: CollectionRow[] }).collections,
  );
  const tasks = useProjectList<TaskRow>(
    `/api/agent/tasks?projectId=${q}`,
    (b) => (b as { tasks: TaskRow[] }).tasks,
  );
  const workspaces = useProjectList<WorkspaceRow>(
    `/api/workspaces?projectId=${q}`,
    (b) => (b as { workspaces: WorkspaceRow[] }).workspaces,
  );
  const files = useProjectList<ArtifactRow>(
    `/api/artifacts?projectId=${q}`,
    (b) => (b as { artifacts: ArtifactRow[] }).artifacts,
  );

  const load = useCallback(async () => {
    try {
      setData(await api<ProjectDetail>(`/api/projects/${encodeURIComponent(id)}`));
      setError(undefined);
    } catch (e) {
      setError(e);
    }
  }, [id]);

  useEffect(() => {
    void load();
  }, [load]);

  async function startChat(isolated: boolean) {
    setStarting(isolated ? 'isolated' : 'chat');
    try {
      const { id: conversationId } = await api<{ id: string }>('/api/conversations', {
        method: 'POST',
        body: { projectId: id, ...(isolated ? { isolated: true } : {}) },
      });
      router.push(`/c/${conversationId}`);
    } catch (e) {
      setError(e);
      setStarting(undefined);
    }
  }

  async function accept() {
    try {
      await api(`/api/projects/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        body: { confirmed: true },
      });
      toast({ tone: 'success', message: t('projects.workspace.accepted') });
      await load();
    } catch (e) {
      setError(e);
    }
  }

  if (!data) {
    return (
      <Page width="wide">
        <Link
          href="/projects"
          className="text-fg-muted hover:text-fg mb-4 inline-flex items-center gap-1 text-sm"
        >
          <ArrowLeft size={14} aria-hidden />
          {t('projects.workspace.back')}
        </Link>
        {error !== undefined ? (
          <ErrorNotice error={error} onRetry={() => void load()} />
        ) : (
          <div
            className="flex flex-col gap-3"
            aria-busy="true"
            aria-label={t('projects.workspace.loading')}
          >
            <Skeleton className="h-8 w-64" />
            <Skeleton className="h-5 w-96 max-w-full" />
            <Skeleton className="h-40 w-full" />
          </div>
        )}
      </Page>
    );
  }

  const p = data.project;
  const latest = data.conversations[0];
  const openTasks = data.tasks.filter((m) => m.taskState !== 'done');

  const counts: Record<Exclude<Tab, 'overview' | 'settings'>, number | undefined> = {
    conversations: data.stats.conversations,
    memory: data.stats.memories,
    knowledge: collections.items?.length,
    tasks: tasks.items?.length,
    files: files.items?.length,
  };
  const stat = (target: keyof typeof counts, icon: ReactNode, label: string) => (
    <li>
      <button
        type="button"
        onClick={() => setTab(target)}
        className="border-line bg-surface hover:bg-surface-2 flex h-full w-full items-center gap-2.5 rounded-lg border px-3 py-2 text-left"
      >
        <span className="text-fg-muted shrink-0">{icon}</span>
        <span className="min-w-0">
          <span className="text-fg block text-md font-semibold tabular-nums">
            {counts[target] === undefined ? '–' : fmt.number(counts[target]!)}
          </span>
          <span className="text-fg-muted block truncate text-xs">{label}</span>
        </span>
      </button>
    </li>
  );

  return (
    <Page width="wide">
      <div data-testid="project-workspace">
        <Link
          href="/projects"
          className="text-fg-muted hover:text-fg mb-3 inline-flex items-center gap-1 text-sm"
        >
          <ArrowLeft size={14} aria-hidden />
          {t('projects.workspace.back')}
        </Link>

        <header className="mb-5 flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <FolderKanban size={20} aria-hidden className="text-fg-muted shrink-0" />
              <h1 className="text-fg min-w-0 text-xl font-semibold break-words">{p.name}</h1>
              <ProjectStatusBadge status={p.status} />
            </div>
            {p.description && (
              <p className="text-fg-muted mt-1 max-w-2xl text-base">{p.description}</p>
            )}
          </div>
          <div className="flex flex-wrap gap-2 lg:justify-end" data-testid="project-continue">
            {latest && (
              <Link
                href={`/c/${latest.id}`}
                className="bg-accent text-fg-on-accent hover:bg-accent-hover inline-flex h-control max-w-full items-center gap-2 rounded-md px-3.5 text-base font-medium"
                title={t('projects.workspace.continue', {
                  title: latest.title || t('projects.workspace.untitled'),
                })}
                data-testid="project-continue-latest"
              >
                <Play size={15} aria-hidden className="shrink-0" />
                <span className="truncate">{t('projects.workspace.continueShort')}</span>
              </Link>
            )}
            <Button
              variant={latest ? 'secondary' : 'primary'}
              icon={<MessageSquarePlus size={15} aria-hidden />}
              busy={starting === 'chat'}
              onClick={() => void startChat(false)}
              data-testid="project-new-chat"
            >
              {t('projects.workspace.newChat')}
            </Button>
            <Button
              icon={<Lock size={15} aria-hidden />}
              busy={starting === 'isolated'}
              onClick={() => void startChat(true)}
              title={t('projects.workspace.isolatedHint')}
              data-testid="project-new-isolated"
            >
              {t('projects.workspace.newIsolated')}
            </Button>
          </div>
        </header>

        <div aria-live="polite" className="mb-4 flex flex-col gap-2 empty:hidden">
          {!p.confirmed && (
            <Notice
              tone="info"
              actions={
                <Button
                  size="sm"
                  icon={<Sparkles size={14} aria-hidden />}
                  onClick={() => void accept()}
                >
                  {t('projects.workspace.accept')}
                </Button>
              }
            >
              {t('projects.workspace.suggestedNotice')}
            </Notice>
          )}
          {error !== undefined && <ErrorNotice error={error} />}
        </div>

        <ul
          className="mb-5 hidden gap-2 sm:grid sm:grid-cols-3 lg:grid-cols-5"
          aria-label={t('projects.workspace.sectionsLabel')}
        >
          {stat(
            'conversations',
            <MessageSquare size={18} aria-hidden />,
            t('projects.tabs.conversations'),
          )}
          {stat('memory', <Brain size={18} aria-hidden />, t('projects.tabs.memory'))}
          {stat('knowledge', <Library size={18} aria-hidden />, t('projects.tabs.knowledge'))}
          {stat('tasks', <Bot size={18} aria-hidden />, t('projects.tabs.tasks'))}
          {stat('files', <FileText size={18} aria-hidden />, t('projects.tabs.files'))}
        </ul>

        <Tabs
          value={tab}
          onChange={setTab}
          label={t('projects.workspace.sectionsLabel')}
          items={(
            [
              'overview',
              'conversations',
              'memory',
              'knowledge',
              'tasks',
              'files',
              'settings',
            ] as const
          ).map((value) => ({
            value,
            label: t(`projects.tabs.${value}`),
            ...(value !== 'overview' && value !== 'settings' ? { count: counts[value] } : {}),
          }))}
        >
          <TabPanel value="overview">
            <div className="grid gap-4 lg:grid-cols-2">
              <div className="flex min-w-0 flex-col gap-4">
                <Card as="section">
                  <h2 className="text-fg text-md mb-2 font-semibold">
                    {t('projects.overview.instructions')}
                  </h2>
                  {p.instructions ? (
                    <p className="text-fg text-sm break-words whitespace-pre-wrap">
                      {p.instructions}
                    </p>
                  ) : (
                    <p className="text-fg-muted text-sm">{t('projects.overview.noInstructions')}</p>
                  )}
                  <p className="text-fg-muted mt-2 text-xs">
                    {t('projects.overview.instructionsHint')}
                  </p>
                  <Button
                    size="sm"
                    className="mt-3"
                    icon={<Pencil size={14} aria-hidden />}
                    onClick={() => setTab('settings')}
                  >
                    {t('projects.overview.editInstructions')}
                  </Button>
                </Card>
                <Card as="section">
                  <h2 className="text-fg text-md mb-2 font-semibold">
                    {t('projects.overview.summary')}
                  </h2>
                  {p.summary ? (
                    <>
                      {p.summarySections?.length ? (
                        <div className="space-y-3" data-testid="project-summary">
                          {p.summarySections.map((sec) => (
                            <div key={sec.key}>
                              <h3 className="text-fg-muted text-xs font-semibold">
                                {t(`projects.overview.sections.${sec.key}` as MessageKey)}
                              </h3>
                              <ul className="text-fg mt-1 list-disc space-y-0.5 pl-5 text-sm break-words">
                                {sec.items.map((item, i) => (
                                  <li key={i}>{item}</li>
                                ))}
                              </ul>
                            </div>
                          ))}
                        </div>
                      ) : (
                        <p className="text-fg text-sm break-words whitespace-pre-wrap">{p.summary}</p>
                      )}
                      <p className="text-fg-muted mt-2 text-xs">
                        {t('projects.overview.summaryHint', {
                          date: p.summaryUpdatedAt
                            ? t('projects.overview.summaryDate', {
                                date: fmt.date(p.summaryUpdatedAt),
                              })
                            : '',
                        })}
                      </p>
                    </>
                  ) : (
                    <p className="text-fg-muted text-sm">{t('projects.overview.noSummary')}</p>
                  )}
                </Card>
                <OverviewList
                  title={t('projects.overview.recent')}
                  onAll={data.conversations.length > 5 ? () => setTab('conversations') : undefined}
                >
                  <RecentConversations items={data.conversations.slice(0, 5)} />
                </OverviewList>
              </div>
              <div className="flex min-w-0 flex-col gap-4">
                <OverviewList
                  title={`${t('projects.overview.openTasks')} (${fmt.number(openTasks.length)})`}
                  icon={<ListTodo size={16} aria-hidden />}
                  onAll={openTasks.length > 5 ? () => setTab('memory') : undefined}
                >
                  <MemoryLines
                    items={openTasks.slice(0, 5)}
                    empty={t('projects.memory.noOpenTasks')}
                  />
                </OverviewList>
                <OverviewList
                  title={`${t('projects.overview.decisions')} (${fmt.number(data.decisions.length)})`}
                  onAll={data.decisions.length > 5 ? () => setTab('memory') : undefined}
                >
                  <MemoryLines
                    items={data.decisions.slice(0, 5)}
                    empty={t('projects.memory.noDecisions')}
                  />
                </OverviewList>
                <Card as="section">
                  <h2 className="text-fg text-md mb-2 font-semibold">
                    {t('projects.overview.links')}
                  </h2>
                  {p.urls.length === 0 && !p.repository ? (
                    <p className="text-fg-muted text-sm">{t('projects.overview.noLinks')}</p>
                  ) : (
                    <ul className="flex flex-col gap-1.5 text-sm">
                      {p.repository && (
                        <li className="flex min-w-0 items-center gap-2">
                          <GitBranch size={14} aria-hidden className="text-fg-muted shrink-0" />
                          <span className="text-fg-muted shrink-0">
                            {t('projects.overview.repository')}:
                          </span>
                          <span className="text-fg min-w-0 truncate font-mono text-xs">
                            {p.repository}
                          </span>
                        </li>
                      )}
                      {p.urls.map((u) => (
                        <li key={u} className="flex min-w-0 items-center gap-2">
                          <ExternalLink size={14} aria-hidden className="text-fg-muted shrink-0" />
                          <span className="text-fg min-w-0 truncate font-mono text-xs">{u}</span>
                        </li>
                      ))}
                    </ul>
                  )}
                </Card>
              </div>
            </div>
          </TabPanel>

          <TabPanel value="conversations">
            <p className="text-fg-muted mb-3 text-sm">{t('projects.conversations.hint')}</p>
            <Card padded={false} className="px-4 py-2">
              <RecentConversations items={data.conversations} />
            </Card>
          </TabPanel>

          <TabPanel value="memory">
            <ProjectMemory data={data} />
          </TabPanel>

          <TabPanel value="knowledge">
            <ProjectKnowledge collections={collections} />
          </TabPanel>

          <TabPanel value="tasks">
            <ProjectTasks tasks={tasks} workspaces={workspaces} />
          </TabPanel>

          <TabPanel value="files">
            <ProjectFiles files={files} />
          </TabPanel>

          <TabPanel value="settings">
            <ProjectSettings project={p} onSaved={() => void load()} />
          </TabPanel>
        </Tabs>
      </div>
    </Page>
  );
}

function OverviewList({
  title,
  icon,
  onAll,
  children,
}: {
  title: string;
  icon?: ReactNode;
  onAll?: (() => void) | undefined;
  children: ReactNode;
}) {
  const { t } = useI18n();
  return (
    <Card as="section">
      <div className="mb-2 flex items-center justify-between gap-2">
        <h2 className={cn('text-fg text-md flex items-center gap-2 font-semibold')}>
          {icon && <span className="text-fg-muted">{icon}</span>}
          {title}
        </h2>
        {onAll && (
          <Button size="sm" variant="ghost" onClick={onAll}>
            {t('projects.overview.seeAll')}
          </Button>
        )}
      </div>
      {children}
    </Card>
  );
}
