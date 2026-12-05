'use client';

import {
  AlertTriangle,
  Archive,
  ArchiveRestore,
  ArrowLeft,
  BadgeCheck,
  Ban,
  EyeOff,
  Eye,
  History,
  MessageSquare,
  MoreHorizontal,
  Pencil,
  Pin,
  PinOff,
  RotateCcw,
  ShieldAlert,
  Trash2,
  X,
} from 'lucide-react';
import Link from 'next/link';
import { useEffect, useState, type ReactNode } from 'react';
import { api } from '../../lib/client/api';
import { KINDS, type Kind, type MemoryDetail, type ProjectRow } from '../../lib/client/memoryTypes';
import type { MessageKey } from '../../lib/i18n';
import { useI18n } from '../../lib/i18n/client';
import {
  Badge,
  Button,
  ConfirmDialog,
  ErrorNotice,
  Field,
  IconButton,
  Menu,
  MenuItem,
  MenuSeparator,
  Notice,
  Select,
  Skeleton,
  Textarea,
  useToast,
} from '../ui';
import { ProvenanceBadge } from './ProvenanceBadge';
import { KNOWN_REASONS, provenanceOf } from './provenance';

interface Props {
  id: string;
  projects: ProjectRow[];
  readOnly: boolean;
  onChanged: () => void;
  onClose: () => void;
  onOpen: (id: string) => void;
}

const TASK_STATES = ['open', 'in_progress', 'blocked', 'done'] as const;

function Part({
  title,
  children,
  testId,
}: {
  title: ReactNode;
  children: ReactNode;
  testId?: string;
}) {
  return (
    <section className="border-line border-t pt-3" data-testid={testId}>
      <h3 className="text-fg-muted mb-1.5 text-xs font-semibold tracking-wide uppercase">
        {title}
      </h3>
      {children}
    </section>
  );
}

