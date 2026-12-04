'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { api, formatBytes, formatGb, type ModelRow, type ModelsInfo, type SettingsInfo, type SystemInfo, type TestResult } from '../../lib/client/api';
import { ModelDownload } from './ModelDownload';
import { useApi } from './useApi';

type Check = { state: 'idle' | 'running' | 'ok' | 'failed'; text?: string };

/**
 * First-run setup: shows what was detected, recommends a model for this
 * computer, downloads it only after approval, proves it answers with one
 * short real request, and saves the result. Every step can be skipped;
 * Settings has the detailed controls.
 */
export function SetupWizard() {
  const system = useApi<SystemInfo>('/api/system');
  const models = useApi<ModelsInfo>('/api/models');
  const [downloading, setDownloading] = useState<string | undefined>();
  const [check, setCheck] = useState<Check>({ state: 'idle' });
  const [chosen, setChosen] = useState<string | undefined>();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | undefined>();
  const router = useRouter();

  const s = system.data;
  const m = models.data;

  async function recheck() {
    await Promise.all([system.reload(true), models.reload(true)]);
  }

  async function verify(row: ModelRow) {
    setChosen(row.key);
    setCheck({ state: 'running', text: `Loading ${row.id} and asking it one short question…` });
    try {
      const t = await api<TestResult>('/api/models/test', { method: 'POST', body: { model: row.key } });
      if (t.ok) {
        const parts = [`answered in ${(t.totalMs / 1000).toFixed(1)} s`];
        if (t.tokensPerSecond !== undefined) parts.push(`${t.tokensPerSecond} tokens/s`);
        if (t.memoryMb !== undefined) parts.push(`${formatGb(t.memoryMb)} in memory${t.placement ? `, ${t.placement}` : ''}`);
        setCheck({ state: 'ok', text: `${row.id} works on this computer: ${parts.join(' · ')}.` });
      } else {
        setCheck({ state: 'failed', text: `${row.id} did not answer${t.kind ? ` (${t.kind.replace(/_/g, ' ')})` : ''}: ${t.error ?? 'no reply'}` });
      }
      await models.reload(true);
    } catch (err) {
      setCheck({ state: 'failed', text: err instanceof Error ? err.message : 'The test could not be run.' });
    }
  }

  async function finish() {
    setSaving(true);
    setError(undefined);
    try {
      await api<SettingsInfo>('/api/settings', { method: 'PUT', body: { setupCompleted: true } });
      router.push('/');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save.');
      setSaving(false);
    }
  }

  if (system.error || models.error) {
    return <p className="p-6 text-sm text-red-500">Setup could not read this computer’s state: {system.error ?? models.error}</p>;
  }
  if (!s || !m) return <p className="p-6 text-sm text-[var(--text-muted)]">Looking at this computer…</p>;

  const hw = s.hardware;
  const usable = m.models.filter((x) => x.installed && !x.hosted && x.available);
  const installedButUnusable = m.models.filter((x) => x.installed && !x.hosted && !x.available);
  const step = (n: number, title: string) => (
    <h2 className="text-sm font-medium">
      <span className="mr-2 inline-flex h-5 w-5 items-center justify-center rounded-full border border-[var(--border)] text-xs">{n}</span>
      {title}
    </h2>
  );

  return (
    <div className="mx-auto w-full max-w-3xl overflow-y-auto p-6 text-sm">
      <h1 className="text-xl font-semibold">Set up cortexchat for this computer</h1>
      <p className="mt-1 text-xs text-[var(--text-muted)]">Nothing is downloaded or changed without your approval. You can leave at any step.</p>

      <section className="mt-6">
        {step(1, 'What this computer has')}
        <ul className="mt-2 space-y-0.5 text-xs">
          <li>{hw.osName} {hw.osVersion} · {hw.cpu.model || 'processor unknown'} · {hw.cpu.logicalCores} threads</li>
          <li>{formatGb(hw.memory.totalMb)} memory, {formatGb(s.resources.availableMb)} free now</li>
          <li>
            {hw.gpus.length === 0
              ? 'No graphics card detected — models will run on the processor.'
              : hw.gpus.map((g) => `${g.name}${g.dedicatedMemoryMb ? ` (${formatGb(g.dedicatedMemoryMb)})` : ''}`).join(', ')}
          </li>
          <li className="text-[var(--text-muted)]">{hw.acceleration.note}</li>
          <li>
            Room for a model while keeping {formatGb(s.limits.reserveRamMb)} free for everything else: <strong>{formatGb(Math.max(0, s.resources.modelBudgetRamMb))}</strong>
            {s.resources.modelBudgetVramMb > 0 ? ` of memory, ${formatGb(s.resources.modelBudgetVramMb)} of video memory` : ''}
          </li>
          {hw.warnings.map((w, i) => (
            <li key={i} className="text-[var(--text-muted)]">Note: {w}</li>
          ))}
        </ul>
      </section>

      <section className="mt-6">
        {step(2, 'Ollama (runs the models)')}
        {s.runtimes.ollama.reachable ? (
          <p className="mt-2 text-xs text-[var(--accent)]">Ollama is running{s.runtimes.ollama.version ? ` (version ${s.runtimes.ollama.version})` : ''}.</p>
        ) : (
          <div className="mt-2 text-xs">
            <p className="text-red-500">{s.runtimes.ollama.problem ?? 'Ollama is not running, so no local model can answer yet.'}</p>
            <p className="mt-1">
              Install it from <span className="font-mono">ollama.com/download</span> (on Windows you can also run <span className="font-mono">winget install Ollama.Ollama</span>), start it, then check again.
              cortexchat does not install programs for you.
            </p>
            <button onClick={() => void recheck()} className="mt-2 rounded-md border border-[var(--border)] px-2 py-0.5">Check again</button>
          </div>
        )}
      </section>

      <section className="mt-6">
        {step(3, 'A model for this computer')}
        {usable.length > 0 && (
          <p className="mt-2 text-xs">Already installed and usable: {usable.map((x) => x.id).join(', ')}.</p>
        )}
        {installedButUnusable.length > 0 && (
          <p className="mt-1 text-xs text-amber-600">
            Installed but not usable right now: {installedButUnusable.map((x) => `${x.id} (${x.unavailableReason ?? 'unavailable'})`).join(', ')}.
          </p>
        )}
        {m.recommendations.length === 0 && usable.length === 0 && (
          <p className="mt-2 text-xs text-amber-600">
            No model in the catalog fits the memory that is free right now. Close other programs and check again, or lower the memory reserve in Settings.
          </p>
        )}
        {s.runtimes.ollama.reachable && m.recommendations.length > 0 && (
          <ul className="mt-2 space-y-2">
            {m.recommendations.map((r, i) => {
              const row = m.models.find((x) => x.key === r.key);
              return (
                <li key={r.key} className="rounded-md border border-[var(--border)] p-3 text-xs">
                  <p className="text-sm font-medium">
                    {r.id} {i === 0 && <span className="ml-1 rounded-full border border-[var(--accent)] px-1.5 text-[10px] font-normal text-[var(--accent)]">best fit</span>}
                  </p>
                  <p className="mt-1">{r.reason}</p>
                  <p className="mt-1 text-[var(--text-muted)]">
                    {r.sizeBytes ? `${formatBytes(r.sizeBytes)} download · ` : ''}about {formatGb(r.estimatedMemoryMb)} of memory when running (estimate)
                  </p>
                  {downloading === r.id ? (
                    <ModelDownload
                      model={r.id}
                      {...(row ? { row } : {})}
                      source={m.downloadSource}
                      {...(hw.disk ? { freeDiskMb: hw.disk.freeMb } : {})}
                      onDone={() => {
                        setDownloading(undefined);
                        void recheck();
                      }}
                      onCancel={() => setDownloading(undefined)}
                    />
                  ) : (
                    <button onClick={() => setDownloading(r.id)} disabled={downloading !== undefined} className="mt-2 rounded-md border border-[var(--border)] px-2 py-0.5">
                      Download…
                    </button>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </section>

      <section className="mt-6">
        {step(4, 'Check that it really answers')}
        {usable.length === 0 ? (
          <p className="mt-2 text-xs text-[var(--text-muted)]">Available once a model is installed.</p>
        ) : (
          <div className="mt-2 flex flex-wrap gap-2 text-xs">
            {usable.map((row) => (
              <button key={row.key} onClick={() => void verify(row)} disabled={check.state === 'running'} className="rounded-md border border-[var(--border)] px-2 py-0.5">
                {check.state === 'running' && chosen === row.key ? 'Testing…' : `Test ${row.id}`}
              </button>
            ))}
          </div>
        )}
        {check.text && (
          <p className={`mt-2 text-xs ${check.state === 'ok' ? 'text-[var(--accent)]' : check.state === 'failed' ? 'text-red-500' : 'text-[var(--text-muted)]'}`} role="status">
            {check.text}
          </p>
        )}
      </section>

      <section className="mt-6 mb-10">
        {step(5, 'Save')}
        <p className="mt-2 text-xs text-[var(--text-muted)]">
          Memory limits were set automatically from the hardware above. Change them, the default model or the context size under{' '}
          <Link href="/settings#performance" className="underline">Settings</Link>.
        </p>
        {error && <p className="mt-1 text-xs text-red-500" role="alert">{error}</p>}
        <div className="mt-2 flex flex-wrap items-center gap-3 text-xs">
          <button onClick={() => void finish()} disabled={saving} className="rounded-md bg-[var(--accent)] px-3 py-1 text-white disabled:opacity-50">
            {check.state === 'ok' ? 'Save and start chatting' : 'Finish without a successful test'}
          </button>
          {check.state !== 'ok' && <span className="text-[var(--text-muted)]">No model has been verified yet; chat will tell you if none can answer.</span>}
        </div>
      </section>
    </div>
  );
}
