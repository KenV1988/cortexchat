'use client';

import { RefreshCw } from 'lucide-react';
import { useEffect, useState } from 'react';
import { api, type Limits, type SystemInfo } from '../../lib/client/api';
import type { MessageKey } from '../../lib/i18n';
import { useI18n } from '../../lib/i18n/client';
import { useApi } from '../system/useApi';
import { Button, Card, ErrorNotice, Input, Notice, Rows, Skeleton, Switch } from '../ui';
import { useSettings } from './shared';

type Unit = 'mb' | 'threads' | 'calls' | 'minutes' | 'tokens';
const FIELDS: Array<{ key: keyof Limits; unit: Unit; min: number; max: number }> = [
  { key: 'reserveRamMb', unit: 'mb', min: 512, max: 262144 },
  { key: 'gpuReserveMb', unit: 'mb', min: 0, max: 65536 },
  { key: 'maxThreads', unit: 'threads', min: 1, max: 256 },
  { key: 'maxConcurrentInference', unit: 'calls', min: 1, max: 4 },
  { key: 'idleUnloadMinutes', unit: 'minutes', min: 0, max: 1440 },
  { key: 'maxContextTokens', unit: 'tokens', min: 2048, max: 131072 },
];
const UNIT_KEY: Record<Unit, MessageKey> = {
  mb: 'settings.performance.units.mb',
  threads: 'settings.performance.units.threads',
  calls: 'settings.performance.units.none',
  minutes: 'settings.performance.units.minutes',
  tokens: 'settings.performance.units.tokens',
};

interface FolderWatch {
  paused: boolean;
  watchedCount: number;
}

