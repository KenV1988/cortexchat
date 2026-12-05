'use client';

import {
  AlertTriangle,
  Bot,
  Download,
  ExternalLink,
  FileText,
  Folder,
  FolderLock,
  Library,
  MessageSquare,
  ShieldCheck,
} from 'lucide-react';
import Link from 'next/link';
import type { ReactNode } from 'react';
import type { TaskRow, TaskState, WorkspaceRow } from '../../lib/client/agentTypes';
import type { ArtifactRow, CollectionRow } from '../../lib/client/knowledgeTypes';
import type { MemoryRow, ProjectDetail } from '../../lib/client/memoryTypes';
import type { MessageKey } from '../../lib/i18n';
import { useI18n } from '../../lib/i18n/client';
import { ProvenanceBadge } from '../memory/ProvenanceBadge';
import { provenanceOf } from '../memory/provenance';
import { Badge, Card, ErrorNotice, Skeleton, type Tone } from '../ui';

export interface Loaded<T> {
  items: T[] | undefined;
  error: unknown;
}

const linkClass =
  'border-line-strong bg-surface text-fg hover:bg-surface-2 inline-flex h-control-sm items-center gap-1.5 rounded-md border px-2.5 text-sm font-medium';

function SectionHead({
  title,
  intro,
  action,
}: {
  title?: string;
  intro?: string;
  action?: ReactNode;
}) {
  return (
    <div className="mb-3 flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
      <div className="min-w-0">
        {title && <h2 className="text-fg text-md font-semibold">{title}</h2>}
        {intro && <p className="text-fg-muted max-w-2xl text-sm">{intro}</p>}
      </div>
      {action && <div className="shrink-0">{action}</div>}
    </div>
  );
}

function Pending<T>({
  state,
  failed,
  empty,
  children,
}: {
  state: Loaded<T>;
  failed: string;
  empty: string;
  children: (items: T[]) => ReactNode;
}) {
  if (state.error !== undefined) {
    return (
      <div>
        <p className="text-fg-muted mb-2 text-sm">{failed}</p>
        <ErrorNotice error={state.error} />
      </div>
    );
  }
  if (!state.items) return <Skeleton className="h-24 w-full" />;
  if (state.items.length === 0)
    return (
      <p className="text-fg-muted border-line rounded-lg border border-dashed px-4 py-6 text-center text-sm">
        {empty}
      </p>
    );
  return <>{children(state.items)}</>;
}

export function RecentConversations({ items }: { items: ProjectDetail['conversations'] }) {
  const { t, fmt } = useI18n();
  if (items.length === 0)
    return <p className="text-fg-muted py-2 text-sm">{t('projects.conversations.empty')}</p>;
  return (
    <ul className="divide-line divide-y" data-testid="project-conversations">
      {items.map((c) => (
        <li key={c.id}>
          <Link
            href={`/c/${c.id}`}
            className="hover:bg-surface-2 -mx-2 flex items-center gap-2 rounded-md px-2 py-2"
          >
            <MessageSquare size={14} aria-hidden className="text-fg-muted shrink-0" />
            <span className="text-fg min-w-0 flex-1 truncate text-sm">
              {c.title || t('projects.workspace.untitled')}
            </span>
            <span className="text-fg-subtle shrink-0 text-xs">{fmt.relative(c.updatedAt)}</span>
          </Link>
        </li>
      ))}
    </ul>
  );
}

/** Memories with their provenance label; each opens in the Memory Center. */
export function MemoryLines({ items, empty }: { items: MemoryRow[]; empty: string }) {
  const { t, fmt } = useI18n();
  if (items.length === 0) return <p className="text-fg-muted text-sm">{empty}</p>;
  return (
    <ul className="flex flex-col gap-2">
      {items.map((m) => (
        <li key={m.id}>
          <Link
            href={`/memory#${encodeURIComponent(m.id)}`}
            className="hover:bg-surface-2 -mx-2 block rounded-md px-2 py-1.5"
          >
            <span className="text-fg block text-sm break-words">{m.content}</span>
            <span className="mt-1 flex flex-wrap items-center gap-1.5">
              <ProvenanceBadge id={provenanceOf(m)} />
              {m.kind === 'task' && (
                <Badge>
                  {t(`memory.detail.taskStates.${m.taskState ?? 'open'}` as MessageKey)}
                </Badge>
              )}
              {m.conflictWith && (
                <Badge tone="danger" icon={<AlertTriangle size={12} aria-hidden />}>
                  {t('memory.flags.contradiction')}
                </Badge>
              )}
              <span className="text-fg-subtle text-xs">{fmt.relative(m.updatedAt)}</span>
            </span>
          </Link>
        </li>
      ))}
    </ul>
  );
}

