'use client';

import { useState } from 'react';
import { api, formatGb, type Limits, type SettingsInfo, type SystemInfo } from '../../lib/client/api';
import { useApi } from './useApi';

const ACCELERATION: Record<string, string> = {
  'nvidia-cuda': 'NVIDIA GPU',
  amd: 'AMD GPU',
  'apple-metal': 'Apple GPU (Metal)',
  cpu: 'CPU only',
};

const LIMIT_FIELDS: Array<{ key: keyof Limits; label: string; unit: string; min: number; max: number }> = [
  { key: 'reserveRamMb', label: 'Memory kept free for Windows and other programs', unit: 'MB', min: 512, max: 262144 },
  { key: 'gpuReserveMb', label: 'Video memory kept free', unit: 'MB', min: 0, max: 65536 },
  { key: 'maxThreads', label: 'CPU threads a model may use', unit: 'threads', min: 1, max: 256 },
  { key: 'maxConcurrentInference', label: 'Model calls at the same time', unit: '', min: 1, max: 4 },
  { key: 'idleUnloadMinutes', label: 'Unload an idle model after', unit: 'minutes (0 = right away)', min: 0, max: 1440 },
  { key: 'maxContextTokens', label: 'Largest context window for local models', unit: 'tokens', min: 2048, max: 131072 },
];

