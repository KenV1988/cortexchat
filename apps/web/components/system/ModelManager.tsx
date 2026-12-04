'use client';

import { useState } from 'react';
import { MODES, api, formatBytes, formatGb, type Mode, type ModelRow, type ModelsInfo, type SettingsInfo, type SystemInfo, type TestResult } from '../../lib/client/api';
import { ModelDownload } from './ModelDownload';
import { useApi } from './useApi';

function fitLabel(row: ModelRow): { text: string; tone: string } {
  if (row.hosted) return { text: 'hosted — runs on someone else’s servers', tone: 'text-amber-600' };
  if (!row.fit) return { text: 'memory needs unknown', tone: 'text-[var(--text-muted)]' };
  const basis = row.footprint?.basis === 'measured' ? 'measured' : 'estimate';
  const need = `${formatGb(row.fit.requiredMb)} (${basis})`;
  if (row.fit.fit === 'no') return { text: `too large for this computer right now: needs ${need}`, tone: 'text-red-500' };
  if (row.fit.fit === 'tight') return { text: `tight fit: needs ${need}`, tone: 'text-amber-600' };
  return { text: `fits: needs ${need}`, tone: 'text-[var(--accent)]' };
}

function describeTest(t: TestResult): string {
  if (!t.ok) return `Test failed${t.kind ? ` (${t.kind.replace(/_/g, ' ')})` : ''}: ${t.error ?? 'no reply'}`;
  const parts = [`answered in ${(t.totalMs / 1000).toFixed(1)} s`];
  if (t.loadMs !== undefined) parts.push(`load ${(t.loadMs / 1000).toFixed(1)} s`);
  if (t.ttftMs !== undefined) parts.push(`first word ${(t.ttftMs / 1000).toFixed(1)} s`);
  if (t.tokensPerSecond !== undefined) parts.push(`${t.tokensPerSecond} tokens/s`);
  if (t.memoryMb !== undefined) parts.push(`${formatGb(t.memoryMb)} in memory${t.placement ? ` (${t.placement})` : ''}`);
  return `Works: ${parts.join(' · ')}.`;
}

