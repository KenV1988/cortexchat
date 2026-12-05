'use client';

import { DatabaseBackup, MoreHorizontal, RotateCcw, ShieldCheck, Trash2 } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { api } from '../../lib/client/api';
import { desktop } from '../../lib/client/desktop';
import type { MessageKey } from '../../lib/i18n';
import { useI18n } from '../../lib/i18n/client';
import { Badge, Button, Card, ConfirmDialog, Dialog, ErrorNotice, Field, IconButton, Input, Menu, MenuItem, MenuSeparator, Notice, Rows, Skeleton, Spinner, Switch, useToast } from '../ui';

interface Counts {
  conversations: number;
  messages: number;
  memories: number;
  projects: number;
  documents: number;
  artifacts: number;
}
interface BackupSummary {
  id: string;
  readable: boolean;
  kind?: 'manual' | 'scheduled' | 'pre-restore';
  createdAt?: string | number;
  counts?: Counts;
  totalBytes?: number;
}
interface BackupSettings {
  scheduleEnabled: boolean;
  intervalHours: number;
  keepCount: number;
  keepDays: number;
  directory: string | null;
}
interface Overview {
  usingDefaultDirectory: boolean;
  backups: BackupSummary[];
  running: boolean;
  settings: BackupSettings;
  pendingRestore: { backupId: string; stagedAt: string | number } | null;
  lastRestore: { outcome: 'restored' | 'rolled_back' | 'cancelled'; at: string | number } | null;
  lastScheduledError: string | null;
}
interface Preview {
  id: string;
  createdAt: string | number;
  backup: Counts;
  current: Counts;
  schema: { compatibility: 'same' | 'older_will_be_upgraded' | 'newer_refused' };
  verification: { ok: boolean; problems: string[] };
  restorable: boolean;
  confirm?: string;
}
interface Verification {
  ok: boolean;
  problems: string[];
  filesChecked: number;
}

const COUNT_ROWS: Array<keyof Counts> = ['conversations', 'messages', 'memories', 'projects', 'documents', 'artifacts'];