/** Everything about one memory: what it says, how far it is trusted, where it came from, and its history. */
export function MemoryDetailPanel({ id, projects, readOnly, onChanged, onClose, onOpen }: Props) {
  const { t, fmt } = useI18n();
  const toast = useToast();
  const [detail, setDetail] = useState<MemoryDetail | undefined>();
  const [error, setError] = useState<unknown>();
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState({ content: '', kind: 'fact' as Kind, projectId: '' });
  const [busy, setBusy] = useState(false);
  const [deleting, setDeleting] = useState<'plain' | 'suppress' | undefined>();

  useEffect(() => {
    let cancelled = false;
    setDetail(undefined);
    setEditing(false);
    setError(undefined);
    api<MemoryDetail>(`/api/memory/${encodeURIComponent(id)}`)
      .then((d) => !cancelled && setDetail(d))
      .catch((e: unknown) => !cancelled && setError(e));
    return () => {
      cancelled = true;
    };
  }, [id]);

  const path = `/api/memory/${encodeURIComponent(id)}`;
  const reload = () => api<MemoryDetail>(path);

  async function act(run: () => Promise<MemoryDetail | undefined>, done?: string, closes = false) {
    setBusy(true);
    setError(undefined);
    try {
      const next = await run();
      if (next) setDetail(next);
      onChanged();
      if (done) toast({ tone: 'success', message: done });
      if (closes) onClose();
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  }

  const patch = (body: Record<string, unknown>, done?: string) =>
    act(() => api<MemoryDetail>(path, { method: 'PATCH', body }), done);
  const reason = (text: string | undefined) => {
    if (!text) return '';
    const key = KNOWN_REASONS[text];
    return key ? t(`memory.detail.reasons.${key}` as MessageKey) : text;
  };

  const header = (
    <div className="flex items-center justify-between gap-2">
      <span className="lg:hidden">
        <Button
          variant="ghost"
          size="sm"
          icon={<ArrowLeft size={15} aria-hidden />}
          onClick={onClose}
          className="-ml-2"
        >
          {t('memory.detail.back')}
        </Button>
      </span>
      <span className="text-fg-muted hidden text-xs font-semibold tracking-wide uppercase lg:block">
        {t('memory.detail.label')}
      </span>
      <span className="hidden lg:block">
        <IconButton
          label={t('memory.detail.close')}
          size="sm"
          onClick={onClose}
          className="-mr-1.5"
        >
          <X size={16} aria-hidden />
        </IconButton>
      </span>
    </div>
  );

  if (!detail) {
    return (
      <div className="flex flex-col gap-3 p-4">
        {header}
        {error !== undefined ? (
          <ErrorNotice error={error} />
        ) : (
          <div
            aria-busy="true"
            aria-label={t('memory.detail.loading')}
            className="flex flex-col gap-2"
          >
            <Skeleton className="h-5 w-40" />
            <Skeleton className="h-16 w-full" />
            <Skeleton className="h-24 w-full" />
          </div>
        )}
      </div>
    );
  }

  const m = detail.memory;
  const live = m.status === 'current';
  const prov = provenanceOf(m);
  const percent = (n: number) => fmt.percent(n, 0);

  return (
    <div className="flex flex-col gap-3 p-4 text-sm" data-testid="memory-detail">
      {header}

      <div className="flex flex-wrap items-center gap-1.5">
        <ProvenanceBadge id={prov} />
        <Badge>{t(`memory.kinds.${m.kind}` as MessageKey)}</Badge>
        {m.pinned && <Badge icon={<Pin size={12} aria-hidden />}>{t('memory.flags.pinned')}</Badge>}
        {m.sensitivity !== 'normal' && (
          <Badge tone="warning" icon={<ShieldAlert size={12} aria-hidden />}>
            {t('memory.flags.sensitive')}
          </Badge>
        )}
      </div>
      <p className="text-fg-muted text-xs">{t(`memory.prov.${prov}.hint` as MessageKey)}</p>
      {m.sensitivity !== 'normal' && (
        <p className="text-fg-muted text-xs">{t('memory.flags.sensitiveHint')}</p>
      )}

      {editing ? (
        <form
          className="flex flex-col gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            void act(async () => {
              const next = await api<MemoryDetail>(path, {
                method: 'PATCH',
                body: {
                  ...(draft.content.trim() !== m.content ? { content: draft.content.trim() } : {}),
                  kind: draft.kind,
                  projectId: draft.projectId || null,
                },
              });
              setEditing(false);
              return next;
            }, t('memory.detail.saved'));
          }}
        >
          <Field label={t('memory.detail.text')} hint={t('memory.detail.correctionHint')}>
            {(ids) => (
              <Textarea
                {...ids}
                value={draft.content}
                onChange={(e) => setDraft({ ...draft, content: e.target.value })}
                rows={4}
                autoFocus
                data-testid="memory-edit-text"
              />
            )}
          </Field>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label={t('memory.add.kind')}>
              {(ids) => (
                <Select
                  {...ids}
                  value={draft.kind}
                  onChange={(e) => setDraft({ ...draft, kind: e.target.value as Kind })}
                >
                  {KINDS.map((k) => (
                    <option key={k} value={k}>
                      {t(`memory.kinds.${k}` as MessageKey)}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
            <Field label={t('memory.detail.project')}>
              {(ids) => (
                <Select
                  {...ids}
                  value={draft.projectId}
                  onChange={(e) => setDraft({ ...draft, projectId: e.target.value })}
                >
                  <option value="">{t('memory.filters.noProject')}</option>
                  {projects.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button type="submit" variant="primary" busy={busy} disabled={!draft.content.trim()}>
              {t('memory.detail.saveCorrection')}
            </Button>
            <Button variant="ghost" onClick={() => setEditing(false)}>
              {t('common.cancel')}
            </Button>
          </div>
        </form>
      ) : (
        <p
          className={`text-md break-words whitespace-pre-wrap ${live ? 'text-fg' : 'text-fg-muted'}`}
          data-testid="memory-detail-content"
        >
          {m.content}
        </p>
      )}

      {error !== undefined && <ErrorNotice error={error} />}

      {detail.replacedBy && (
        <Notice tone="info" title={t('memory.detail.replacedBy')}>
          <button
            type="button"
            className="text-accent-fg text-left underline underline-offset-2"
            onClick={() => onOpen(detail.replacedBy!.id)}
          >
            {detail.replacedBy.content.slice(0, 200)}
          </button>
        </Notice>
      )}

      {detail.conflictsWith && (
        <Notice
          tone="warning"
          title={t('memory.detail.conflictTitle')}
          data-testid="memory-conflict"
          actions={
            !readOnly && live ? (
              <>
                <Button
                  size="sm"
                  disabled={busy}
                  onClick={() =>
                    void patch({ resolveConflict: 'keep_this' }, t('memory.detail.saved'))
                  }
                >
                  {t('memory.detail.keepThis')}
                </Button>
                <Button
                  size="sm"
                  disabled={busy}
                  onClick={() =>
                    void patch({ resolveConflict: 'keep_both' }, t('memory.detail.saved'))
                  }
                >
                  {t('memory.detail.keepBoth')}
                </Button>
              </>
            ) : undefined
          }
        >
          <button
            type="button"
            className="text-fg flex items-start gap-1.5 text-left underline underline-offset-2"
            onClick={() => onOpen(detail.conflictsWith!.id)}
          >
            <AlertTriangle size={14} aria-hidden className="text-warning mt-0.5 shrink-0" />
            {detail.conflictsWith.content}
          </button>
        </Notice>
      )}

      {!readOnly && !editing && (
        <div className="flex flex-wrap items-center gap-2" data-testid="memory-actions">
          {live && m.confirmation !== 'confirmed' && (
            <Button
              variant="primary"
              size="sm"
              icon={<BadgeCheck size={15} aria-hidden />}
              disabled={busy}
              onClick={() => void patch({ confirm: true }, t('memory.detail.confirmed'))}
              data-testid="memory-confirm"
            >
              {m.confirmation === 'pending'
                ? t('memory.detail.approve')
                : t('memory.detail.confirm')}
            </Button>
          )}
          {live && (
            <Button
              size="sm"
              icon={<Pencil size={15} aria-hidden />}
              onClick={() => {
                setDraft({ content: m.content, kind: m.kind, projectId: m.projectId ?? '' });
                setEditing(true);
              }}
              data-testid="memory-edit"
            >
              {t('memory.detail.edit')}
            </Button>
          )}
          {live && (
            <Button
              size="sm"
              icon={m.pinned ? <PinOff size={15} aria-hidden /> : <Pin size={15} aria-hidden />}
              disabled={busy}
              onClick={() => void patch({ pinned: !m.pinned })}
              aria-pressed={m.pinned}
            >
              {m.pinned ? t('memory.detail.unpin') : t('memory.detail.pin')}
            </Button>
          )}
          {!live && (
            <Button
              size="sm"
              icon={<ArchiveRestore size={15} aria-hidden />}
              disabled={busy}
              onClick={() =>
                void act(async () => {
                  await api(`${path}/restore`, { method: 'POST', body: {} });
                  return reload();
                }, t('memory.detail.saved'))
              }
            >
              {t('memory.detail.restore')}
            </Button>
          )}
          <Menu
            align="end"
            trigger={
              <IconButton
                label={t('memory.detail.more')}
                variant="secondary"
                size="sm"
                data-testid="memory-detail-more"
              >
                <MoreHorizontal size={16} aria-hidden />
              </IconButton>
            }
          >
            {live && !m.projectId && (
              <MenuItem
                icon={
                  m.allowInIsolated ? (
                    <EyeOff size={15} aria-hidden />
                  ) : (
                    <Eye size={15} aria-hidden />
                  )
                }
                onSelect={() => void patch({ allowInIsolated: !m.allowInIsolated })}
              >
                {m.allowInIsolated
                  ? t('memory.detail.hideIsolated')
                  : t('memory.detail.allowIsolated')}
              </MenuItem>
            )}
            {live && (
              <MenuItem
                icon={<Archive size={15} aria-hidden />}
                onSelect={() => void patch({ archive: true }, t('memory.detail.saved'))}
              >
                {t('memory.detail.archive')}
              </MenuItem>
            )}
            {live && <MenuSeparator />}
            <MenuItem
              danger
              icon={<Trash2 size={15} aria-hidden />}
              onSelect={() => setDeleting('plain')}
              data-testid="memory-delete"
            >
              {t('memory.detail.delete')}
            </MenuItem>
            <MenuItem
              danger
              icon={<Ban size={15} aria-hidden />}
              onSelect={() => setDeleting('suppress')}
              data-testid="memory-delete-suppress"
            >
              {t('memory.detail.deleteForever')}
            </MenuItem>
          </Menu>
        </div>
      )}
      {readOnly && !editing && (
        <div className="flex flex-wrap gap-2">
          <Button
            size="sm"
            variant="danger-ghost"
            icon={<Trash2 size={15} aria-hidden />}
            onClick={() => setDeleting('plain')}
          >
            {t('memory.detail.delete')}
          </Button>
          <Button
            size="sm"
            variant="danger-ghost"
            icon={<Ban size={15} aria-hidden />}
            onClick={() => setDeleting('suppress')}
          >
            {t('memory.detail.deleteForever')}
          </Button>
        </div>
      )}

      {live && m.kind === 'task' && !readOnly && (
        <Field label={t('memory.detail.taskState')} className="max-w-56">
          {(ids) => (
            <Select
              {...ids}
              value={m.taskState ?? 'open'}
              disabled={busy}
              onChange={(e) => void patch({ taskState: e.target.value })}
              className="h-control-sm text-sm"
            >
              {TASK_STATES.map((s) => (
                <option key={s} value={s}>
                  {t(`memory.detail.taskStates.${s}` as MessageKey)}
                </option>
              ))}
            </Select>
          )}
        </Field>
      )}

      <Part title={t('memory.detail.why')}>
        <p className="text-fg">
          {t(`memory.detail.origin.${m.provenance}` as MessageKey)}{' '}
          {t(`memory.detail.createdBy.${m.createdBy}` as MessageKey)}
        </p>
        {m.allowInIsolated && !m.projectId && (
          <p className="text-fg-muted mt-1">{t('memory.detail.isolatedOn')}</p>
        )}
      </Part>

      <Part title={t('memory.detail.facts')}>
        <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1">
          {[
            [t('memory.detail.project'), m.projectName ?? t('memory.detail.general')],
            [t('memory.detail.confidence'), percent(m.confidence)],
            [t('memory.detail.importance'), percent(m.importance)],
            [
              t('memory.detail.longevity'),
              t(`memory.detail.longevities.${m.longevity}` as MessageKey),
            ],
            [t('memory.detail.layer'), t(`memory.detail.layers.${m.layer}` as MessageKey)],
            [t('memory.detail.firstStored'), fmt.date(m.createdAt, 'datetime')],
            [t('memory.detail.lastChanged'), fmt.date(m.updatedAt, 'datetime')],
            ...(m.verifiedAt
              ? [[t('memory.detail.confirmedOn'), fmt.date(m.verifiedAt, 'datetime')]]
              : []),
            [t('memory.detail.supplied'), t('memory.detail.suppliedCount', { count: m.useCount })],
            [
              t('memory.detail.index'),
              m.embeddingStatus === 'indexed'
                ? t('memory.detail.indexed')
                : m.embeddingStatus === 'failed'
                  ? t('memory.detail.indexFailed')
                  : t('memory.detail.indexPending'),
            ],
            ...(m.subject || m.attribute
              ? [
                  [
                    t('memory.detail.about'),
                    `${m.subject ?? '—'}${m.attribute ? ` → ${m.attribute}` : ''}`,
                  ],
                ]
              : []),
          ].map(([label, value]) => (
            <div key={label} className="contents">
              <dt className="text-fg-muted">{label}</dt>
              <dd className="text-fg min-w-0 break-words">{value}</dd>
            </div>
          ))}
        </dl>
      </Part>

      <Part title={t('memory.detail.sources')} testId="memory-sources">
        {detail.sources.length === 0 ? (
          <p className="text-fg-muted">
            {m.createdBy === 'manual'
              ? t('memory.detail.noSourcesManual')
              : m.createdBy === 'import'
                ? t('memory.detail.noSourcesImport')
                : t('memory.detail.noSources')}
          </p>
        ) : (
          <ul className="flex flex-col gap-2">
            {detail.sources.map((s) => (
              <li key={s.id} className="border-line bg-surface-2 rounded-md border p-2.5">
                <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                  <MessageSquare size={13} aria-hidden className="text-fg-subtle shrink-0" />
                  {s.conversationExists && s.conversationId ? (
                    <Link
                      href={`/c/${s.conversationId}`}
                      className="text-accent-fg font-medium underline underline-offset-2"
                    >
                      {s.conversationTitle || t('memory.detail.untitled')}
                    </Link>
                  ) : (
                    <span className="text-fg-muted">
                      {s.conversationId
                        ? t('memory.detail.deletedConversation')
                        : t('memory.detail.noConversation')}
                    </span>
                  )}
                  <span className="text-fg-muted text-xs">
                    {s.messageAt
                      ? s.messageRole === 'assistant'
                        ? t('memory.detail.assistantMessage', {
                            date: fmt.date(s.messageAt, 'datetime'),
                          })
                        : t('memory.detail.yourMessage', {
                            date: fmt.date(s.messageAt, 'datetime'),
                          })
                      : s.messageId
                        ? t('memory.detail.messageDeleted')
                        : ''}
                  </span>
                </div>
                {s.quote && (
                  <blockquote className="border-line-strong text-fg mt-1.5 border-l-2 pl-2 italic">
                    “{s.quote}”
                  </blockquote>
                )}
              </li>
            ))}
          </ul>
        )}
      </Part>

      {(detail.entities.length > 0 || detail.relations.length > 0) && (
        <Part title={t('memory.detail.connections')}>
          {detail.entities.length > 0 && (
            <p className="text-fg">
              <span className="text-fg-muted">{t('memory.detail.mentions')}: </span>
              {detail.entities.map((e) => e.name).join(', ')}
            </p>
          )}
          <ul className="mt-1 flex flex-col gap-0.5">
            {detail.relations.map((r) => (
              <li
                key={r.id}
                className={r.status === 'superseded' ? 'text-fg-muted line-through' : 'text-fg'}
              >
                {r.subject.name} — {r.predicate.replace(/_/g, ' ')} → {r.object.name}
              </li>
            ))}
          </ul>
        </Part>
      )}

      {detail.versions.length > 0 && (
        <Part title={t('memory.detail.versions')} testId="memory-versions">
          <ul className="flex flex-col gap-2">
            {detail.versions.map((v) => (
              <li
                key={v.version}
                className="border-line flex flex-col gap-1.5 rounded-md border p-2.5"
              >
                <span className="text-fg-muted text-xs">
                  {t('memory.detail.version', { n: v.version })} ·{' '}
                  {fmt.date(v.changedAt, 'datetime')}
                  {v.reason ? ` · ${reason(v.reason)}` : ''}
                </span>
                <span className="text-fg break-words">{String(v.snapshot.content ?? '')}</span>
                {!readOnly && (
                  <Button
                    size="sm"
                    variant="ghost"
                    className="self-start"
                    icon={<RotateCcw size={14} aria-hidden />}
                    disabled={busy}
                    onClick={() =>
                      void act(async () => {
                        await api(`${path}/restore`, {
                          method: 'POST',
                          body: { version: v.version },
                        });
                        return reload();
                      }, t('memory.detail.saved'))
                    }
                  >
                    {t('memory.detail.restoreVersion')}
                  </Button>
                )}
              </li>
            ))}
          </ul>
        </Part>
      )}

      {detail.events.length > 0 && (
        <Part title={t('memory.detail.history')}>
          <ol className="flex flex-col gap-1">
            {detail.events.slice(0, 15).map((e) => {
              const key = `memory.detail.events.${e.type}` as MessageKey;
              const label = t(key);
              return (
                <li key={e.id} className="text-fg-muted flex gap-2 text-xs">
                  <History size={12} aria-hidden className="mt-0.5 shrink-0" />
                  <span>
                    {fmt.date(e.createdAt, 'datetime')} · {label === key ? e.type : label}
                    {typeof e.detail.reason === 'string' ? ` — ${reason(e.detail.reason)}` : ''}
                  </span>
                </li>
              );
            })}
          </ol>
        </Part>
      )}

      <ConfirmDialog
        open={deleting !== undefined}
        onOpenChange={(open) => !open && setDeleting(undefined)}
        title={
          deleting === 'suppress'
            ? t('memory.detail.deleteForeverTitle')
            : t('memory.detail.deleteTitle')
        }
        description={
          deleting === 'suppress'
            ? t('memory.detail.deleteForeverBody')
            : t('memory.detail.deleteBody')
        }
        confirmLabel={
          deleting === 'suppress' ? t('memory.detail.deleteForever') : t('memory.detail.delete')
        }
        variant="danger"
        busy={busy}
        onConfirm={() => {
          const suppress = deleting === 'suppress';
          void act(
            async () => {
              await api(`${path}${suppress ? '?suppress=true' : ''}`, { method: 'DELETE' });
              setDeleting(undefined);
              return undefined;
            },
            suppress ? t('memory.detail.deletedForever') : t('memory.detail.deleted'),
            true,
          );
        }}
      />
    </div>
  );
}
