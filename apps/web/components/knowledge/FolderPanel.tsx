'use client';

import { FolderOpen, FolderSync, Pause, Play, RefreshCw, Trash2 } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { api, ApiError } from '../../lib/client/api';
import { desktop } from '../../lib/client/desktop';
import type { CollectionRow, FolderRow, FolderWatchOverview } from '../../lib/client/knowledgeTypes';
import { useI18n } from '../../lib/i18n/client';
import { Badge, Button, Dialog, ErrorNotice, Input, Notice, Switch, Textarea, useToast } from '../ui';

type ScanResult = Record<string, number | boolean>;

/**
 * Folders of this computer connected to a collection: add, read again on
 * request, and — only when switched on per folder — keep up to date
 * automatically. Nothing outside an added folder is ever read.
 */
export function FolderPanel({ collection, onChanged }: { collection: CollectionRow; onChanged: () => Promise<void> }) {
  const { t, fmt } = useI18n();
  const toast = useToast();
  const [path, setPath] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<unknown>();
  const [limitHit, setLimitHit] = useState(false);
  const [overview, setOverview] = useState<FolderWatchOverview | null>(null);
  const [removing, setRemoving] = useState<FolderRow | null>(null);
  const [rules, setRules] = useState<Record<string, string>>({});
  const [canChoose, setCanChoose] = useState(false);
  const base = `/api/collections/${encodeURIComponent(collection.id)}/folders`;

  const loadOverview = useCallback(async () => {
    try {
      setOverview(await api<FolderWatchOverview>('/api/folder-watch'));
    } catch {
      setOverview(null); // a server without folder watching: the controls are not shown
    }
  }, []);

  useEffect(() => {
    void loadOverview();
    setCanChoose(typeof desktop()?.chooseFolder === 'function');
  }, [loadOverview]);

  // While a watched folder is being read or has changes waiting, follow its state.
  const active = collection.folders.some((f) => f.watching?.syncing || f.watching?.changePending);
  useEffect(() => {
    if (!active) return;
    const timer = setInterval(() => void onChanged().catch(() => undefined), 3000);
    return () => clearInterval(timer);
  }, [active, onChanged]);

  function describeScan(result: ScanResult): string {
    const n = (key: string) => Number(result[key] ?? 0);
    const parts = [t('knowledge.folders.scan', { added: n('added'), updated: n('updated'), removed: n('removed'), unchanged: n('unchanged') })];
    if (n('refused')) parts.push(t('knowledge.folders.scanRefused', { count: n('refused') }));
    if (n('skippedSecret')) parts.push(t('knowledge.folders.scanSecret', { count: n('skippedSecret') }));
    if (result.truncated) parts.push(t('knowledge.folders.scanTruncated'));
    return parts.join(' ');
  }

  async function run(key: string, action: () => Promise<void>) {
    setBusy(key);
    setError(undefined);
    setLimitHit(false);
    try {
      await action();
      await onChanged();
      await loadOverview();
    } catch (e) {
      setError(e);
    } finally {
      setBusy(null);
    }
  }

  const add = () =>
    run('add', async () => {
      const res = await api<{ result?: ScanResult }>(base, { method: 'POST', body: { path: path.trim(), sync: true } });
      setPath('');
      if (res.result) toast({ tone: 'success', message: describeScan(res.result) });
    });

  const sync = (folder: FolderRow) =>
    run(`sync:${folder.id}`, async () => {
      const res = await api<{ result?: ScanResult }>(`${base}/${encodeURIComponent(folder.id)}`, { method: 'POST' });
      if (res.result) toast({ tone: 'success', message: describeScan(res.result) });
    });

  const patch = (folder: FolderRow, body: { watch?: boolean; exclude?: string[] }, done?: string) =>
    run(`patch:${folder.id}`, async () => {
      try {
        await api(`${base}/${encodeURIComponent(folder.id)}`, { method: 'PATCH', body });
        if (done) toast({ tone: 'success', message: done });
      } catch (e) {
        if (e instanceof ApiError && e.status === 409 && body.watch) setLimitHit(true);
        else throw e;
      }
    });

  const remove = (folder: FolderRow, documents: 'remove' | 'keep') =>
    run(`remove:${folder.id}`, async () => {
      await api(`${base}/${encodeURIComponent(folder.id)}?documents=${documents}`, { method: 'DELETE' });
      setRemoving(null);
    });

  const setPaused = (paused: boolean) =>
    run('pause', async () => {
      setOverview(await api<FolderWatchOverview>('/api/folder-watch', { method: 'POST', body: { paused } }));
    });

  const maxWatched = overview?.limits.maxWatchedFolders;

  return (
    <details className="border-line mt-4 rounded-lg border" data-testid="folders">
      <summary className="flex cursor-pointer items-center gap-2 px-3 py-2.5 text-base font-medium">
        <FolderSync size={16} className="text-fg-subtle" aria-hidden />
        {t('knowledge.folders.title')}
        <span className="bg-surface-2 text-fg-muted rounded-full px-1.5 text-xs">{collection.folders.length}</span>
      </summary>
      <div className="border-line border-t px-3 py-3">
        <p className="text-fg-muted text-sm">{t('knowledge.folders.intro')}</p>

        {overview && (
          <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm" data-testid="folder-watch-overview">
            {maxWatched !== undefined && <span className="text-fg-muted">{t('knowledge.folders.watchedCount', { count: overview.watchedCount, max: maxWatched })}</span>}
            {overview.watchedCount > 0 && (
              <Button size="sm" busy={busy === 'pause'} icon={overview.paused ? <Play size={14} aria-hidden /> : <Pause size={14} aria-hidden />} onClick={() => void setPaused(!overview.paused)} data-testid="folder-watch-pause">
                {overview.paused ? t('knowledge.folders.resumeAll') : t('knowledge.folders.pauseAll')}
              </Button>
            )}
          </div>
        )}
        {overview?.paused && (
          <Notice tone="warning" className="mt-2">
            {t('knowledge.folders.paused')}
          </Notice>
        )}
        {overview && !overview.paused && overview.backgroundPaused && overview.watchedCount > 0 && (
          <Notice tone="info" className="mt-2">
            {t('knowledge.folders.backgroundPaused')}
          </Notice>
        )}
        {limitHit && (
          <Notice tone="warning" className="mt-2">
            {t('knowledge.folders.limitReached')}
          </Notice>
        )}
        {error !== undefined && <ErrorNotice error={error} className="mt-2" />}

        <ul className="mt-3 flex flex-col gap-3">
          {collection.folders.map((f) => {
            const w = f.watching;
            const ruleText = rules[f.id] ?? (w?.exclude ?? []).join('\n');
            return (
              <li key={f.id} className="border-line rounded-md border p-3" data-testid="folder-row">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0">
                    <p className="font-mono text-sm break-all">{f.rootPath}</p>
                    <p className={`mt-0.5 text-xs ${f.lastError ? 'text-danger' : 'text-fg-muted'}`}>
                      {f.lastError ? t('knowledge.folders.lastFailed', { error: f.lastError }) : f.lastSyncedAt ? t('knowledge.folders.lastRead', { when: fmt.relative(f.lastSyncedAt) }) : t('knowledge.folders.notRead')}
                    </p>
                    {w && (
                      <p className="mt-1 flex flex-wrap gap-1.5">
                        <Badge tone={w.mode === 'off' ? 'neutral' : 'info'}>{w.mode === 'events' ? t('knowledge.folders.modeEvents') : w.mode === 'polling' ? t('knowledge.folders.modePolling') : t('knowledge.folders.modeOff')}</Badge>
                        {w.syncing && <Badge tone="accent">{t('knowledge.folders.syncing')}</Badge>}
                        {w.changePending && !w.syncing && <Badge tone="warning">{t('knowledge.folders.changePending')}</Badge>}
                      </p>
                    )}
                  </div>
                  <div className="flex shrink-0 flex-wrap gap-2">
                    <Button size="sm" title={t('knowledge.folders.syncHint')} busy={busy === `sync:${f.id}`} disabled={busy !== null} icon={<RefreshCw size={14} aria-hidden />} onClick={() => void sync(f)} data-testid="folder-sync">
                      {t('knowledge.folders.sync')}
                    </Button>
                    <Button size="sm" variant="danger-ghost" icon={<Trash2 size={14} aria-hidden />} onClick={() => setRemoving(f)}>
                      {t('knowledge.folders.remove')}
                    </Button>
                  </div>
                </div>
                {w && (
                  <div className="border-line mt-3 border-t pt-3">
                    <Switch checked={w.watch} disabled={busy !== null} onChange={(watch) => void patch(f, { watch })} label={t('knowledge.folders.watch')} description={t('knowledge.folders.watchHint')} data-testid="folder-watch" />
                    <details className="mt-2">
                      <summary className="text-fg-muted cursor-pointer text-sm">
                        {t('knowledge.folders.exclude')} ({(w.exclude ?? []).length})
                      </summary>
                      <p className="text-fg-muted mt-1 text-xs">{t('knowledge.folders.excludeHint')}</p>
                      <Textarea className="mt-1 font-mono text-sm" rows={3} value={ruleText} aria-label={t('knowledge.folders.exclude')} onChange={(e) => setRules((prev) => ({ ...prev, [f.id]: e.target.value }))} data-testid="folder-exclude" />
                      <Button
                        size="sm"
                        className="mt-1"
                        disabled={busy !== null}
                        onClick={() =>
                          void patch(
                            f,
                            {
                              exclude: ruleText
                                .split('\n')
                                .map((line) => line.trim())
                                .filter(Boolean),
                            },
                            t('knowledge.folders.rulesSaved'),
                          )
                        }
                      >
                        {t('knowledge.folders.saveRules')}
                      </Button>
                    </details>
                  </div>
                )}
              </li>
            );
          })}
        </ul>

        <form
          className="mt-3 flex flex-wrap gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (path.trim()) void add();
          }}
        >
          <Input className="min-w-0 flex-1 basis-56 font-mono text-sm" value={path} onChange={(e) => setPath(e.target.value)} placeholder={t('knowledge.folders.pathPlaceholder')} aria-label={t('knowledge.folders.pathLabel')} data-testid="folder-path" />
          {canChoose && (
            <Button
              icon={<FolderOpen size={15} aria-hidden />}
              onClick={() => {
                void desktop()
                  ?.chooseFolder({ title: t('knowledge.folders.choose') })
                  .then((chosen) => {
                    if (chosen) setPath(chosen);
                  });
              }}
            >
              {t('knowledge.folders.choose')}
            </Button>
          )}
          <Button type="submit" busy={busy === 'add'} disabled={busy !== null || !path.trim()} data-testid="folder-add">
            {t('knowledge.folders.add')}
          </Button>
        </form>
      </div>

      <Dialog
        open={removing !== null}
        onOpenChange={(open) => !open && setRemoving(null)}
        title={t('knowledge.folders.removeTitle')}
        description={removing ? t('knowledge.folders.removeBody', { path: removing.rootPath }) : undefined}
        size="sm"
        footer={
          removing && (
            <>
              <Button variant="ghost" onClick={() => setRemoving(null)}>
                {t('common.cancel')}
              </Button>
              <Button onClick={() => void remove(removing, 'keep')}>{t('knowledge.folders.keepDocs')}</Button>
              <Button variant="danger" onClick={() => void remove(removing, 'remove')}>
                {t('knowledge.folders.removeDocs')}
              </Button>
            </>
          )
        }
      />
    </details>
  );
}