export function ProjectMemory({ data }: { data: ProjectDetail }) {
  const { t, fmt } = useI18n();
  const open = data.tasks.filter((m) => m.taskState !== 'done');
  const done = data.tasks.filter((m) => m.taskState === 'done');
  const block = (title: string, items: MemoryRow[], empty: string) => (
    <Card as="section">
      <h3 className="text-fg text-md mb-2 font-semibold">
        {title}{' '}
        <span className="text-fg-muted font-normal tabular-nums">({fmt.number(items.length)})</span>
      </h3>
      <MemoryLines items={items} empty={empty} />
    </Card>
  );
  return (
    <div data-testid="project-memory">
      <SectionHead
        intro={t('projects.memory.intro')}
        action={
          <Link
            href={`/memory?project=${encodeURIComponent(data.project.id)}`}
            className={linkClass}
          >
            <ExternalLink size={14} aria-hidden />
            {t('projects.memory.openCenter')}
          </Link>
        }
      />
      <div className="grid gap-4 lg:grid-cols-2">
        {block(t('projects.memory.openTasks'), open, t('projects.memory.noOpenTasks'))}
        {block(t('projects.memory.decisions'), data.decisions, t('projects.memory.noDecisions'))}
        <div className="lg:col-span-2">
          {block(t('projects.memory.facts'), data.facts, t('projects.memory.noFacts'))}
        </div>
        {done.length > 0 && (
          <div className="lg:col-span-2">{block(t('projects.memory.doneTasks'), done, '')}</div>
        )}
        {data.relations.length > 0 && (
          <Card as="section" className="lg:col-span-2">
            <h3 className="text-fg text-md mb-2 font-semibold">
              {t('projects.memory.connections')}
            </h3>
            <ul className="flex flex-col gap-0.5 text-sm">
              {data.relations.map((r) => (
                <li
                  key={r.id}
                  className={r.status === 'superseded' ? 'text-fg-muted line-through' : 'text-fg'}
                >
                  {r.subject.name} — {r.predicate.replace(/_/g, ' ')} → {r.object.name}
                </li>
              ))}
            </ul>
          </Card>
        )}
      </div>
    </div>
  );
}

