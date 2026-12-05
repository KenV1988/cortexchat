'use client';

import { useRef, useState } from 'react';
import { pullModel, type ModelRow, type PullEvent } from '../../lib/client/api';
import { useI18n } from '../../lib/i18n/client';
import { Button, Checkbox, Notice } from '../ui';

interface Props {
  /** Name as Ollama knows it. */
  model: string;
  /** Catalog entry, when there is one: gives size and memory fit before anything is downloaded. */
  row?: ModelRow;
  source: string;
  freeDiskMb?: number;
  onDone: () => void;
  onCancel: () => void;
}

const MB = 1024 * 1024;

/**
 * Asks before downloading, showing size, disk space and whether the model
 * fits this computer; then shows progress. Nothing is downloaded until the
 * person presses Download.
 */
export function ModelDownload({ model, row, source, freeDiskMb, onDone, onCancel }: Props) {
  const { t, fmt } = useI18n();
  const [phase, setPhase] = useState<'confirm' | 'running' | 'error'>('confirm');
  const [progress, setProgress] = useState<{ status: string; percent: number; completedBytes: number; totalBytes: number } | undefined>();
  const [error, setError] = useState<string | undefined>();
  const [accepted, setAccepted] = useState(false);
  const abortRef = useRef<AbortController | null>(null);

  const tooLarge = row?.fit?.fit === 'no';
  const unknown = !row;
  const needsExtraConsent = tooLarge || unknown;

  async function start() {
    const controller = new AbortController();
    abortRef.current = controller;
    setPhase('running');
    setError(undefined);
    const outcome = await pullModel({
      model,
      ...(unknown ? { allowUncatalogued: true } : {}),
      ...(tooLarge ? { acknowledgeTooLarge: true } : {}),
      signal: controller.signal,
      onEvent: (event: PullEvent) => {
        if (event.type === 'progress') setProgress(event);
      },
    });
    abortRef.current = null;
    if (outcome.kind === 'done') onDone();
    else if (outcome.kind === 'stopped') onCancel();
    else {
      setError(outcome.message);
      setPhase('error');
    }
  }

  const need = row?.fit ? fmt.bytes(row.fit.requiredMb * MB) : '';

  return (
    <div className="border-line bg-surface-2 mt-3 rounded-lg border p-3 text-sm" role="group" aria-label={t('onboarding.pull.title', { model })} data-testid="model-download">
      <p className="text-fg text-base font-medium">{t('onboarding.pull.title', { model })}</p>
      <ul className="text-fg-muted mt-1 flex flex-col gap-0.5">
        <li>{t('onboarding.pull.source', { source })}</li>
        <li>{row?.sizeBytes ? t('onboarding.pull.size', { size: fmt.bytes(row.sizeBytes) }) : t('onboarding.pull.sizeUnknown')}</li>
        {freeDiskMb !== undefined && <li>{t('onboarding.pull.disk', { size: fmt.bytes(freeDiskMb * MB) })}</li>}
        {row?.fit && (
          <li className={tooLarge ? 'text-danger' : row.fit.fit === 'tight' ? 'text-warning' : undefined}>
            {tooLarge ? t('onboarding.pull.memoryNo', { size: need }) : row.fit.fit === 'tight' ? t('onboarding.pull.memoryTight', { size: need }) : t('onboarding.pull.memoryOk', { size: need })}
          </li>
        )}
      </ul>
      {unknown && (
        <Notice tone="warning" className="mt-2">
          {t('onboarding.pull.unknown')}
        </Notice>
      )}

      {phase === 'confirm' && (
        <div className="mt-3 flex flex-wrap items-center gap-3">
          {needsExtraConsent && (
            <label className="text-fg flex items-center gap-2">
              <Checkbox checked={accepted} onChange={(event) => setAccepted(event.target.checked)} /> {t('onboarding.pull.accept')}
            </label>
          )}
          <Button variant="primary" onClick={() => void start()} disabled={needsExtraConsent && !accepted} data-testid="model-download-start">
            {t('onboarding.pull.start')}
          </Button>
          <Button onClick={onCancel}>{t('common.cancel')}</Button>
        </div>
      )}

      {phase === 'running' && (
        <div className="mt-3">
          <div className="bg-surface-3 h-2 w-full overflow-hidden rounded-full" role="progressbar" aria-label={t('onboarding.pull.title', { model })} aria-valuenow={progress?.percent ?? 0} aria-valuemin={0} aria-valuemax={100}>
            <div className="bg-accent h-full" style={{ width: `${progress?.percent ?? 0}%` }} />
          </div>
          <div className="mt-2 flex items-center justify-between gap-3">
            <span className="text-fg-muted tabular-nums">
              {progress ? `${fmt.percent(progress.percent / 100)}${progress.totalBytes ? ` · ${t('onboarding.pull.progress', { done: fmt.bytes(progress.completedBytes), total: fmt.bytes(progress.totalBytes) })}` : ''}` : t('onboarding.pull.starting')}
            </span>
            <Button size="sm" onClick={() => abortRef.current?.abort()}>
              {t('onboarding.pull.stop')}
            </Button>
          </div>
        </div>
      )}

      {phase === 'error' && (
        <div className="mt-3">
          <Notice tone="danger" title={t('onboarding.pull.failed')}>
            {error && <span lang="en">{error}</span>}
          </Notice>
          <div className="mt-2 flex gap-2">
            <Button size="sm" onClick={() => void start()}>
              {t('onboarding.pull.retry')}
            </Button>
            <Button size="sm" variant="ghost" onClick={onCancel}>
              {t('common.close')}
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
