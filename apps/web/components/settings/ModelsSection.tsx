'use client';

import { CircleCheck, TriangleAlert } from 'lucide-react';
import Link from 'next/link';
import type { Mode, ModelsInfo, SystemInfo } from '../../lib/client/api';
import type { MessageKey } from '../../lib/i18n';
import { useI18n } from '../../lib/i18n/client';
import { useApi } from '../system/useApi';
import { Card, ErrorNotice, Rows, Select, Skeleton } from '../ui';
import { NumberSetting, SettingRow, useSettings } from './shared';

const MODE_IDS: Mode[] = ['auto', 'fast', 'balanced', 'deep', 'coding', 'private'];

export function ModelsSection() {
  const { t } = useI18n();
  const cfg = useSettings();
  const system = useApi<SystemInfo>('/api/system');
  const models = useApi<ModelsInfo>('/api/models');

  if (cfg.failure || system.failure) return <ErrorNotice error={cfg.failure ?? system.failure} onRetry={() => void Promise.all([cfg.reload(), system.reload()])} />;
  if (!cfg.data || !system.data) return <Skeleton className="h-40 w-full" />;

  const settings = cfg.data.settings;
  const ollama = system.data.runtimes.ollama;
  const usable = (models.data?.models ?? []).filter((m) => m.available && !m.disabled);

  return (
    <Card>
      <Rows>
        <SettingRow label={t('settings.models.runtime')}>
          <div className="text-sm sm:text-right" data-testid="settings-runtime">
            {ollama.reachable ? (
              <p className="text-fg flex items-center gap-1.5 sm:justify-end">
                <CircleCheck size={14} className="text-success" aria-hidden />
                {ollama.version ? t('settings.models.runtimeRunning', { version: ollama.version }) : t('settings.models.runtimeRunningNoVersion')}
              </p>
            ) : (
              <p className="text-warning flex items-center gap-1.5 font-medium sm:justify-end">
                <TriangleAlert size={14} aria-hidden />
                {t('settings.models.runtimeDown')}
              </p>
            )}
            <p className="text-fg-muted">{t('settings.models.installed', { count: ollama.installedModels })}</p>
            {ollama.loadedModels.length > 0 && <p className="text-fg-muted font-mono text-xs">{t('settings.models.inMemory', { models: ollama.loadedModels.join(', ') })}</p>}
          </div>
        </SettingRow>

        <SettingRow label={t('settings.models.mode')} hint={t('settings.models.modeHint')} htmlFor="set-mode">
          <Select id="set-mode" aria-describedby="set-mode-hint" className="w-56" value={settings.mode} disabled={cfg.saving} onChange={(event) => void cfg.save({ mode: event.target.value })}>
            {MODE_IDS.filter((id) => id !== 'private' || !cfg.data!.localOnlyByEnvironment).map((id) => (
              <option key={id} value={id}>
                {t(`settings.models.modeNames.${id}` as MessageKey)}
              </option>
            ))}
          </Select>
        </SettingRow>

        <SettingRow label={t('settings.models.defaultModel')} hint={t('settings.models.defaultModelHint')} htmlFor="set-default-model">
          <Select
            id="set-default-model"
            aria-describedby="set-default-model-hint"
            className="w-56 sm:w-72"
            value={settings.defaultModel ?? ''}
            disabled={cfg.saving}
            onChange={(event) => void cfg.save({ defaultModel: event.target.value || null })}
          >
            <option value="">{t('settings.models.defaultAuto')}</option>
            {usable.map((m) => (
              <option key={m.key} value={m.key} disabled={m.hosted && cfg.data!.localOnly}>
                {m.id}
                {m.hosted ? ` (${t('settings.models.cloudTag')})` : ''}
              </option>
            ))}
          </Select>
        </SettingRow>

        <SettingRow label={t('settings.models.context')} hint={t('settings.models.contextHint')} htmlFor="set-context">
          <NumberSetting
            id="set-context"
            value={settings.contextTarget}
            min={2048}
            max={131072}
            nullable
            placeholder={t('settings.automatic')}
            invalidText={t('settings.models.contextInvalid')}
            disabled={cfg.saving}
            onSave={(contextTarget) => void cfg.save({ contextTarget })}
          />
        </SettingRow>

        <div className="flex flex-wrap gap-x-5 gap-y-1 text-base">
          <Link href="/models" className="text-accent-fg font-medium underline underline-offset-2">
            {t('settings.models.openModels')}
          </Link>
          <Link href="/setup" className="text-accent-fg underline underline-offset-2">
            {t('settings.models.runSetup')}
          </Link>
        </div>
      </Rows>
    </Card>
  );
}