/** Hardware, live resource state and the performance limits. */
export function SystemPanel({ onChanged }: { onChanged?: () => void }) {
  const system = useApi<SystemInfo>('/api/system');
  const settings = useApi<SettingsInfo>('/api/settings');
  const [draft, setDraft] = useState<Partial<Record<keyof Limits, string>>>({});
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<string | undefined>();

  const s = system.data;
  const cfg = settings.data;

  async function save(patch: unknown) {
    setSaving(true);
    setMessage(undefined);
    try {
      settings.setData(await api<SettingsInfo>('/api/settings', { method: 'PUT', body: patch }));
      setDraft({});
      await system.reload();
      onChanged?.();
      setMessage('Saved.');
    } catch (err) {
      setMessage(err instanceof Error ? err.message : 'Could not save.');
    } finally {
      setSaving(false);
    }
  }

  function saveLimits() {
    const limits: Record<string, number | null> = {};
    for (const field of LIMIT_FIELDS) {
      const raw = draft[field.key];
      if (raw === undefined) continue;
      if (raw.trim() === '') {
        limits[field.key] = null;
        continue;
      }
      const value = Number(raw);
      if (!Number.isInteger(value) || value < field.min || value > field.max) {
        setMessage(`"${field.label}" must be a whole number between ${field.min} and ${field.max}, or empty for automatic.`);
        return;
      }
      limits[field.key] = value;
    }
    void save({ limits });
  }

  if (system.error) return <p className="text-sm text-red-500">Could not read system information: {system.error}</p>;
  if (!s || !cfg) return <p className="text-sm text-[var(--text-muted)]">Detecting hardware…</p>;

  const hw = s.hardware;
  return (
    <div className="space-y-4 text-sm">
      <div className="rounded-md border border-[var(--border)] p-3">
        <div className="flex items-start justify-between gap-2">
          <p className="font-medium">This computer</p>
          <button onClick={() => void system.reload(true)} disabled={system.loading} className="rounded-md border border-[var(--border)] px-2 py-0.5 text-xs">
            {system.loading ? 'Detecting…' : 'Detect again'}
          </button>
        </div>
        <dl className="mt-2 grid grid-cols-[9rem_1fr] gap-y-1 text-xs">
          <dt className="text-[var(--text-muted)]">System</dt>
          <dd>{hw.osName} {hw.osVersion} · {hw.arch}</dd>
          <dt className="text-[var(--text-muted)]">Processor</dt>
          <dd>
            {hw.cpu.model || 'unknown'} · {hw.cpu.physicalCores ? `${hw.cpu.physicalCores} cores / ` : ''}{hw.cpu.logicalCores} threads
          </dd>
          <dt className="text-[var(--text-muted)]">Memory</dt>
          <dd>{formatGb(hw.memory.totalMb)} total · {formatGb(s.resources.availableMb)} free now</dd>
          <dt className="text-[var(--text-muted)]">Graphics</dt>
          <dd>
            {hw.gpus.length === 0 && 'No graphics card detected'}
            {hw.gpus.map((g, i) => (
              <div key={i}>
                {g.name}
                {g.dedicatedMemoryMb ? ` · ${formatGb(g.dedicatedMemoryMb)} dedicated` : g.integrated ? ' · integrated' : ' · memory size unknown'}
                {g.sharedMemoryMb ? ` · ${formatGb(g.sharedMemoryMb)} shared${g.sharedMemoryIsEstimate ? ' (estimate)' : ''}` : ''}
              </div>
            ))}
          </dd>
          <dt className="text-[var(--text-muted)]">Acceleration</dt>
          <dd>
            {ACCELERATION[hw.acceleration.kind] ?? hw.acceleration.kind}
            {!hw.acceleration.certain && hw.acceleration.kind !== 'cpu' ? ' (not confirmed until a model is loaded)' : ''}
            <div className="text-[var(--text-muted)]">{hw.acceleration.note}</div>
          </dd>
          {hw.disk && (
            <>
              <dt className="text-[var(--text-muted)]">Free disk space</dt>
              <dd>{formatGb(hw.disk.freeMb)}</dd>
            </>
          )}
          <dt className="text-[var(--text-muted)]">Ollama</dt>
          <dd>
            {s.runtimes.ollama.reachable
              ? `running${s.runtimes.ollama.version ? ` (version ${s.runtimes.ollama.version})` : ''} · ${s.runtimes.ollama.installedModels} models installed`
              : s.runtimes.ollama.problem ?? 'not running'}
            {s.runtimes.ollama.loadedModels.length > 0 && <div className="text-[var(--text-muted)]">In memory: {s.runtimes.ollama.loadedModels.join(', ')}</div>}
          </dd>
          {s.runtimes.llamacpp.configured && (
            <>
              <dt className="text-[var(--text-muted)]">llama.cpp server</dt>
              <dd>{s.runtimes.llamacpp.reachable ? `running · ${(s.runtimes.llamacpp.models ?? []).join(', ')}` : 'not reachable'}</dd>
            </>
          )}
          <dt className="text-[var(--text-muted)]">Room for models</dt>
          <dd>
            {formatGb(Math.max(0, s.resources.modelBudgetRamMb))} of memory
            {s.resources.modelBudgetVramMb > 0 ? ` · ${formatGb(s.resources.modelBudgetVramMb)} of video memory` : ''}
            {s.resources.pressure !== 'ok' && <span className="text-amber-600"> · memory is {s.resources.pressure === 'critical' ? 'very low' : 'low'}: background work is on hold</span>}
          </dd>
        </dl>
        {hw.warnings.length > 0 && (
          <ul className="mt-2 list-disc pl-4 text-xs text-[var(--text-muted)]">
            {hw.warnings.map((w, i) => (
              <li key={i}>{w}</li>
            ))}
          </ul>
        )}
      </div>

      <div className="rounded-md border border-[var(--border)] p-3">
        <p className="font-medium">Privacy</p>
        <p className="mt-1 text-xs">
          {s.privacy.localOnly ? (
            <span className="text-[var(--accent)]">
              Offline restrictions are active: only models running on this computer are used
              {s.privacy.source === 'environment' ? ' (set by CORTEXCHAT_LOCAL_ONLY in .env).' : ' (Private offline mode).'}
            </span>
          ) : s.privacy.hostedProvidersConfigured.length > 0 ? (
            <>Hosted models are enabled for: {s.privacy.hostedProvidersConfigured.join(', ')}. Replies from them are marked “cloud”.</>
          ) : (
            <>No hosted provider is configured: everything runs on this computer.</>
          )}
        </p>
        {!cfg.localOnlyByEnvironment && (
          <label className="mt-2 flex items-center gap-2 text-xs">
            <input
              type="checkbox"
              checked={cfg.settings.mode === 'private'}
              disabled={saving}
              onChange={(e) => void save({ mode: e.target.checked ? 'private' : 'auto' })}
            />
            Private offline mode (switch hosted models off)
          </label>
        )}
      </div>

      <div className="rounded-md border border-[var(--border)] p-3">
        <p className="font-medium">Performance limits</p>
        <p className="mt-1 text-xs text-[var(--text-muted)]">Leave a field empty to let cortexchat decide from the hardware. The note under each field says what the limit really does.</p>
        <div className="mt-2 space-y-3">
          {LIMIT_FIELDS.map((field) => {
            const stored = cfg.settings.limits[field.key];
            const effective = cfg.effectiveLimits[field.key];
            return (
              <div key={field.key}>
                <label className="flex flex-wrap items-center gap-2 text-xs">
                  <span className="w-72">{field.label}</span>
                  <input
                    type="number"
                    inputMode="numeric"
                    min={field.min}
                    max={field.max}
                    aria-label={field.label}
                    placeholder={effective === null ? 'automatic' : `automatic: ${effective}`}
                    value={draft[field.key] ?? (stored === null ? '' : String(stored))}
                    onChange={(e) => setDraft((d) => ({ ...d, [field.key]: e.target.value }))}
                    className="w-36 rounded-md border border-[var(--border)] bg-transparent px-2 py-1"
                  />
                  <span className="text-[var(--text-muted)]">{field.unit}</span>
                </label>
                <p className="mt-0.5 text-[11px] text-[var(--text-muted)]">{s.limits.enforcement[field.key]}</p>
              </div>
            );
          })}
        </div>
        <label className="mt-3 flex items-center gap-2 text-xs">
          <input type="checkbox" checked={cfg.settings.backgroundPaused} disabled={saving} onChange={(e) => void save({ backgroundPaused: e.target.checked })} />
          Pause background work (summaries, memory indexing). It resumes where it stopped.
        </label>
        <div className="mt-3 flex items-center gap-3">
          <button onClick={saveLimits} disabled={saving || Object.keys(draft).length === 0} className="rounded-md bg-[var(--accent)] px-3 py-1 text-xs text-white disabled:opacity-50">
            Save limits
          </button>
          {message && <span className="text-xs text-[var(--text-muted)]" role="status">{message}</span>}
        </div>
        <p className="mt-2 text-[11px] text-[var(--text-muted)]">
          cortexchat cannot cap how much CPU or memory Ollama uses once a model is running; it controls what gets loaded, with how many threads, and when.
        </p>
      </div>
    </div>
  );
}
