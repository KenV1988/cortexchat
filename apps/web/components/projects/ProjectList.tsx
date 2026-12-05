'use client';

import { Brain, FolderKanban, ListTodo, MessageSquare, Plus, Sparkles } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { api } from '../../lib/client/api';
import type { ProjectRow } from '../../lib/client/memoryTypes';
import { useI18n } from '../../lib/i18n/client';
import {
  Badge,
  Button,
  Checkbox,
  Dialog,
  EmptyState,
  ErrorNotice,
  Field,
  Input,
  Page,
  PageHeader,
  Skeleton,
  Textarea,
} from '../ui';
import { ProjectStatusBadge } from './ProjectStatusBadge';

/** All projects, with a dialog to create one. */
export function ProjectList() {
  const { t, fmt } = useI18n();
  const [projects, setProjects] = useState<ProjectRow[] | undefined>();
  const [showArchived, setShowArchived] = useState(false);
  const [error, setError] = useState<unknown>();
  const [creating, setCreating] = useState(false);

  const load = useCallback(async () => {
    try {
      setProjects(
        (
          await api<{ projects: ProjectRow[] }>(
            `/api/projects${showArchived ? '?archived=true' : ''}`,
          )
        ).projects,
      );
      setError(undefined);
    } catch (e) {
      setError(e);
    }
  }, [showArchived]);

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <Page width="wide">
      <div data-testid="project-list">
        <PageHeader
          title={t('projects.title')}
          description={t('projects.intro')}
          actions={
            <Button
              variant="primary"
              icon={<Plus size={16} aria-hidden />}
              onClick={() => setCreating(true)}
              data-testid="project-new"
            >
              {t('projects.new')}
            </Button>
          }
        />

        <label className="text-fg-muted mb-4 flex w-fit items-center gap-2 text-sm">
          <Checkbox checked={showArchived} onChange={(e) => setShowArchived(e.target.checked)} />
          {t('projects.showArchived')}
        </label>

        {error !== undefined && (
          <ErrorNotice error={error} onRetry={() => void load()} className="mb-4" />
        )}

        {!projects && error === undefined && (
          <div
            className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3"
            aria-busy="true"
            aria-label={t('projects.loading')}
          >
            {[0, 1, 2].map((i) => (
              <Skeleton key={i} className="h-36 rounded-lg" />
            ))}
          </div>
        )}

        {projects && projects.length === 0 && (
          <div className="border-line rounded-lg border border-dashed">
            <EmptyState
              icon={<FolderKanban size={28} aria-hidden />}
              title={t('projects.empty')}
              action={
                <Button
                  variant="primary"
                  icon={<Plus size={16} aria-hidden />}
                  onClick={() => setCreating(true)}
                >
                  {t('projects.new')}
                </Button>
              }
            >
              {t('projects.emptyHint')}
            </EmptyState>
          </div>
        )}

        {projects && projects.length > 0 && (
          <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
            {projects.map((p) => (
              <li key={p.id}>
                <Link
                  href={`/projects/${p.id}`}
                  className="border-line bg-surface hover:bg-surface-2 hover:border-line-strong flex h-full flex-col gap-2 rounded-lg border p-4"
                  aria-label={t('projects.open', { name: p.name })}
                  data-testid="project-card"
                >
                  <span className="flex items-start justify-between gap-2">
                    <span className="text-fg flex min-w-0 items-center gap-2 text-md font-semibold">
                      <FolderKanban size={16} aria-hidden className="text-fg-muted shrink-0" />
                      <span className="truncate">{p.name}</span>
                    </span>
                    <ProjectStatusBadge status={p.status} />
                  </span>
                  {!p.confirmed && (
                    <Badge
                      tone="info"
                      icon={<Sparkles size={12} aria-hidden />}
                      title={t('projects.suggestedHint')}
                      className="self-start"
                    >
                      {t('projects.suggested')}
                    </Badge>
                  )}
                  {p.description && (
                    <span className="text-fg-muted line-clamp-2 text-sm">{p.description}</span>
                  )}
                  <span className="text-fg-muted mt-auto flex flex-wrap gap-x-3 gap-y-1 pt-1 text-xs">
                    <Stat
                      icon={<MessageSquare size={12} aria-hidden />}
                      text={t('projects.stats.conversations', {
                        count: p.stats?.conversations ?? 0,
                      })}
                    />
                    <Stat
                      icon={<Brain size={12} aria-hidden />}
                      text={t('projects.stats.memories', { count: p.stats?.memories ?? 0 })}
                    />
                    <Stat
                      icon={<ListTodo size={12} aria-hidden />}
                      text={t('projects.stats.openTasks', { count: p.stats?.openTasks ?? 0 })}
                    />
                  </span>
                  <span className="text-fg-subtle text-xs">
                    {t('projects.updated', { when: fmt.relative(p.updatedAt) })}
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        )}

        <CreateProjectDialog open={creating} onOpenChange={setCreating} />
      </div>
    </Page>
  );
}

function Stat({ icon, text }: { icon: ReactNode; text: string }) {
  return (
    <span className="inline-flex items-center gap-1">
      {icon}
      {text}
    </span>
  );
}

function CreateProjectDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { t } = useI18n();
  const router = useRouter();
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>();

  useEffect(() => {
    if (open) {
      setName('');
      setDescription('');
      setError(undefined);
    }
  }, [open]);

  async function create() {
    if (!name.trim()) return;
    setBusy(true);
    setError(undefined);
    try {
      const { project } = await api<{ project: ProjectRow }>('/api/projects', {
        method: 'POST',
        body: {
          name: name.trim(),
          ...(description.trim() ? { description: description.trim() } : {}),
        },
      });
      router.push(`/projects/${project.id}`);
    } catch (e) {
      setError(e);
      setBusy(false);
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={t('projects.create.title')}
      data-testid="project-create-dialog"
      footer={
        <>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            {t('common.cancel')}
          </Button>
          <Button
            variant="primary"
            busy={busy}
            disabled={!name.trim()}
            onClick={() => void create()}
            data-testid="project-create"
          >
            {t('projects.create.submit')}
          </Button>
        </>
      }
    >
      <form
        className="flex flex-col gap-4 pb-2"
        onSubmit={(e) => {
          e.preventDefault();
          void create();
        }}
      >
        <Field label={t('projects.create.name')}>
          {(ids) => (
            <Input
              {...ids}
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder={t('projects.create.namePlaceholder')}
              maxLength={120}
              autoFocus
              data-testid="project-name"
            />
          )}
        </Field>
        <Field label={`${t('projects.create.description')} (${t('common.optional')})`}>
          {(ids) => (
            <Textarea
              {...ids}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              rows={3}
              maxLength={2000}
            />
          )}
        </Field>
        {error !== undefined && <ErrorNotice error={error} />}
        <button type="submit" hidden />
      </form>
    </Dialog>
  );
}