/** Hardware as detected, the limits in force with what each really does, and the background switches. */
export function PerformanceSection() {
  const { t, fmt } = useI18n();
  const cfg = useSettings();
  const system = useApi<SystemInfo>('/api/system');
  const [draft, setDraft] = useState<Partial<Record<keyof Limits, string>>>({});
  const [invalid, setInvalid] = useState<string | undefined>();
  const [watch, setWatch] = useState<FolderWatch | null>(null);

  useEffect(() => {
    api<FolderWatch>('/api/folder-watch')
      .then(setWatch)
      .catch(() => setWatch(null));
  }, []);

  if (cfg.failure || system.failure) return <ErrorNotice error={cfg.failure ?? system.failure} onRetry={() => void Promise.all([cfg.reload(), system.reload()])} />;
  if (!cfg.data || !system.data) {
    return (
      <div role="status" aria-label={t('settings.performance.detecting')}>
        <Skeleton className="h-56 w-full" />
      </div>
    );
  }

  const s = system.data;
  const hw = s.hardware;
  const settings = cfg.data.settings;
  const gb = (mb: number) => fmt.bytes(mb * 1_000_000);

  const saveLimits = async () => {
    const limits: Record<string, number | null> = {};
    for (const field of FIELDS) {
      const raw = draft[field.key];
      if (raw === undefined) continue;
      if (raw.trim() === '') {
        limits[field.key] = null;
        continue;
      }
      const value = Number(raw);
      if (!Number.isInteger(value) || value < field.min || value > field.max) {
        setInvalid(t('settings.performance.fieldInvalid', { label: t(`settings.performance.fields.${field.key}` as MessageKey), min: field.min, max: field.max }));
        return;
      }
      limits[field.key] = value;
    }
    setInvalid(undefined);
    if (await cfg.save({ limits })) {
      setDraft({});
      await system.reload();
    }
  };

  return (
    <>
      <Card>
        <div className="flex items-start justify-between gap-2">
          <h3 className="text-fg text-base font-semibold">{t('settings.performance.computer')}</h3>
          <Button size="sm" busy={system.loading} icon={<RefreshCw size={14} aria-hidden />} onClick={() => void system.reload(true)}>
            {t('settings.performance.detect')}
          </Button>
        </div>
        <dl className="mt-3 grid grid-cols-1 gap-x-4 gap-y-2 text-sm sm:grid-cols-[11rem_1fr]">
          <dt className="text-fg-muted">{t('settings.performance.system')}</dt>
          <dd>
            {hw.osName} {hw.osVersion} · {hw.arch}
          </dd>
          <dt className="text-fg-muted">{t('settings.performance.processor')}</dt>
          <dd>
            {hw.cpu.model || t('settings.performance.unknownCpu')} ·{' '}
            {hw.cpu.physicalCores ? t('settings.performance.cores', { cores: hw.cpu.physicalCores, threads: hw.cpu.logicalCores }) : t('settings.performance.threadsOnly', { threads: hw.cpu.logicalCores })}
          </dd>
          <dt className="text-fg-muted">{t('settings.performance.ram')}</dt>
          <dd>{t('settings.performance.ramValue', { total: gb(hw.memory.totalMb), free: gb(s.resources.availableMb) })}</dd>
          <dt className="text-fg-muted">{t('settings.performance.graphics')}</dt>
          <dd>
            {hw.gpus.length === 0 && t('settings.performance.noGpu')}
            {hw.gpus.map((g, i) => (
              <div key={i}>
                {g.name} · {g.dedicatedMemoryMb ? t('settings.performance.dedicated', { size: gb(g.dedicatedMemoryMb) }) : g.integrated ? t('settings.performance.integrated') : t('settings.performance.gpuUnknown')}
              </div>
            ))}
          </dd>
          <dt className="text-fg-muted">{t('settings.performance.acceleration')}</dt>
          <dd>
            {hw.acceleration.kind in ACCEL ? t(ACCEL[hw.acceleration.kind]!) : hw.acceleration.kind}
            {!hw.acceleration.certain && hw.acceleration.kind !== 'cpu' ? ` (${t('settings.performance.accelUnconfirmed')})` : ''}
          </dd>
          {hw.disk && (
            <>
              <dt className="text-fg-muted">{t('settings.performance.disk')}</dt>
              <dd>{gb(hw.disk.freeMb)}</dd>
            </>
          )}
          <dt className="text-fg-muted">{t('settings.performance.room')}</dt>
          <dd>
            {t('settings.performance.roomValue', { ram: gb(Math.max(0, s.resources.modelBudgetRamMb)) })}
            {s.resources.modelBudgetVramMb > 0 ? ` · ${t('settings.performance.roomVram', { vram: gb(s.resources.modelBudgetVramMb) })}` : ''}
          </dd>
        </dl>
        {s.resources.pressure !== 'ok' && (
          <Notice tone="warning" className="mt-3">
            {s.resources.pressure === 'critical' ? t('settings.performance.pressureCritical') : t('settings.performance.pressureLow')}
          </Notice>
        )}
        {hw.warnings.length > 0 && (
          <details className="mt-3">
            <summary className="text-fg-muted cursor-pointer text-sm">{t('common.technicalDetails')}</summary>
            <ul className="text-fg-muted mt-1 list-disc pl-5 text-xs" lang="en">
              <li>{hw.acceleration.note}</li>
              {hw.warnings.map((w, i) => (
                <li key={i}>{w}</li>
              ))}
            </ul>
          </details>
        )}
      </Card>

      <Card className="mt-4">
        <h3 className="text-fg text-base font-semibold">{t('settings.performance.limits')}</h3>
        <div className="mt-3 flex flex-col gap-4">
          {FIELDS.map((field) => {
            const stored = settings.limits[field.key];
            const effective = cfg.data!.effectiveLimits[field.key];
            const id = `limit-${field.key}`;
            const label = t(`settings.performance.fields.${field.key}` as MessageKey);
            return (
              <div key={field.key} className="flex flex-col gap-1 sm:flex-row sm:items-start sm:justify-between sm:gap-6">
                <div className="min-w-0 sm:max-w-md">
                  <label htmlFor={id} className="text-fg text-base font-medium">
                    {label}
                  </label>
                  <p id={`${id}-hint`} className="text-fg-muted mt-0.5 text-xs" lang="en">
                    {s.limits.enforcement[field.key]}
                  </p>
                </div>
                <div className="flex shrink-0 items-center gap-2">
                  <Input
                    id={id}
                    type="number"
                    inputMode="numeric"
                    min={field.min}
                    max={field.max}
                    aria-describedby={`${id}-hint`}
                    placeholder={effective === null ? t('settings.automatic') : t('settings.automaticValue', { value: String(effective) })}
                    value={draft[field.key] ?? (stored === null ? '' : String(stored))}
                    onChange={(event) => setDraft((d) => ({ ...d, [field.key]: event.target.value }))}
                    className="w-40"
                  />
                  <span className="text-fg-muted w-24 text-sm">{t(UNIT_KEY[field.unit])}</span>
                </div>
              </div>
            );
          })}
        </div>
        {invalid && (
          <p role="alert" className="text-danger mt-3 text-sm">
            {invalid}
          </p>
        )}
        <div className="mt-4">
          <Button variant="primary" busy={cfg.saving} disabled={Object.keys(draft).length === 0} onClick={() => void saveLimits()}>
            {t('settings.performance.saveLimits')}
          </Button>
        </div>
        <p className="text-fg-muted mt-3 text-sm">{t('settings.performance.truth')}</p>
      </Card>

      <Card className="mt-4">
        <Rows>
          <Switch checked={settings.backgroundPaused} disabled={cfg.saving} onChange={(backgroundPaused) => void cfg.save({ backgroundPaused })} label={t('settings.performance.background')} description={t('settings.performance.backgroundHint')} data-testid="settings-background-paused" />
          {watch && (
            <Switch
              checked={watch.paused}
              onChange={(paused) => {
                void api<FolderWatch>('/api/folder-watch', { method: 'POST', body: { paused } })
                  .then(setWatch)
                  .catch(() => {});
              }}
              label={t('settings.performance.folderWatch')}
              description={t('settings.performance.folderWatchHint', { count: watch.watchedCount })}
            />
          )}
        </Rows>
      </Card>
    </>
  );
}

const ACCEL: Record<string, MessageKey> = {
  'nvidia-cuda': 'settings.performance.accelNames.nvidia-cuda',
  amd: 'settings.performance.accelNames.amd',
  'apple-metal': 'settings.performance.accelNames.apple-metal',
  cpu: 'settings.performance.accelNames.cpu',
};