/** Backups: make one, check one, restore one (carried out at the next start), delete one, and the schedule. */
export function BackupPanel() {
  const { t, fmt } = useI18n();
  const toast = useToast();
  const [data, setData] = useState<Overview | null>(null);
  const [failure, setFailure] = useState<unknown>();
  const [creating, setCreating] = useState(false);
  const [checking, setChecking] = useState<string | null>(null);
  const [checked, setChecked] = useState<Record<string, Verification>>({});
  const [deleting, setDeleting] = useState<BackupSummary | null>(null);
  const [restoring, setRestoring] = useState<BackupSummary | null>(null);
  const [actionError, setActionError] = useState<unknown>();

  const load = useCallback(async () => {
    try {
      setData(await api<Overview>('/api/backup'));
      setFailure(undefined);
    } catch (error) {
      setFailure(error);
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  const dateOf = (b: { createdAt?: string | number }) => (b.createdAt !== undefined ? fmt.date(b.createdAt, 'datetime') : '—');

  const create = async () => {
    setCreating(true);
    setActionError(undefined);
    try {
      await api('/api/backup', { method: 'POST', body: {} });
      toast({ tone: 'success', message: t('backup.created') });
      await load();
    } catch (error) {
      setActionError(error);
    } finally {
      setCreating(false);
    }
  };

  const verify = async (backup: BackupSummary) => {
    setChecking(backup.id);
    try {
      const result = await api<Verification>(`/api/backup/${encodeURIComponent(backup.id)}/verify`, { method: 'POST', body: {} });
      setChecked((prev) => ({ ...prev, [backup.id]: result }));
    } catch (error) {
      setActionError(error);
    } finally {
      setChecking(null);
    }
  };

  const remove = async () => {
    if (!deleting) return;
    try {
      await api(`/api/backup/${encodeURIComponent(deleting.id)}`, { method: 'DELETE' });
      toast({ message: t('backup.deleted') });
      setDeleting(null);
      await load();
    } catch (error) {
      setDeleting(null);
      setActionError(error);
    }
  };

  const cancelRestore = async () => {
    try {
      await api('/api/backup/restore', { method: 'DELETE' });
      toast({ message: t('backup.pending.cancelled') });
      await load();
    } catch (error) {
      setActionError(error);
    }
  };

  if (failure !== undefined) return <ErrorNotice error={failure} onRetry={() => void load()} />;
  if (!data) return <Skeleton className="h-40 w-full" />;

  const pendingBackup = data.pendingRestore ? data.backups.find((b) => b.id === data.pendingRestore!.backupId) : undefined;
  const bridge = desktop();

  return (
    <Card data-testid="backup-panel">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 max-w-xl">
          <h3 className="text-fg text-base font-semibold">{t('backup.title')}</h3>
          <p className="text-fg-muted mt-1 text-sm">{t('backup.intro')}</p>
        </div>
        <Button variant="primary" busy={creating || data.running} icon={<DatabaseBackup size={16} aria-hidden />} onClick={() => void create()} data-testid="backup-create">
          {creating || data.running ? t('backup.creating') : t('backup.create')}
        </Button>
      </div>

      {actionError !== undefined && <ErrorNotice error={actionError} className="mt-3" />}

      {data.pendingRestore && (
        <Notice
          tone="warning"
          className="mt-3"
          title={t('backup.pending.title')}
          data-testid="backup-pending"
          actions={
            <>
              {bridge && (
                <Button size="sm" variant="primary" onClick={() => void bridge.restartBackend().then(() => window.location.reload())}>
                  {t('backup.pending.restartNow')}
                </Button>
              )}
              <Button size="sm" onClick={() => void cancelRestore()}>
                {t('backup.pending.cancel')}
              </Button>
            </>
          }
        >
          {t('backup.pending.body', { date: pendingBackup ? dateOf(pendingBackup) : fmt.date(data.pendingRestore.stagedAt, 'datetime') })}
        </Notice>
      )}
      {!data.pendingRestore && data.lastRestore && (
        <Notice tone={data.lastRestore.outcome === 'restored' ? 'success' : data.lastRestore.outcome === 'rolled_back' ? 'warning' : 'info'} className="mt-3">
          {t(`backup.last.${data.lastRestore.outcome}` as MessageKey, { date: fmt.date(data.lastRestore.at, 'datetime') })}
        </Notice>
      )}

      <h4 className="text-fg mt-5 text-sm font-semibold">{t('backup.history')}</h4>
      {data.backups.length === 0 ? (
        <p className="text-fg-muted mt-1 text-sm">{t('backup.none')}</p>
      ) : (
        <ul className="divide-line mt-1 divide-y" data-testid="backup-list">
          {data.backups.map((backup) => {
            const result = checked[backup.id];
            return (
              <li key={backup.id} className="flex items-start justify-between gap-3 py-2.5" data-testid="backup-row">
                <div className="min-w-0">
                  <p className="text-fg flex flex-wrap items-center gap-2 text-base">
                    {dateOf(backup)}
                    {backup.readable && backup.kind ? <Badge>{t(`backup.kind.${backup.kind}` as MessageKey)}</Badge> : <Badge tone="danger">{t('backup.unreadable')}</Badge>}
                    {backup.totalBytes !== undefined && <span className="text-fg-muted text-sm">{fmt.bytes(backup.totalBytes)}</span>}
                  </p>
                  {backup.counts && <p className="text-fg-muted text-sm">{t('backup.contents', { conversations: backup.counts.conversations, memories: backup.counts.memories, documents: backup.counts.documents, artifacts: backup.counts.artifacts })}</p>}
                  {checking === backup.id && (
                    <p className="text-fg-muted flex items-center gap-1.5 text-sm" role="status">
                      <Spinner size={12} /> {t('backup.preview.loading')}
                    </p>
                  )}
                  {result && checking !== backup.id && (
                    <p role="status" className={`flex items-center gap-1.5 text-sm ${result.ok ? 'text-success' : 'text-danger'}`} data-testid="backup-verify-result">
                      {result.ok && <ShieldCheck size={14} aria-hidden />}
                      {result.ok ? t('backup.verifyOk', { count: result.filesChecked }) : t('backup.verifyBad', { problems: result.problems.join('; ') })}
                    </p>
                  )}
                </div>
                <Menu
                  align="end"
                  trigger={
                    <IconButton label={t('backup.actionsFor', { date: dateOf(backup) })} size="sm" data-testid="backup-menu">
                      <MoreHorizontal size={16} aria-hidden />
                    </IconButton>
                  }
                >
                  <MenuItem icon={<ShieldCheck size={14} aria-hidden />} disabled={!backup.readable} onSelect={() => void verify(backup)} data-testid="backup-verify">
                    {t('backup.verify')}
                  </MenuItem>
                  <MenuItem icon={<RotateCcw size={14} aria-hidden />} disabled={!backup.readable || data.pendingRestore !== null} onSelect={() => setRestoring(backup)} data-testid="backup-restore">
                    {t('backup.restore')}
                  </MenuItem>
                  <MenuSeparator />
                  <MenuItem danger icon={<Trash2 size={14} aria-hidden />} onSelect={() => setDeleting(backup)}>
                    {t('backup.delete')}
                  </MenuItem>
                </Menu>
              </li>
            );
          })}
        </ul>
      )}

      <Schedule data={data} onSaved={load} />

      <ConfirmDialog
        open={deleting !== null}
        onOpenChange={(open) => !open && setDeleting(null)}
        title={t('backup.deleteTitle')}
        description={deleting ? t('backup.deleteBody', { date: dateOf(deleting) }) : undefined}
        confirmLabel={t('common.delete')}
        variant="danger"
        onConfirm={() => void remove()}
      />
      {restoring && (
        <RestoreDialog
          backup={restoring}
          date={dateOf(restoring)}
          onClose={(staged) => {
            setRestoring(null);
            if (staged) void load();
          }}
        />
      )}
    </Card>
  );
}

function RestoreDialog({ backup, date, onClose }: { backup: BackupSummary; date: string; onClose: (staged: boolean) => void }) {
  const { t, fmt } = useI18n();
  const [preview, setPreview] = useState<Preview | null>(null);
  const [failure, setFailure] = useState<unknown>();
  const [typed, setTyped] = useState('');
  const [busy, setBusy] = useState(false);
  const word = t('backup.preview.word');

  useEffect(() => {
    let live = true;
    api<Preview>(`/api/backup/${encodeURIComponent(backup.id)}/preview`)
      .then((value) => live && setPreview(value))
      .catch((error: unknown) => live && setFailure(error));
    return () => {
      live = false;
    };
  }, [backup.id]);

  const stage = async () => {
    if (!preview?.confirm) return;
    setBusy(true);
    setFailure(undefined);
    try {
      await api('/api/backup/restore', { method: 'POST', body: { id: backup.id, confirm: preview.confirm } });
      onClose(true);
    } catch (error) {
      setFailure(error);
      setBusy(false);
    }
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => !open && onClose(false)}
      title={t('backup.preview.title', { date })}
      size="md"
      data-testid="restore-dialog"
      footer={
        <>
          <Button variant="ghost" onClick={() => onClose(false)}>
            {t('common.cancel')}
          </Button>
          <Button variant="danger" busy={busy} disabled={!preview?.restorable || typed.trim() !== word} onClick={() => void stage()} data-testid="restore-confirm">
            {t('backup.preview.confirm')}
          </Button>
        </>
      }
    >
      {!preview && failure === undefined && (
        <p className="text-fg-muted flex items-center gap-2 text-sm" role="status">
          <Spinner size={14} /> {t('backup.preview.loading')}
        </p>
      )}
      {failure !== undefined && <ErrorNotice error={failure} />}
      {preview && (
        <div className="flex flex-col gap-3">
          <table className="w-full text-sm">
            <thead>
              <tr className="text-fg-muted text-left">
                <th className="py-1 font-medium">{t('backup.preview.what')}</th>
                <th className="py-1 text-right font-medium">{t('backup.preview.inBackup')}</th>
                <th className="py-1 text-right font-medium">{t('backup.preview.now')}</th>
              </tr>
            </thead>
            <tbody className="divide-line divide-y">
              {COUNT_ROWS.map((row) => (
                <tr key={row}>
                  <td className="py-1">{t(`backup.preview.rows.${row}` as MessageKey)}</td>
                  <td className="py-1 text-right tabular-nums">{fmt.number(preview.backup[row])}</td>
                  <td className="py-1 text-right tabular-nums">{fmt.number(preview.current[row])}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {preview.schema.compatibility === 'newer_refused' && <Notice tone="danger">{t('backup.preview.newer')}</Notice>}
          {!preview.verification.ok && <Notice tone="danger">{t('backup.preview.damaged', { problems: preview.verification.problems.join('; ') })}</Notice>}
          {preview.restorable && (
            <>
              {preview.schema.compatibility === 'older_will_be_upgraded' && <Notice>{t('backup.preview.older')}</Notice>}
              <Notice tone="warning">
                {t('backup.preview.replaces')} {t('backup.preview.restart')}
              </Notice>
              <Field label={t('backup.preview.typeToConfirm', { word })}>{(ids) => <Input {...ids} value={typed} autoComplete="off" onChange={(event) => setTyped(event.target.value)} data-testid="restore-word" />}</Field>
            </>
          )}
        </div>
      )}
    </Dialog>
  );
}

function Schedule({ data, onSaved }: { data: Overview; onSaved: () => Promise<void> }) {
  const { t } = useI18n();
  const toast = useToast();
  const [form, setForm] = useState({ intervalHours: String(data.settings.intervalHours), keepCount: String(data.settings.keepCount), keepDays: String(data.settings.keepDays), directory: data.settings.directory ?? '' });
  const [invalid, setInvalid] = useState(false);
  const [failure, setFailure] = useState<unknown>();
  const [busy, setBusy] = useState(false);
  const bridge = desktop();

  const put = async (patch: Partial<BackupSettings>) => {
    setBusy(true);
    setFailure(undefined);
    try {
      await api('/api/backup/settings', { method: 'PUT', body: patch });
      toast({ tone: 'success', message: t('settings.saved'), duration: 2500 });
      await onSaved();
    } catch (error) {
      setFailure(error);
    } finally {
      setBusy(false);
    }
  };

  const save = () => {
    const interval = Number(form.intervalHours);
    const count = Number(form.keepCount);
    const days = Number(form.keepDays);
    const ok = Number.isInteger(interval) && interval >= 1 && interval <= 2160 && Number.isInteger(count) && count >= 0 && count <= 365 && Number.isInteger(days) && days >= 0 && days <= 3650;
    setInvalid(!ok);
    if (ok) void put({ intervalHours: interval, keepCount: count, keepDays: days, directory: form.directory.trim() || null });
  };

  const field = (key: 'intervalHours' | 'keepCount' | 'keepDays', label: string, unit: string) => (
    <div className="flex flex-wrap items-center gap-2">
      <label htmlFor={`backup-${key}`} className="text-fg text-base">
        {label}
      </label>
      <Input id={`backup-${key}`} type="number" inputMode="numeric" className="w-24" value={form[key]} onChange={(event) => setForm((f) => ({ ...f, [key]: event.target.value }))} />
      <span className="text-fg-muted text-sm">{unit}</span>
    </div>
  );

  return (
    <div className="border-line mt-5 border-t pt-4">
      <h4 className="text-fg text-sm font-semibold">{t('backup.schedule.title')}</h4>
      <Rows className="mt-2">
        <Switch checked={data.settings.scheduleEnabled} disabled={busy} onChange={(scheduleEnabled) => void put({ scheduleEnabled })} label={t('backup.schedule.enable')} description={t('backup.schedule.enableHint')} data-testid="backup-schedule" />
        <div className="flex flex-col gap-3">
          {field('intervalHours', t('backup.schedule.interval'), t('backup.schedule.hours'))}
          {field('keepCount', t('backup.schedule.keepCount'), t('backup.schedule.keepCountUnit'))}
          {field('keepDays', t('backup.schedule.keepDays'), t('backup.schedule.keepDaysUnit'))}
          <p className="text-fg-muted text-sm">{t('backup.schedule.keepNote')}</p>
          <Field label={t('backup.folder')} hint={`${t('backup.folderHint')} ${t('backup.folderDefault')}`}>
            {(ids) => (
              <div className="flex gap-2">
                <Input {...ids} value={form.directory} spellCheck={false} onChange={(event) => setForm((f) => ({ ...f, directory: event.target.value }))} className="font-mono" />
                {bridge && (
                  <Button
                    onClick={() =>
                      void bridge.chooseFolder({ title: t('backup.folder') }).then((chosen) => {
                        if (chosen) setForm((f) => ({ ...f, directory: chosen }));
                      })
                    }
                  >
                    {t('backup.choose')}
                  </Button>
                )}
              </div>
            )}
          </Field>
          {invalid && (
            <p role="alert" className="text-danger text-sm">
              {t('backup.schedule.invalid')}
            </p>
          )}
          {failure !== undefined && <ErrorNotice error={failure} />}
          {data.lastScheduledError && <Notice tone="warning">{t('backup.schedule.lastError', { error: data.lastScheduledError })}</Notice>}
          <div>
            <Button busy={busy} onClick={save}>
              {t('backup.schedule.save')}
            </Button>
          </div>
        </div>
      </Rows>
    </div>
  );
}
