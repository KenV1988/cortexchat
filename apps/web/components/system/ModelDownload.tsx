'use client';

import { useRef, useState } from 'react';
import { formatBytes, formatGb, pullModel, type ModelRow, type PullEvent } from '../../lib/client/api';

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

/**
 * Asks before downloading, showing size, disk space and whether the model
 * fits this computer; then shows progress. Nothing is downloaded until the
 * person presses Download.
 */
export function ModelDownload({ model, row, source, freeDiskMb, onDone, onCancel }: Props) {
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

  return (
    <div className="mt-2 rounded-md border border-[var(--border)] bg-[var(--bg-subtle)] p-3 text-xs" role="dialog" aria-label={`Download ${model}`}>
      <p className="font-medium">Download {model}?</p>
      <ul className="mt-1 space-y-0.5 text-[var(--text-muted)]">
        <li>Source: {source}.</li>
        <li>Download size: {row?.sizeBytes ? `about ${formatBytes(row.sizeBytes)} (catalog figure)` : 'unknown until the download starts'}.</li>
        {freeDiskMb !== undefined && <li>Free disk space: {formatGb(freeDiskMb)}.</li>}
        {row?.fit && (
          <li className={tooLarge ? 'text-red-500' : row.fit.fit === 'tight' ? 'text-amber-600' : ''}>
            Memory needed: about {formatGb(row.fit.requiredMb)} ({row.footprint?.basis ?? 'estimated'}) —{' '}
            {tooLarge ? 'more than this computer can spare. It will not be loaded unless memory is freed.' : row.fit.fit === 'tight' ? 'close to the limit; it will run with a small context window.' : `fits (${row.fit.placement === 'cpu' ? 'on the CPU' : row.fit.placement === 'gpu' ? 'on the graphics card' : 'split between graphics card and CPU'}).`}
          </li>
        )}
        {unknown && <li className="text-amber-600">This model is not in the cortexchat catalog, so its size and memory needs are not known in advance.</li>}
      </ul>

      {phase === 'confirm' && (
        <div className="mt-2 flex flex-wrap items-center gap-3">
          {needsExtraConsent && (
            <label className="flex items-center gap-1">
              <input type="checkbox" checked={accepted} onChange={(e) => setAccepted(e.target.checked)} /> I understand, download it anyway
            </label>
          )}
          <button onClick={() => void start()} disabled={needsExtraConsent && !accepted} className="rounded-md bg-[var(--accent)] px-3 py-1 text-white disabled:opacity-50">
            Download
          </button>
          <button onClick={onCancel} className="rounded-md border border-[var(--border)] px-3 py-1">
            Cancel
          </button>
        </div>
      )}

      {phase === 'running' && (
        <div className="mt-2">
          <div className="h-2 w-full overflow-hidden rounded bg-[var(--border)]" role="progressbar" aria-valuenow={progress?.percent ?? 0} aria-valuemin={0} aria-valuemax={100}>
            <div className="h-full bg-[var(--accent)]" style={{ width: `${progress?.percent ?? 0}%` }} />
          </div>
          <div className="mt-1 flex items-center justify-between">
            <span>
              {progress ? `${progress.status} · ${progress.percent}%${progress.totalBytes ? ` · ${formatBytes(progress.completedBytes)} of ${formatBytes(progress.totalBytes)}` : ''}` : 'Starting…'}
            </span>
            <button onClick={() => abortRef.current?.abort()} className="rounded-md border border-[var(--border)] px-2 py-0.5">
              Stop
            </button>
          </div>
        </div>
      )}

      {phase === 'error' && (
        <div className="mt-2">
          <p className="text-red-500" role="alert">{error}</p>
          <div className="mt-1 flex gap-2">
            <button onClick={() => void start()} className="rounded-md border border-[var(--border)] px-2 py-0.5">Try again</button>
            <button onClick={onCancel} className="rounded-md border border-[var(--border)] px-2 py-0.5">Close</button>
          </div>
        </div>
      )}
    </div>
  );
}
