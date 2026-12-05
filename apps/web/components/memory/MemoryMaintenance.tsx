'use client';

import { Ban, Download, RefreshCw, RotateCcw, Search, Upload, Wand2 } from 'lucide-react';
import { useCallback, useState, type ReactNode } from 'react';
import { api } from '../../lib/client/api';
import type { MemoryStatus } from '../../lib/client/memoryTypes';
import type { MessageKey } from '../../lib/i18n';
import { useI18n } from '../../lib/i18n/client';
import { Badge, Button, Card, ConfirmDialog, Skeleton, Spinner, useToast } from '../ui';

interface ImportReport {
  imported: number;
  duplicates: number;
  skipped: { secret: number; instruction_like: number; suppressed: number };
  projectsCreated: number;
  relations: number;
}

const MAX_IMPORT_BYTES = 30 * 1024 * 1024;

/** Reads a memory export and sends it to `POST /api/memory/import`; the outcome is reported as a toast. */
export function useMemoryImport(onDone: () => void) {
  const { t } = useI18n();
  const toast = useToast();
  return useCallback(
    async (file: File) => {
      try {
        if (file.size > MAX_IMPORT_BYTES) throw new Error(t('memory.maintenance.tooLarge'));
        let data: unknown;
        try {
          data = JSON.parse(await file.text());
        } catch {
          throw new Error(t('memory.maintenance.invalidJson'));
        }
        const r = await api<ImportReport>('/api/memory/import', { method: 'POST', body: data });
        const refused = r.skipped.secret + r.skipped.instruction_like + r.skipped.suppressed;
        const parts = [t('memory.maintenance.imported', { count: r.imported })];
        if (r.duplicates) parts.push(t('memory.maintenance.duplicates', { count: r.duplicates }));
        if (r.projectsCreated)
          parts.push(t('memory.maintenance.projectsCreated', { count: r.projectsCreated }));
        if (refused)
          parts.push(
            t('memory.maintenance.refused', {
              count: refused,
              secret: r.skipped.secret,
              instruction: r.skipped.instruction_like,
              suppressed: r.skipped.suppressed,
            }),
          );
        toast({ tone: 'success', message: parts.join(' '), duration: 10_000 });
      } catch (e) {
        toast({ tone: 'danger', message: e instanceof Error ? e.message : String(e) });
      }
      onDone();
    },
    [onDone, t, toast],
  );
}

function Block({
  icon,
  title,
  children,
  actions,
  testId,
}: {
  icon: ReactNode;
  title: ReactNode;
  children: ReactNode;
  actions?: ReactNode;
  testId?: string;
}) {
  return (
    <Card as="section" className="flex flex-col gap-3" data-testid={testId}>
      <h2 className="text-fg text-md flex items-center gap-2 font-semibold">
        <span className="text-fg-muted">{icon}</span>
        {title}
      </h2>
      <div className="text-fg-muted flex flex-col gap-1.5 text-sm">{children}</div>
      {actions && <div className="flex flex-wrap gap-2">{actions}</div>}
    </Card>
  );
}