export function ProjectKnowledge({ collections }: { collections: Loaded<CollectionRow> }) {
  const { t } = useI18n();
  return (
    <div data-testid="project-knowledge">
      <SectionHead
        intro={t('projects.knowledge.intro')}
        action={
          <Link href="/knowledge" className={linkClass}>
            <Library size={14} aria-hidden />
            {t('projects.knowledge.manage')}
          </Link>
        }
      />
      <Pending
        state={collections}
        failed={t('projects.knowledge.failed')}
        empty={t('projects.knowledge.empty')}
      >
        {(items) => (
          <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
            {items.map((c) => (
              <li key={c.id}>
                <Link
                  href={`/knowledge?collection=${encodeURIComponent(c.id)}`}
                  className="border-line bg-surface hover:bg-surface-2 flex h-full flex-col gap-1.5 rounded-lg border p-3"
                >
                  <span className="text-fg flex min-w-0 items-center gap-2 font-medium">
                    <Library size={15} aria-hidden className="text-fg-muted shrink-0" />
                    <span className="truncate">{c.name}</span>
                  </span>
                  {c.description && (
                    <span className="text-fg-muted line-clamp-2 text-sm">{c.description}</span>
                  )}
                  <span className="text-fg-muted flex flex-wrap gap-x-3 text-xs">
                    <span>{t('projects.knowledge.documents', { count: c.documentCount })}</span>
                    {c.folders.length > 0 && (
                      <span>{t('projects.knowledge.folders', { count: c.folders.length })}</span>
                    )}
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </Pending>
    </div>
  );
}

const TASK_TONE: Partial<Record<TaskState, Tone>> = {
  COMPLETED: 'success',
  FAILED: 'danger',
  INTERRUPTED: 'warning',
  WAITING_FOR_PERMISSION: 'warning',
  RUNNING: 'info',
  VERIFYING: 'info',
  PLANNING: 'info',
};

export function ProjectTasks({
  tasks,
  workspaces,
}: {
  tasks: Loaded<TaskRow>;
  workspaces: Loaded<WorkspaceRow>;
}) {
  const { t, fmt } = useI18n();
  return (
    <div className="flex flex-col gap-6" data-testid="project-tasks">
      <section>
        <SectionHead
          intro={t('projects.tasks.intro')}
          action={
            <Link href="/agents" className={linkClass}>
              <Bot size={14} aria-hidden />
              {t('projects.tasks.open')}
            </Link>
          }
        />
        <Pending
          state={tasks}
          failed={t('projects.tasks.failed')}
          empty={t('projects.tasks.empty')}
        >
          {(items) => (
            <ul className="flex flex-col gap-2">
              {items.map((task) => (
                <li key={task.id}>
                  <Link
                    href={`/agents/${task.id}`}
                    className="border-line bg-surface hover:bg-surface-2 flex flex-col gap-1.5 rounded-lg border px-3 py-2.5"
                  >
                    <span className="text-fg line-clamp-2 text-sm break-words">
                      {task.objective}
                    </span>
                    <span className="flex flex-wrap items-center gap-1.5">
                      <Badge tone={TASK_TONE[task.state] ?? 'neutral'}>
                        {t(`projects.tasks.state.${task.state}` as MessageKey)}
                      </Badge>
                      <Badge>
                        {t(`projects.tasks.kind.${task.kind ?? 'agent'}` as MessageKey)}
                      </Badge>
                      {(task.pendingApprovals ?? 0) > 0 && (
                        <Badge tone="warning" icon={<ShieldCheck size={12} aria-hidden />}>
                          {t('projects.tasks.waiting', { count: task.pendingApprovals ?? 0 })}
                        </Badge>
                      )}
                      <span className="text-fg-subtle text-xs">{fmt.relative(task.updatedAt)}</span>
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </Pending>
      </section>

      <section>
        <SectionHead
          title={t('projects.tasks.workspaces')}
          intro={t('projects.tasks.workspacesHint')}
          action={
            <Link href="/agents/setup" className={linkClass}>
              <Folder size={14} aria-hidden />
              {t('projects.tasks.manageWorkspaces')}
            </Link>
          }
        />
        <Pending
          state={workspaces}
          failed={t('projects.tasks.failed')}
          empty={t('projects.tasks.noWorkspaces')}
        >
          {(items) => (
            <ul className="flex flex-col gap-2">
              {items.map((w) => (
                <li
                  key={w.id}
                  className="border-line bg-surface flex flex-col gap-1 rounded-lg border px-3 py-2.5 sm:flex-row sm:items-center sm:justify-between"
                >
                  <span className="min-w-0">
                    <span className="text-fg flex items-center gap-2 text-sm font-medium">
                      {w.readOnly ? (
                        <FolderLock size={14} aria-hidden className="text-fg-muted shrink-0" />
                      ) : (
                        <Folder size={14} aria-hidden className="text-fg-muted shrink-0" />
                      )}
                      <span className="truncate">{w.name}</span>
                    </span>
                    <span
                      className="text-fg-muted block truncate font-mono text-xs"
                      title={w.rootPath}
                    >
                      {w.rootPath}
                    </span>
                  </span>
                  <Badge className="self-start sm:self-auto">
                    {w.readOnly ? t('projects.tasks.readOnly') : t('projects.tasks.readWrite')}
                  </Badge>
                </li>
              ))}
            </ul>
          )}
        </Pending>
      </section>
    </div>
  );
}

const FILE_TONE: Record<ArtifactRow['status'], Tone> = {
  ready: 'success',
  generating: 'info',
  failed: 'danger',
};

export function ProjectFiles({ files }: { files: Loaded<ArtifactRow> }) {
  const { t, fmt } = useI18n();
  return (
    <div data-testid="project-files">
      <SectionHead
        intro={t('projects.files.intro')}
        action={
          <Link href="/files" className={linkClass}>
            <FileText size={14} aria-hidden />
            {t('projects.files.open')}
          </Link>
        }
      />
      <Pending state={files} failed={t('projects.files.failed')} empty={t('projects.files.empty')}>
        {(items) => (
          <ul className="flex flex-col gap-2">
            {items.map((a) => (
              <li
                key={a.id}
                className="border-line bg-surface flex items-center gap-3 rounded-lg border px-3 py-2.5"
              >
                <FileText size={16} aria-hidden className="text-fg-muted shrink-0" />
                <Link href={`/files?id=${encodeURIComponent(a.id)}`} className="min-w-0 flex-1">
                  <span className="text-fg block truncate text-sm font-medium hover:underline">
                    {a.filename}
                  </span>
                  <span className="text-fg-muted flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
                    <Badge tone={FILE_TONE[a.status]}>
                      {t(`projects.files.status.${a.status}` as MessageKey)}
                    </Badge>
                    <span className="uppercase">{a.format}</span>
                    <span>{t('projects.files.version', { n: a.version })}</span>
                    {a.status === 'ready' && <span>{fmt.bytes(a.sizeBytes)}</span>}
                    <span>{fmt.relative(a.createdAt)}</span>
                  </span>
                </Link>
                {a.status === 'ready' && (
                  <a
                    href={`/api/artifacts/${encodeURIComponent(a.id)}/file`}
                    aria-label={t('projects.files.download', { name: a.filename })}
                    title={t('common.download')}
                    className="text-fg-muted hover:text-fg hover:bg-surface-2 inline-flex size-control shrink-0 items-center justify-center rounded-md"
                  >
                    <Download size={16} aria-hidden />
                  </a>
                )}
              </li>
            ))}
          </ul>
        )}
      </Pending>
    </div>
  );
}
