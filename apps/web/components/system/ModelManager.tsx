'use client';

import { AlertTriangle, Cloud, Cpu, MoreHorizontal, RefreshCw, Trash2 } from 'lucide-react';
import Link from 'next/link';
import { useState } from 'react';
import { api, type ModelRow, type ModelsInfo, type SettingsInfo, type SystemInfo, type TestResult } from '../../lib/client/api';
import type { MessageKey } from '../../lib/i18n';
import { useI18n } from '../../lib/i18n/client';
import { Badge, Button, Card, ConfirmDialog, ErrorNotice, Field, IconButton, Input, Menu, MenuItem, Notice, PageHeader, Skeleton, Switch } from '../ui';
import { ModelDownload } from './ModelDownload';
import { useApi } from './useApi';

const MB = 1024 * 1024;

/** Installed and available models: fit, health, measurements, and the actions on them. */
export function ModelManager() {
  const { t, fmt } = useI18n();
  const models = useApi<ModelsInfo>('/api/models');
  const settings = useApi<SettingsInfo>('/api/settings');
  const system = useApi<SystemInfo>('/api/system');
  const [busy, setBusy] = useState<string | undefined>();
  const [results, setResults] = useState<Record<string, { ok: boolean; text: string; detail?: string }>>({});
  const [downloading, setDownloading] = useState<string | undefined>();
  const [removing, setRemoving] = useState<ModelRow | undefined>();
  const [custom, setCustom] = useState('');
  const [failure, setFailure] = useState<unknown>();
  const [contextDraft, setContextDraft] = useState<Record<string, string>>({});
  const [contextError, setContextError] = useState<string | undefined>();

  const data = models.data;
  const cfg = settings.data;
  const seconds = (ms: number) => fmt.number(ms / 1000, { maximumFractionDigits: 1 });

  async function act(key: string, fn: () => Promise<void>) {
    setBusy(key);
    setFailure(undefined);
    try {
      await fn();
    } catch (error) {
      setFailure(error);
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
      setResults((r) => ({ ...r, [row.key]: { ok: true, text: t('models.installed.testing') } }));
      const result = await api<TestResult>('/api/models/test', { method: 'POST', body: { model: row.key } });
      const text = result.ok
        ? result.tokensPerSecond !== undefined
          ? t('models.installed.testOkSpeed', { seconds: seconds(result.totalMs), speed: fmt.number(result.tokensPerSecond, { maximumFractionDigits: 1 }) })
          : t('models.installed.testOk', { seconds: seconds(result.totalMs) })
        : t('models.installed.testFailed');
      setResults((r) => ({ ...r, [row.key]: { ok: result.ok, text, ...(result.ok || !result.error ? {} : { detail: result.error }) } }));
      await reloadAll();
    });

  const unload = (row: ModelRow) =>
    act(row.key, async () => {
      await api('/api/models/unload', { method: 'POST', body: { model: row.id } });
      await reloadAll();
    });

  const remove = (row: ModelRow) =>
    act(row.key, async () => {
      setRemoving(undefined);
      await api('/api/models', { method: 'DELETE', body: { model: row.id, confirm: true } });
      await reloadAll();
    });

  function saveContext(row: ModelRow) {
    const raw = (contextDraft[row.key] ?? '').trim();
    setContextError(undefined);
    const current = cfg?.settings.modelOverrides[row.key];
    if (raw === '') {
      void saveSettings({ modelOverrides: { [row.key]: current?.disabled ? { disabled: true } : null } });
    } else {
      const value = Number(raw);
      if (!Number.isInteger(value) || value < 1024 || value > 1_048_576) {
        setContextError(row.key);
        return;
      }
      void saveSettings({ modelOverrides: { [row.key]: { ...(current ?? {}), contextWindow: value } } });
    }
    setContextDraft((d) => {
      const { [row.key]: _gone, ...rest } = d;
      return rest;
    });
  }

  function fitBadge(row: ModelRow) {
    if (!row.fit) return <Badge>{t('models.fit.unknown')}</Badge>;
    const size = fmt.bytes(row.fit.requiredMb * MB);
    const need = row.footprint?.basis === 'measured' ? t('models.fit.needsMeasured', { size }) : t('models.fit.needsEstimated', { size });
    const tone = row.fit.fit === 'no' ? 'danger' : row.fit.fit === 'tight' ? 'warning' : 'success';
    return (
      <Badge tone={tone} title={need}>
        {t(`models.fit.${row.fit.fit}` as MessageKey)} · {need}
      </Badge>
    );
  }

  function features(row: ModelRow) {
    return row.features
      .filter((f) => ['tools', 'vision', 'thinking', 'embedding', 'structured_output'].includes(f))
      .map((f) => (
        <Badge key={f} tone="neutral">
          {t(`models.features.${f}` as MessageKey)}
        </Badge>
      ));
  }

  if (models.failure !== undefined) return <ErrorNotice error={models.failure} onRetry={() => void models.reload(true)} />;
  if (!data || !cfg) return <Skeleton className="h-64 w-full" />;

  const installed = data.models.filter((m) => m.installed && !m.hosted);
  const hosted = data.models.filter((m) => m.hosted);
  const notInstalled = data.models.filter((m) => !m.installed && !m.hosted && m.provider === 'ollama');
  const freeDiskMb = system.data?.hardware.disk?.freeMb;
  const runtimeDown = system.data ? !system.data.runtimes.ollama.reachable : false;
  const customName = downloading?.startsWith('custom:') ? downloading.slice('custom:'.length) : undefined;
  const customRow = customName ? data.models.find((m) => m.provider === 'ollama' && m.id === customName) : undefined;

  return (
    <div className="flex flex-col gap-6" data-testid="model-manager">
      {runtimeDown && (
        <Notice
          tone="warning"
          actions={
            <Link href="/setup" className="text-accent-fg text-sm font-medium underline underline-offset-2">
              {t('models.setup')}
            </Link>
          }
        >
          {t('models.runtimeDown')}
        </Notice>
      )}
      {failure !== undefined && <ErrorNotice error={failure} />}

      <section aria-labelledby="models-installed">
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
          <h2 id="models-installed" className="text-fg text-lg font-semibold">
            {t('models.installed.title')}
          </h2>
          <Button size="sm" busy={models.loading} icon={<RefreshCw size={14} aria-hidden />} onClick={() => void reloadAll()}>
            {t('models.recheck')}
          </Button>
        </div>
        {installed.length === 0 && <p className="text-fg-muted text-sm">{t('models.installed.empty')}</p>}
        <ul className="flex flex-col gap-3">
          {installed.map((row) => {
            const override = cfg.settings.modelOverrides[row.key];
            const result = results[row.key];
            const facts = [
              row.parametersB ? t('models.facts.parameters', { count: fmt.number(row.parametersB) }) : undefined,
              row.quantization,
              row.sizeBytes ? t('models.facts.onDisk', { size: fmt.bytes(row.sizeBytes) }) : undefined,
              t(row.contextReason === 'memory' ? 'models.facts.contextReduced' : 'models.facts.context', { tokens: fmt.number(row.contextWindow) }),
              row.license,
            ].filter(Boolean);
            const measured = row.measured && row.measured.calls > 0 ? row.measured : undefined;
            return (
              <li key={row.key}>
                <Card data-testid="model-row">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="text-fg flex flex-wrap items-center gap-2">
                        <span className="font-mono text-sm font-medium break-all">{row.id}</span>
                        <Badge tone="local" icon={<Cpu size={12} aria-hidden />}>
                          {t('models.local')}
                        </Badge>
                        {fitBadge(row)}
                      </p>
                      {row.origin === 'discovered' && <p className="text-fg-muted mt-0.5 text-sm">{t('models.installed.discovered')}</p>}
                    </div>
                    <Menu
                      align="end"
                      trigger={
                        <IconButton label={t('models.installed.actionsFor', { model: row.id })} size="sm" disabled={busy !== undefined}>
                          <MoreHorizontal size={16} aria-hidden />
                        </IconButton>
                      }
                    >
                      {row.loaded && <MenuItem onSelect={() => void unload(row)}>{t('models.installed.unload')}</MenuItem>}
                      {row.provider === 'ollama' && (
                        <MenuItem danger icon={<Trash2 size={14} aria-hidden />} onSelect={() => setRemoving(row)}>
                          {t('models.installed.remove')}
                        </MenuItem>
                      )}
                    </Menu>
                  </div>
                  <p className="text-fg-muted mt-1 text-sm">{facts.join(' · ')}</p>
                  {row.features.length > 0 && <div className="mt-2 flex flex-wrap gap-1.5">{features(row)}</div>}
                  {measured && (
                    <p className="text-fg mt-2 text-sm">
                      {t('models.installed.measured')}:{' '}
                      {[
                        measured.tokensPerSecond ? t('models.facts.speed', { speed: fmt.number(measured.tokensPerSecond, { maximumFractionDigits: 1 }) }) : undefined,
                        measured.ttftMs ? t('models.facts.firstWord', { seconds: seconds(measured.ttftMs) }) : undefined,
                        measured.loadMs ? t('models.facts.load', { seconds: seconds(measured.loadMs) }) : undefined,
                        measured.memoryMb ? t('models.facts.memory', { size: fmt.bytes(measured.memoryMb * MB) }) : undefined,
                        t('models.facts.calls', { count: measured.calls }),
                      ]
                        .filter(Boolean)
                        .join(' · ')}
                    </p>
                  )}
                  {row.loaded && (
                    <p className="text-success mt-1 text-sm">
                      {row.loaded.vramMb > 0 ? t('models.installed.loadedGpu', { size: fmt.bytes(row.loaded.memoryMb * MB), vram: fmt.bytes(row.loaded.vramMb * MB) }) : t('models.installed.loaded', { size: fmt.bytes(row.loaded.memoryMb * MB) })}
                    </p>
                  )}
                  {!row.health.healthy && (
                    <Notice tone="warning" className="mt-2" title={t('models.installed.paused', { count: row.health.consecutiveFailures })}>
                      {row.health.lastError && <span lang="en">{row.health.lastError}</span>}
                    </Notice>
                  )}
                  {result && (
                    <p role="status" className={`mt-2 text-sm ${result.ok ? 'text-fg' : 'text-danger'}`}>
                      {result.text} {result.detail && <span lang="en">{result.detail}</span>}
                    </p>
                  )}
                  <div className="border-line mt-3 flex flex-col gap-3 border-t pt-3 sm:flex-row sm:flex-wrap sm:items-end sm:justify-between">
                    <Switch
                      checked={!row.disabled}
                      disabled={busy !== undefined}
                      onChange={(on) => void saveSettings({ modelOverrides: { [row.key]: { ...(override?.contextWindow ? { contextWindow: override.contextWindow } : {}), ...(on ? {} : { disabled: true }) } } })}
                      label={t('models.installed.use')}
                      description={t('models.installed.useHint')}
                    />
                    <div className="flex flex-wrap items-end gap-2">
                      <Field label={t('models.installed.context')} error={contextError === row.key ? t('models.installed.contextInvalid') : undefined}>
                        {(ids) => (
                          <Input
                            {...ids}
                            type="number"
                            inputMode="numeric"
                            className="w-36"
                            placeholder={t('settings.automatic')}
                            value={contextDraft[row.key] ?? (row.contextOverride ? String(row.contextOverride) : '')}
                            onChange={(event) => setContextDraft((d) => ({ ...d, [row.key]: event.target.value }))}
                            onKeyDown={(event) => event.key === 'Enter' && saveContext(row)}
                          />
                        )}
                      </Field>
                      {contextDraft[row.key] !== undefined && <Button onClick={() => saveContext(row)}>{t('models.installed.contextSave')}</Button>}
                      <Button busy={busy === row.key} disabled={busy !== undefined} onClick={() => void test(row)} data-testid="model-test">
                        {t('models.installed.test')}
                      </Button>
                    </div>
                  </div>
                </Card>
              </li>
            );
          })}
        </ul>
        <p className="text-fg-muted mt-3 text-sm">
          {t('models.embeddings.title')}: <span lang="en">{data.embeddings}</span>
          {data.embeddingModels.length > 0 && ` ${t('models.embeddings.installed', { models: data.embeddingModels.map((m) => m.name).join(', ') })}`}
        </p>
      </section>

      <section aria-labelledby="models-add">
        <h2 id="models-add" className="text-fg text-lg font-semibold">
          {t('models.add.title')}
        </h2>
        <p className="text-fg-muted mt-0.5 mb-2 text-sm">{t('models.add.body', { source: data.downloadSource })}</p>
        <ul className="flex flex-col gap-3">
          {notInstalled.map((row) => {
            const recommended = data.recommendations.find((r) => r.key === row.key);
            const facts = [
              row.parametersB ? t('models.facts.parameters', { count: fmt.number(row.parametersB) }) : undefined,
              row.sizeBytes ? t('models.facts.download', { size: fmt.bytes(row.sizeBytes) }) : undefined,
              row.license,
              row.verifiedAt ? t('models.facts.catalogChecked', { date: row.verifiedAt }) : undefined,
            ].filter(Boolean);
            return (
              <li key={row.key}>
                <Card>
                  <p className="text-fg flex flex-wrap items-center gap-2">
                    <span className="font-mono text-sm font-medium break-all">{row.id}</span>
                    {recommended && <Badge tone="success">{t('models.add.recommended')}</Badge>}
                    {fitBadge(row)}
                  </p>
                  <p className="text-fg-muted mt-1 text-sm">{facts.join(' · ')}</p>
                  {row.features.length > 0 && <div className="mt-2 flex flex-wrap gap-1.5">{features(row)}</div>}
                  {row.note && (
                    <p className="text-fg-muted mt-1 text-sm" lang="en">
                      {row.note}
                    </p>
                  )}
                  {recommended && (
                    <p className="text-fg mt-1 text-sm" lang="en">
                      {recommended.reason}
                    </p>
                  )}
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
                    <Button className="mt-3" disabled={downloading !== undefined || runtimeDown} onClick={() => setDownloading(row.id)}>
                      {t('models.add.download')}
                    </Button>
                  )}
                </Card>
              </li>
            );
          })}
        </ul>
        <Card className="mt-3">
          <Field label={t('models.add.custom')} hint={t('models.add.customHint')}>
            {(ids) => (
              <div className="flex gap-2">
                <Input {...ids} value={custom} spellCheck={false} className="font-mono" onChange={(event) => setCustom(event.target.value)} />
                <Button disabled={!custom.trim() || downloading !== undefined || runtimeDown} onClick={() => setDownloading(`custom:${custom.trim()}`)}>
                  {t('models.add.download')}
                </Button>
              </div>
            )}
          </Field>
          {customName && (
            <ModelDownload
              model={customName}
              {...(customRow ? { row: customRow } : {})}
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
        </Card>
      </section>

      {hosted.length > 0 && (
        <section aria-labelledby="models-hosted">
          <h2 id="models-hosted" className="text-fg text-lg font-semibold">
            {t('models.hosted.title')}
          </h2>
          <p className="text-fg-muted mt-0.5 mb-2 text-sm">{t('models.hosted.body')}</p>
          <Card>
            <ul className="divide-line divide-y">
              {hosted.map((row) => (
                <li key={row.key} className="flex flex-wrap items-center justify-between gap-2 py-2">
                  <span className="flex min-w-0 flex-wrap items-center gap-2">
                    <span className="font-mono text-sm break-all">{row.id}</span>
                    <Badge tone="cloud" icon={<Cloud size={12} aria-hidden />}>
                      {t('models.cloud')}
                    </Badge>
                    <span className="text-fg-muted text-sm">{row.provider}</span>
                  </span>
                  {row.provider === 'ollama' && row.installed && !cfg.localOnly ? (
                    <Switch
                      checked={cfg.settings.modelOverrides[row.key]?.allowCloud === true}
                      disabled={busy !== undefined}
                      onChange={(on) => void saveSettings({ modelOverrides: { [row.key]: on ? { allowCloud: true } : null } })}
                      label={t('models.hosted.allow', { model: row.id })}
                      description={t('models.hosted.allowHint')}
                    />
                  ) : row.available ? (
                    <span className="text-warning flex items-center gap-1 text-sm font-medium">
                      <AlertTriangle size={14} aria-hidden />
                      {t('models.hosted.enabled')}
                    </span>
                  ) : (
                    <span className="text-fg-muted text-sm" title={row.unavailableReason}>
                      {t('models.hosted.off')}
                    </span>
                  )}
                </li>
              ))}
            </ul>
          </Card>
        </section>
      )}

      <ConfirmDialog
        open={removing !== undefined}
        onOpenChange={(open) => !open && setRemoving(undefined)}
        title={removing ? t('models.installed.removeTitle', { model: removing.id }) : ''}
        description={removing ? (removing.sizeBytes ? t('models.installed.removeBody', { size: fmt.bytes(removing.sizeBytes) }) : t('models.installed.removeBodyNoSize')) : undefined}
        confirmLabel={t('common.delete')}
        variant="danger"
        onConfirm={() => removing && void remove(removing)}
      />
    </div>
  );
}

/** The /models page: the manager under a page header. */
export function ModelsPage() {
  const { t } = useI18n();
  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto w-full max-w-4xl px-4 py-6 sm:px-6 lg:px-8">
        <PageHeader
          title={t('models.title')}
          description={t('models.description')}
          actions={
            <Link href="/settings#models" className="text-accent-fg text-sm font-medium underline underline-offset-2">
              {t('models.settingsLink')}
            </Link>
          }
        />
        <ModelManager />
      </div>
    </div>
  );
}