/** Installed and available models: fit, health, measurements, and the actions on them. */
export function ModelManager() {
  const models = useApi<ModelsInfo>('/api/models');
  const settings = useApi<SettingsInfo>('/api/settings');
  const system = useApi<SystemInfo>('/api/system');
  const [busy, setBusy] = useState<string | undefined>();
  const [results, setResults] = useState<Record<string, string>>({});
  const [downloading, setDownloading] = useState<string | undefined>();
  const [removing, setRemoving] = useState<string | undefined>();
  const [custom, setCustom] = useState('');
  const [error, setError] = useState<string | undefined>();
  const [contextDraft, setContextDraft] = useState<Record<string, string>>({});

  const data = models.data;
  const cfg = settings.data;

  async function act(key: string, fn: () => Promise<void>) {
    setBusy(key);
    setError(undefined);
    try {
      await fn();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'request failed');
    } finally {
      setBusy(undefined);
    }
  }

  const reloadAll = async () => {
    await Promise.all([models.reload(true), system.reload()]);
  };

  const saveSettings = (patch: unknown) =>
    act('settings', async () => {
      settings.setData(await api<SettingsInfo>('/api/settings', { method: 'PUT', body: patch }));
      await models.reload(true);
    });

  const test = (row: ModelRow) =>
    act(row.key, async () => {
      setResults((r) => ({ ...r, [row.key]: 'Testing… this loads the model and can take a minute.' }));
      const result = await api<TestResult>('/api/models/test', { method: 'POST', body: { model: row.key } });
      setResults((r) => ({ ...r, [row.key]: describeTest(result) }));
      await reloadAll();
    });

  const unload = (row: ModelRow) =>
    act(row.key, async () => {
      await api('/api/models/unload', { method: 'POST', body: { model: row.id } });
      await reloadAll();
    });

  const remove = (row: ModelRow) =>
    act(row.key, async () => {
      await api('/api/models', { method: 'DELETE', body: { model: row.id, confirm: true } });
      setRemoving(undefined);
      await reloadAll();
    });

  function saveContext(row: ModelRow) {
    const raw = (contextDraft[row.key] ?? '').trim();
    if (raw === '') {
      const current = cfg?.settings.modelOverrides[row.key];
      void saveSettings({ modelOverrides: { [row.key]: current?.disabled ? { disabled: true } : null } });
      return;
    }
    const value = Number(raw);
    if (!Number.isInteger(value) || value < 1024 || value > 1_048_576) {
      setError('The context window must be a whole number of tokens, 1024 or more.');
      return;
    }
    const current = cfg?.settings.modelOverrides[row.key] ?? {};
    void saveSettings({ modelOverrides: { [row.key]: { ...current, contextWindow: value } } });
    setContextDraft((d) => {
      const { [row.key]: _gone, ...rest } = d;
      return rest;
    });
  }

  if (models.error) return <p className="text-sm text-red-500">Could not read the model list: {models.error}</p>;
  if (!data || !cfg) return <p className="text-sm text-[var(--text-muted)]">Reading models…</p>;

  const installed = data.models.filter((m) => m.installed && !m.hosted);
  const hosted = data.models.filter((m) => m.hosted);
  const notInstalled = data.models.filter((m) => !m.installed && !m.hosted && m.provider === 'ollama');
  const routable = data.models.filter((m) => m.available);
  const freeDiskMb = system.data?.hardware.disk?.freeMb;

  return (
    <div className="space-y-4 text-sm">
      {error && <p className="text-xs text-red-500" role="alert">{error}</p>}

      <div className="rounded-md border border-[var(--border)] p-3">
        <p className="font-medium">Defaults</p>
        <div className="mt-2 flex flex-wrap gap-4 text-xs">
          <label className="flex items-center gap-2">
            Mode
            <select
              value={cfg.settings.mode}
              disabled={busy === 'settings'}
              onChange={(e) => void saveSettings({ mode: e.target.value as Mode })}
              className="rounded-md border border-[var(--border)] bg-[var(--bg)] px-2 py-1"
            >
              {MODES.map((m) => (
                <option key={m.id} value={m.id}>{m.label}</option>
              ))}
            </select>
          </label>
          <label className="flex items-center gap-2">
            Model
            <select
              value={cfg.settings.defaultModel ?? ''}
              disabled={busy === 'settings'}
              onChange={(e) => void saveSettings({ defaultModel: e.target.value || null })}
              className="rounded-md border border-[var(--border)] bg-[var(--bg)] px-2 py-1"
            >
              <option value="">Automatic (chosen per message)</option>
              {routable.map((m) => (
                <option key={m.key} value={m.key}>{m.id}{m.hosted ? ' (hosted)' : ''}</option>
              ))}
            </select>
          </label>
        </div>
        <p className="mt-1 text-[11px] text-[var(--text-muted)]">{MODES.find((m) => m.id === cfg.settings.mode)?.hint}</p>
      </div>

      <div>
        <div className="flex items-center justify-between">
          <p className="font-medium">Installed on this computer</p>
          <button onClick={() => void reloadAll()} disabled={models.loading} className="rounded-md border border-[var(--border)] px-2 py-0.5 text-xs">
            {models.loading ? 'Checking…' : 'Check again'}
          </button>
        </div>
        {installed.length === 0 && <p className="mt-1 text-xs text-[var(--text-muted)]">No local model is installed yet. Pick one below.</p>}
        <ul className="mt-2 space-y-2">
          {installed.map((row) => {
            const fit = fitLabel(row);
            const override = cfg.settings.modelOverrides[row.key];
            return (
              <li key={row.key} className="rounded-md border border-[var(--border)] p-3 text-xs">
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <span className="text-sm font-medium">
                    {row.id}
                    {row.origin === 'discovered' && <span className="ml-2 font-normal text-[var(--text-muted)]">(found in Ollama, not in the catalog)</span>}
                  </span>
                  <span className={fit.tone}>{fit.text}</span>
                </div>
                <p className="mt-1 text-[var(--text-muted)]">
                  {[
                    row.parametersB ? `${row.parametersB}B parameters` : undefined,
                    row.quantization,
                    row.sizeBytes ? `${formatBytes(row.sizeBytes)} on disk` : undefined,
                    `context ${row.contextWindow.toLocaleString('en')} tokens${row.contextReason === 'memory' ? ' (reduced to fit memory)' : ''}`,
                    row.features.length ? row.features.join(', ').replace(/_/g, ' ') : undefined,
                    row.license,
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </p>
                {row.measured && row.measured.calls > 0 && (
                  <p className="mt-1">
                    Measured here:{' '}
                    {[
                      row.measured.tokensPerSecond ? `${row.measured.tokensPerSecond.toFixed(1)} tokens/s` : undefined,
                      row.measured.ttftMs ? `first word ${(row.measured.ttftMs / 1000).toFixed(1)} s` : undefined,
                      row.measured.loadMs ? `load ${(row.measured.loadMs / 1000).toFixed(1)} s` : undefined,
                      row.measured.memoryMb ? `${formatGb(row.measured.memoryMb)} in memory` : undefined,
                      `${row.measured.calls} calls`,
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </p>
                )}
                {row.loaded && <p className="mt-1 text-[var(--accent)]">In memory now: {formatGb(row.loaded.memoryMb)}{row.loaded.vramMb > 0 ? ` (${formatGb(row.loaded.vramMb)} on the graphics card)` : ' (CPU)'}</p>}
                {!row.health.healthy && (
                  <p className="mt-1 text-red-500">
                    Paused after {row.health.consecutiveFailures} failures in a row{row.health.lastErrorKind ? ` (${row.health.lastErrorKind.replace(/_/g, ' ')})` : ''}
                    {row.health.retryAt ? ` until ${new Date(row.health.retryAt).toLocaleTimeString()}` : ''}. Test it to use it again sooner.
                    {row.health.lastError && <span className="block text-[var(--text-muted)]">{row.health.lastError}</span>}
                  </p>
                )}
                {results[row.key] && <p className="mt-1" role="status">{results[row.key]}</p>}
                <div className="mt-2 flex flex-wrap items-center gap-2">
                  <button onClick={() => void test(row)} disabled={busy !== undefined} className="rounded-md border border-[var(--border)] px-2 py-0.5">
                    {busy === row.key ? 'Working…' : 'Test'}
                  </button>
                  {row.loaded && (
                    <button onClick={() => void unload(row)} disabled={busy !== undefined} className="rounded-md border border-[var(--border)] px-2 py-0.5">
                      Unload from memory
                    </button>
                  )}
                  <label className="flex items-center gap-1">
                    <input
                      type="checkbox"
                      checked={!row.disabled}
                      disabled={busy !== undefined}
                      onChange={(e) => void saveSettings({ modelOverrides: { [row.key]: { ...(override?.contextWindow ? { contextWindow: override.contextWindow } : {}), ...(e.target.checked ? {} : { disabled: true }) } } })}
                    />
                    Use for replies
                  </label>
                  <label className="flex items-center gap-1">
                    Context
                    <input
                      type="number"
                      aria-label={`Context window for ${row.id}`}
                      placeholder="automatic"
                      value={contextDraft[row.key] ?? (row.contextOverride ? String(row.contextOverride) : '')}
                      onChange={(e) => setContextDraft((d) => ({ ...d, [row.key]: e.target.value }))}
                      className="w-24 rounded-md border border-[var(--border)] bg-transparent px-1 py-0.5"
                    />
                    {contextDraft[row.key] !== undefined && (
                      <button onClick={() => saveContext(row)} className="rounded-md border border-[var(--border)] px-2 py-0.5">Save</button>
                    )}
                  </label>
                  {row.provider === 'ollama' &&
                    (removing === row.key ? (
                      <span className="flex items-center gap-2 text-red-500">
                        Delete {row.id} from disk{row.sizeBytes ? ` (${formatBytes(row.sizeBytes)})` : ''}?
                        <button onClick={() => void remove(row)} disabled={busy !== undefined} className="rounded-md border border-red-500 px-2 py-0.5">Delete</button>
                        <button onClick={() => setRemoving(undefined)} className="rounded-md border border-[var(--border)] px-2 py-0.5 text-[var(--text)]">Keep</button>
                      </span>
                    ) : (
                      <button onClick={() => setRemoving(row.key)} disabled={busy !== undefined} className="rounded-md border border-[var(--border)] px-2 py-0.5">
                        Remove…
                      </button>
                    ))}
                </div>
              </li>
            );
          })}
        </ul>
        <p className="mt-2 text-[11px] text-[var(--text-muted)]">
          Memory search: {data.embeddings}
          {data.embeddingModels.length > 0 ? ` Embedding models installed: ${data.embeddingModels.map((m) => m.name).join(', ')}.` : ''}
        </p>
      </div>

      <div>
        <p className="font-medium">Models you can add</p>
        <p className="mt-1 text-[11px] text-[var(--text-muted)]">
          Downloaded from {data.downloadSource}. Sizes and memory needs are catalog estimates until a model has run here. Nothing is downloaded until you confirm.
        </p>
        <ul className="mt-2 space-y-2">
          {notInstalled.map((row) => {
            const fit = fitLabel(row);
            const recommended = data.recommendations.find((r) => r.key === row.key);
            return (
              <li key={row.key} className="rounded-md border border-[var(--border)] p-3 text-xs">
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <span className="text-sm font-medium">
                    {row.id}
                    {recommended && <span className="ml-2 rounded-full border border-[var(--accent)] px-1.5 text-[10px] font-normal text-[var(--accent)]">recommended for this computer</span>}
                  </span>
                  <span className={fit.tone}>{fit.text}</span>
                </div>
                <p className="mt-1 text-[var(--text-muted)]">
                  {[row.parametersB ? `${row.parametersB}B parameters` : undefined, row.sizeBytes ? `${formatBytes(row.sizeBytes)} download` : undefined, row.license, row.verifiedAt ? `catalog checked ${row.verifiedAt}` : undefined]
                    .filter(Boolean)
                    .join(' · ')}
                </p>
                {row.note && <p className="mt-1 text-[var(--text-muted)]">{row.note}</p>}
                {recommended && <p className="mt-1">{recommended.reason}</p>}
                {downloading === row.id ? (
                  <ModelDownload
                    model={row.id}
                    row={row}
                    source={data.downloadSource}
                    {...(freeDiskMb !== undefined ? { freeDiskMb } : {})}
                    onDone={() => {
                      setDownloading(undefined);
                      void reloadAll();
                    }}
                    onCancel={() => setDownloading(undefined)}
                  />
                ) : (
                  <button onClick={() => setDownloading(row.id)} disabled={downloading !== undefined} className="mt-2 rounded-md border border-[var(--border)] px-2 py-0.5">
                    Download…
                  </button>
                )}
              </li>
            );
          })}
        </ul>
        <div className="mt-3 text-xs">
          <label className="flex flex-wrap items-center gap-2">
            Another model from the Ollama library
            <input
              value={custom}
              onChange={(e) => setCustom(e.target.value)}
              placeholder="name:tag"
              aria-label="Model name"
              className="w-48 rounded-md border border-[var(--border)] bg-transparent px-2 py-1"
            />
            <button onClick={() => custom.trim() && setDownloading(`custom:${custom.trim()}`)} disabled={!custom.trim() || downloading !== undefined} className="rounded-md border border-[var(--border)] px-2 py-1">
              Download…
            </button>
          </label>
          {downloading?.startsWith('custom:') && (
            <ModelDownload
              model={downloading.slice('custom:'.length)}
              {...(() => {
                const known = data.models.find((m) => m.provider === 'ollama' && m.id === downloading.slice('custom:'.length));
                return known ? { row: known } : {};
              })()}
              source={data.downloadSource}
              {...(freeDiskMb !== undefined ? { freeDiskMb } : {})}
              onDone={() => {
                setDownloading(undefined);
                setCustom('');
                void reloadAll();
              }}
              onCancel={() => setDownloading(undefined)}
            />
          )}
        </div>
      </div>

      {hosted.length > 0 && (
        <div>
          <p className="font-medium">Hosted models</p>
          <p className="mt-1 text-[11px] text-[var(--text-muted)]">
            These run on other companies’ servers: text sent to them leaves this computer. They are used only with a key in <code>.env</code> and never in Private offline mode.
          </p>
          <table className="mt-2 w-full text-xs">
            <tbody>
              {hosted.map((row) => (
                <tr key={row.key} className="border-t border-[var(--border)]">
                  <td className="py-1.5">{row.id}</td>
                  <td className="py-1.5 text-[var(--text-muted)]">{row.provider}</td>
                  <td className="py-1.5 text-right">
                    {row.provider === 'ollama' && row.installed && !cfg.localOnly ? (
                      <label className="inline-flex items-center gap-1">
                        <input
                          type="checkbox"
                          checked={cfg.settings.modelOverrides[row.key]?.allowCloud === true}
                          disabled={busy !== undefined}
                          onChange={(e) => void saveSettings({ modelOverrides: { [row.key]: e.target.checked ? { allowCloud: true } : null } })}
                        />
                        Allow (sends chats to Ollama’s cloud)
                      </label>
                    ) : (
                      <span className={row.available ? 'text-amber-600' : 'text-[var(--text-muted)]'}>{row.available ? 'enabled' : row.unavailableReason ?? 'off'}</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