/** Index, background jobs, export/import and the "never learn again" list — counts only, no memory text. */
export function MemoryMaintenance({
  status,
  readOnly,
  run,
  onImport,
}: {
  status: MemoryStatus | undefined;
  readOnly: boolean;
  run: (action: () => Promise<string | undefined>) => Promise<void>;
  onImport: () => void;
}) {
  const { t, fmt } = useI18n();
  const [clearing, setClearing] = useState(false);
  const [busy, setBusy] = useState<string | undefined>();
  if (!status) return <Skeleton className="h-64 w-full" />;

  const act = async (id: string, action: () => Promise<string | undefined>) => {
    setBusy(id);
    await run(action);
    setBusy(undefined);
  };
  const { index, maintenance } = status;
  const jobLabel = (type: string, fallback: string) => {
    const key = `memory.maintenance.jobs.${type}` as MessageKey;
    const text = t(key);
    return text === key ? fallback : text;
  };
  const anyFailed = maintenance.jobs.some((j) => j.failed > 0);

  return (
    <div className="grid gap-4 lg:grid-cols-2" data-testid="memory-maintenance">
      <Block
        icon={<Search size={16} aria-hidden />}
        title={t('memory.maintenance.indexTitle')}
        testId="memory-index"
        actions={
          <Button
            icon={<RefreshCw size={15} aria-hidden />}
            busy={busy === 'index'}
            onClick={() =>
              void act('index', async () => {
                await api('/api/memory/index', { method: 'POST', body: {} });
                return t('memory.maintenance.indexQueued');
              })
            }
          >
            {t('memory.actions.rebuild')}
          </Button>
        }
      >
        <p className="text-fg">
          {index.embeddingModel
            ? t('memory.maintenance.indexOn', {
                indexed: fmt.number(index.indexed),
                total: fmt.number(index.total),
                model: index.embeddingModel,
              })
            : t('memory.maintenance.indexOff')}{' '}
          {index.embeddingModel &&
            index.pending > 0 &&
            t('memory.maintenance.indexPending', { count: index.pending })}{' '}
          {index.embeddingModel &&
            index.failed > 0 &&
            t('memory.maintenance.indexFailed', { count: index.failed })}
        </p>
        {!index.embeddingModel && index.backend && (
          <p className="font-mono text-xs break-words">{index.backend}</p>
        )}
        <p>{t('memory.maintenance.keywordAlways')}</p>
        <p>{t('memory.maintenance.rebuildHint')}</p>
      </Block>

      <Block
        icon={<Wand2 size={16} aria-hidden />}
        title={t('memory.maintenance.jobsTitle')}
        testId="memory-jobs"
        actions={
          <>
            <Button
              icon={<Wand2 size={15} aria-hidden />}
              busy={busy === 'tidy'}
              disabled={status.settings.mode === 'disabled'}
              onClick={() =>
                void act('tidy', async () => {
                  await api('/api/memory/status', {
                    method: 'POST',
                    body: { action: 'consolidate' },
                  });
                  return t('memory.maintenance.tidyQueued');
                })
              }
            >
              {t('memory.actions.tidy')}
            </Button>
            {anyFailed && (
              <Button
                icon={<RotateCcw size={15} aria-hidden />}
                busy={busy === 'retry'}
                onClick={() =>
                  void act('retry', async () => {
                    await api('/api/memory/status', {
                      method: 'POST',
                      body: { action: 'retry_failed' },
                    });
                    return t('memory.maintenance.retried');
                  })
                }
              >
                {t('memory.actions.retry')}
              </Button>
            )}
          </>
        }
      >
        {maintenance.paused && <p className="text-fg">{t('memory.maintenance.jobsPaused')}</p>}
        <ul className="divide-line flex flex-col divide-y">
          {maintenance.jobs.map((j) => (
            <li key={j.type} className="flex flex-col gap-1 py-2 first:pt-0 last:pb-0">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-fg">{jobLabel(j.type, j.label)}</span>
                {j.running > 0 ? (
                  <Badge tone="info" icon={<Spinner size={11} />}>
                    {t('memory.maintenance.running')}
                  </Badge>
                ) : j.pending > 0 ? (
                  <Badge>
                    {t('memory.maintenance.waiting', { count: j.pending })}
                    {j.nextRunAt && j.nextRunAt > Date.now() + 60_000
                      ? ` · ${t('memory.maintenance.nextRun', { time: fmt.date(j.nextRunAt, 'time') })}`
                      : ''}
                  </Badge>
                ) : j.failed === 0 ? (
                  <span className="text-xs">{t('memory.maintenance.jobsIdle')}</span>
                ) : null}
              </div>
              {j.failed > 0 && (
                <p role="alert" className="text-danger text-xs">
                  {t('memory.maintenance.failed', { count: j.failed })}
                  {j.lastError && (
                    <span className="text-fg-muted mt-0.5 block font-mono break-words">
                      {j.lastError}
                    </span>
                  )}
                </p>
              )}
            </li>
          ))}
        </ul>
        <p>{t('memory.maintenance.tidyHint')}</p>
      </Block>

      <Block
        icon={<Download size={16} aria-hidden />}
        title={t('memory.maintenance.portTitle')}
        testId="memory-port"
        actions={
          <>
            <a
              href="/api/memory/export"
              download
              className="border-line-strong bg-surface text-fg hover:bg-surface-2 inline-flex h-control items-center gap-2 rounded-md border px-3.5 text-base font-medium"
            >
              <Download size={15} aria-hidden />
              {t('memory.actions.export')}
            </a>
            <Button icon={<Upload size={15} aria-hidden />} disabled={readOnly} onClick={onImport}>
              {t('memory.actions.import')}
            </Button>
          </>
        }
      >
        <p>{t('memory.maintenance.portHint')}</p>
      </Block>

      <Block
        icon={<Ban size={16} aria-hidden />}
        title={t('memory.maintenance.suppressTitle')}
        testId="memory-suppressions"
        actions={
          status.forgotten > 0 ? (
            <Button variant="danger-ghost" onClick={() => setClearing(true)}>
              {t('memory.maintenance.suppressClear')}
            </Button>
          ) : undefined
        }
      >
        <p className="text-fg">
          {t('memory.maintenance.suppressCount', { count: status.forgotten })}
        </p>
        <p>{t('memory.maintenance.suppressHint')}</p>
      </Block>

      <ConfirmDialog
        open={clearing}
        onOpenChange={setClearing}
        title={t('memory.maintenance.suppressConfirmTitle')}
        description={t('memory.maintenance.suppressConfirmBody')}
        confirmLabel={t('memory.maintenance.suppressClear')}
        variant="danger"
        busy={busy === 'clear'}
        onConfirm={() =>
          void act('clear', async () => {
            await api('/api/memory/suppressions', { method: 'DELETE' });
            setClearing(false);
            return t('memory.maintenance.suppressCleared');
          })
        }
      />
    </div>
  );
}
