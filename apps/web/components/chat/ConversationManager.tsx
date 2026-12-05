'use client';

import { Archive, ArchiveRestore, Download, Folder, MessageSquare, Pin, RotateCcw, Trash2, Upload } from 'lucide-react';
import Link from 'next/link';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../../lib/client/api';
import type { ProjectRow } from '../../lib/client/memoryTypes';
import { SHELL_EVENTS, emitShellEvent } from '../../lib/client/shortcuts';
import type { ConversationFolder, ConversationSummary } from '../../lib/client/types';
import { useI18n } from '../../lib/i18n/client';
import { Badge, Button, ConfirmDialog, EmptyState, Input, Menu, MenuItem, MenuLabel, Page, PageHeader, Segmented, Skeleton, useToast } from '../ui';
import { DeleteConversationDialog, type DeleteTarget } from './DeleteConversationDialog';

type View = 'active' | 'archived' | 'trash';
type BulkAction = 'archive' | 'unarchive' | 'pin' | 'unpin' | 'restore' | 'delete_now' | 'move';

/**
 * All conversations with their state: select several and archive, pin,
 * move, export or delete them; restore or remove from the trash; import a
 * file this app exported.
 */
export function ConversationManager({ initialView }: { initialView: View }) {
  const { t, fmt } = useI18n();
  const toast = useToast();
  const [view, setView] = useState<View>(initialView);
  const [rows, setRows] = useState<ConversationSummary[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [filter, setFilter] = useState('');
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [folders, setFolders] = useState<ConversationFolder[]>([]);
  const [projects, setProjects] = useState<ProjectRow[]>([]);
  const [deleting, setDeleting] = useState<DeleteTarget | null>(null);
  const [purging, setPurging] = useState<string[] | null>(null);
  const [busy, setBusy] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  const load = useCallback(async () => {
    try {
      const res = await fetch(`/api/conversations?view=${view}`);
      if (!res.ok) throw new Error(String(res.status));
      setRows((await res.json()) as ConversationSummary[]);
      setFailed(false);
    } catch {
      setFailed(true);
      setRows((prev) => prev ?? []);
    }
  }, [view]);

  useEffect(() => {
    setRows(null);
    setSelected(new Set());
    void load();
    // Keep the address in step so the view survives a reload.
    const url = view === 'active' ? '/conversations' : `/conversations?view=${view}`;
    window.history.replaceState(null, '', url);
  }, [load, view]);

  useEffect(() => {
    api<{ folders: ConversationFolder[] }>('/api/conversation-folders')
      .then((r) => setFolders(r.folders))
      .catch(() => undefined);
    api<{ projects: ProjectRow[] }>('/api/projects')
      .then((r) => setProjects(r.projects))
      .catch(() => undefined);
  }, []);

  const changed = useCallback(async () => {
    setSelected(new Set());
    await load();
    emitShellEvent(SHELL_EVENTS.conversationsChanged);
  }, [load]);

  const shown = useMemo(() => {
    const q = filter.trim().toLocaleLowerCase();
    return (rows ?? []).filter((r) => !q || (r.title || '').toLocaleLowerCase().includes(q)).sort((a, b) => b.updatedAt - a.updatedAt);
  }, [rows, filter]);
  const ids = [...selected].filter((id) => shown.some((r) => r.id === id));
  const allChecked = shown.length > 0 && ids.length === shown.length;
  const projectName = (id: string | null | undefined) => (id ? projects.find((p) => p.id === id)?.name : undefined);
  const folderName = (id: string | null) => (id ? folders.find((f) => f.id === id)?.name : undefined);

  async function bulk(action: BulkAction, extra: Record<string, unknown> = {}) {
    if (!ids.length) return;
    setBusy(true);
    try {
      const result = await api<{ affected: number }>('/api/conversations/bulk', { method: 'POST', body: { ids, action, ...extra } });
      toast({ tone: 'success', message: t('conversations.manager.done', { count: result.affected }) });
      await changed();
    } catch {
      toast({ tone: 'danger', message: t('conversations.changeFailed') });
    } finally {
      setBusy(false);
    }
  }

  async function purge(list: string[]) {
    setPurging(null);
    setBusy(true);
    try {
      await api('/api/conversations/bulk', { method: 'POST', body: { ids: list, action: 'delete_now' } });
      toast({ message: t('conversations.deletedMany', { count: list.length }) });
      await changed();
    } catch {
      toast({ tone: 'danger', message: t('conversations.deleteFailed') });
    } finally {
      setBusy(false);
    }
  }

  function exportSelected(format: 'md' | 'json') {
    const list = ids.length ? ids : shown.map((r) => r.id);
    if (!list.length) return;
    // A plain navigation: the server answers with a file download.
    const url = list.length === 1 ? `/api/conversations/${encodeURIComponent(list[0]!)}/export?format=${format}` : `/api/conversations/export?format=${format}&ids=${encodeURIComponent(list.slice(0, 200).join(','))}`;
    window.location.assign(url);
  }

  async function importFile(file: File) {
    setBusy(true);
    try {
      const body: unknown = JSON.parse(await file.text());
      const result = await api<{ imported: Array<{ id: string }> }>('/api/conversations/import', { method: 'POST', body });
      toast({ tone: 'success', message: t('conversations.manager.imported', { count: result.imported.length }) });
      if (view !== 'active') setView('active');
      else await changed();
    } catch (e) {
      toast({ tone: 'danger', message: e instanceof SyntaxError ? t('conversations.manager.importNotJson') : t('conversations.manager.importFailed') });
    } finally {
      setBusy(false);
    }
  }

  const toggle = (id: string) =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  return (
    <Page width="wide">
      <PageHeader
        title={t('conversations.manager.title')}
        description={t('conversations.manager.description')}
        actions={
          <div className="flex flex-wrap gap-2">
            <input
              ref={fileRef}
              type="file"
              accept="application/json,.json"
              className="hidden"
              data-testid="import-file"
              onChange={(e) => {
                const file = e.target.files?.[0];
                e.target.value = '';
                if (file) void importFile(file);
              }}
            />
            <Button variant="secondary" onClick={() => fileRef.current?.click()} disabled={busy} data-testid="import-button">
              <Upload size={15} aria-hidden />
              {t('conversations.manager.import')}
            </Button>
            {view !== 'trash' && (
              <Menu
                align="end"
                trigger={
                  <Button variant="secondary" disabled={!shown.length} data-testid="export-button">
                    <Download size={15} aria-hidden />
                    {ids.length ? t('conversations.manager.exportSelected', { count: ids.length }) : t('conversations.manager.exportAll')}
                  </Button>
                }
              >
                <MenuItem onSelect={() => exportSelected('md')} data-testid="export-md">
                  {t('conversations.manager.asMarkdown')}
                </MenuItem>
                <MenuItem onSelect={() => exportSelected('json')} data-testid="export-json">
                  {t('conversations.manager.asJson')}
                </MenuItem>
              </Menu>
            )}
          </div>
        }
      />

      <div className="mb-3 flex flex-wrap items-center gap-2">
        <Segmented<View>
          label={t('conversations.manager.view')}
          value={view}
          onChange={setView}
          options={[
            { value: 'active', label: t('conversations.manager.active') },
            { value: 'archived', label: t('conversations.archived') },
            { value: 'trash', label: t('conversations.manager.trash') },
          ]}
        />
        <Input value={filter} onChange={(e) => setFilter(e.target.value)} placeholder={t('conversations.manager.filter')} aria-label={t('conversations.manager.filter')} className="w-full sm:w-64" />
      </div>
      {view === 'trash' && <p className="text-fg-muted mb-3 text-sm">{t('conversations.manager.trashHint')}</p>}

      {ids.length > 0 && (
        <div className="border-line bg-surface-2 sticky top-0 z-10 mb-2 flex flex-wrap items-center gap-2 rounded-md border px-3 py-2" role="toolbar" aria-label={t('conversations.manager.bulk')} data-testid="bulk-bar">
          <span className="text-fg text-sm font-medium">{t('common.selected', { count: ids.length })}</span>
          {view === 'active' && (
            <>
              <Button size="sm" variant="secondary" disabled={busy} onClick={() => void bulk('archive')} data-testid="bulk-archive">
                <Archive size={14} aria-hidden />
                {t('conversations.archive')}
              </Button>
              <Button size="sm" variant="secondary" disabled={busy} onClick={() => void bulk('pin')}>
                <Pin size={14} aria-hidden />
                {t('conversations.pin')}
              </Button>
              <Menu
                trigger={
                  <Button size="sm" variant="secondary" disabled={busy}>
                    <Folder size={14} aria-hidden />
                    {t('conversations.moveTo')}
                  </Button>
                }
              >
                <MenuLabel>{t('conversations.moveTo')}</MenuLabel>
                <MenuItem onSelect={() => void bulk('move', { folderId: null })}>{t('conversations.noFolder')}</MenuItem>
                {folders.map((f) => (
                  <MenuItem key={f.id} onSelect={() => void bulk('move', { folderId: f.id })}>
                    {f.name}
                  </MenuItem>
                ))}
              </Menu>
            </>
          )}
          {view === 'archived' && (
            <Button size="sm" variant="secondary" disabled={busy} onClick={() => void bulk('unarchive')}>
              <ArchiveRestore size={14} aria-hidden />
              {t('conversations.unarchive')}
            </Button>
          )}
          {view === 'trash' ? (
            <>
              <Button size="sm" variant="secondary" disabled={busy} onClick={() => void bulk('restore')} data-testid="bulk-restore">
                <RotateCcw size={14} aria-hidden />
                {t('conversations.manager.restore')}
              </Button>
              <Button size="sm" variant="danger" disabled={busy} onClick={() => setPurging(ids)} data-testid="bulk-purge">
                <Trash2 size={14} aria-hidden />
                {t('conversations.manager.deleteNow')}
              </Button>
            </>
          ) : (
            <Button size="sm" variant="danger" disabled={busy} onClick={() => setDeleting({ ids, title: shown.find((r) => r.id === ids[0])?.title ?? '' })} data-testid="bulk-delete">
              <Trash2 size={14} aria-hidden />
              {t('common.delete')}
            </Button>
          )}
          <Button size="sm" variant="ghost" onClick={() => setSelected(new Set())}>
            {t('common.cancel')}
          </Button>
        </div>
      )}

      {rows === null ? (
        <div className="space-y-2">
          <Skeleton className="h-10 w-full" />
          <Skeleton className="h-10 w-full" />
          <Skeleton className="h-10 w-full" />
        </div>
      ) : failed && rows.length === 0 ? (
        <p className="text-danger text-sm">{t('conversations.manager.loadFailed')}</p>
      ) : shown.length === 0 ? (
        <EmptyState icon={<MessageSquare size={28} aria-hidden />} title={t(`conversations.manager.empty.${view}`)} />
      ) : (
        <div className="border-line overflow-hidden rounded-md border">
          <div className="border-line bg-surface-2 text-fg-subtle flex items-center gap-3 border-b px-3 py-2 text-xs font-medium">
            <input
              type="checkbox"
              className="accent-accent"
              checked={allChecked}
              ref={(el) => {
                if (el) el.indeterminate = ids.length > 0 && !allChecked;
              }}
              onChange={() => setSelected(allChecked ? new Set() : new Set(shown.map((r) => r.id)))}
              aria-label={t('conversations.manager.selectAll')}
              data-testid="select-all"
            />
            <span className="flex-1">{t('conversations.manager.name')}</span>
            <span className="hidden w-40 sm:block">{view === 'trash' ? t('conversations.manager.removedFor') : t('conversations.manager.updated')}</span>
          </div>
          <ul data-testid="manage-list">
            {shown.map((row) => {
              const title = row.title || t('nav.untitled');
              const project = projectName(row.projectId);
              const folder = folderName(row.folderId);
              return (
                <li key={row.id} className="border-line flex items-center gap-3 border-b px-3 py-2 last:border-b-0 [contain-intrinsic-size:auto_3rem] [content-visibility:auto]" data-testid="manage-row">
                  <input type="checkbox" className="accent-accent" checked={selected.has(row.id)} onChange={() => toggle(row.id)} aria-label={t('conversations.manager.select', { title })} />
                  <div className="min-w-0 flex-1">
                    {view === 'trash' ? (
                      <span className="text-fg block truncate text-sm">{title}</span>
                    ) : (
                      <Link href={`/c/${row.id}`} className="text-fg block truncate text-sm hover:underline">
                        {title}
                      </Link>
                    )}
                    <span className="mt-0.5 flex flex-wrap gap-1">
                      {row.pinned && <Badge>{t('conversations.manager.pinned')}</Badge>}
                      {row.temporary && <Badge tone="warning">{t('nav.temporaryChat')}</Badge>}
                      {project && <Badge tone="accent">{project}</Badge>}
                      {folder && <Badge>{folder}</Badge>}
                    </span>
                  </div>
                  <span className="text-fg-muted hidden w-40 text-xs sm:block">
                    {view === 'trash' && row.undoUntil ? t('conversations.manager.until', { when: fmt.relative(row.undoUntil) }) : fmt.date(row.updatedAt, 'datetime')}
                  </span>
                </li>
              );
            })}
          </ul>
        </div>
      )}

      <DeleteConversationDialog target={deleting} onClose={() => setDeleting(null)} onDone={() => void changed()} />
      <ConfirmDialog
        open={purging !== null}
        onOpenChange={(open) => !open && setPurging(null)}
        title={t('conversations.manager.purgeTitle', { count: purging?.length ?? 0 })}
        description={t('conversations.manager.purgeBody')}
        confirmLabel={t('conversations.manager.deleteNow')}
        variant="danger"
        onConfirm={() => purging && void purge(purging)}
      />
    </Page>
  );
}
