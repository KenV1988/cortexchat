'use client';

import Link from 'next/link';
import type { MessageKey } from '../../lib/i18n';
import { useI18n } from '../../lib/i18n/client';
import { Card, ErrorNotice, Rows, Select, Skeleton, Switch } from '../ui';
import { NumberSetting, SettingRow, useSettings } from './shared';

export function MemorySection() {
  const { t } = useI18n();
  const cfg = useSettings();
  if (cfg.failure) return <ErrorNotice error={cfg.failure} onRetry={() => void cfg.reload()} />;
  if (!cfg.data) return <Skeleton className="h-40 w-full" />;
  const memory = cfg.data.settings.memory;
  const save = (patch: Partial<typeof memory>) => void cfg.save({ memory: patch });

  return (
    <Card>
      <Rows>
        <SettingRow label={t('settings.memory.mode')} hint={t('settings.memory.modeHint')} htmlFor="set-memory-mode">
          <Select id="set-memory-mode" aria-describedby="set-memory-mode-hint" className="w-56 sm:w-72" value={memory.mode} disabled={cfg.saving} onChange={(event) => save({ mode: event.target.value as typeof memory.mode })} data-testid="settings-memory-mode">
            {(['normal', 'read_only', 'disabled'] as const).map((id) => (
              <option key={id} value={id}>
                {t(`settings.memory.modeNames.${id}` as MessageKey)}
              </option>
            ))}
          </Select>
        </SettingRow>
        <Switch checked={memory.autoExtract} disabled={cfg.saving || memory.mode !== 'normal'} onChange={(autoExtract) => save({ autoExtract })} label={t('settings.memory.autoExtract')} description={t('settings.memory.autoExtractHint')} />
        <Switch checked={memory.recallMessages} disabled={cfg.saving || memory.mode === 'disabled'} onChange={(recallMessages) => save({ recallMessages })} label={t('settings.memory.recallMessages')} description={t('settings.memory.recallMessagesHint')} />
        <SettingRow label={t('settings.memory.sensitive')} htmlFor="set-memory-sensitive">
          <Select id="set-memory-sensitive" className="w-56" value={memory.sensitive} disabled={cfg.saving} onChange={(event) => save({ sensitive: event.target.value as typeof memory.sensitive })}>
            {(['ask', 'never', 'store'] as const).map((id) => (
              <option key={id} value={id}>
                {t(`settings.memory.sensitiveNames.${id}` as MessageKey)}
              </option>
            ))}
          </Select>
        </SettingRow>
        <SettingRow label={t('settings.memory.tokenBudget')} hint={t('settings.memory.tokenBudgetHint')} htmlFor="set-memory-budget">
          <NumberSetting id="set-memory-budget" value={memory.tokenBudget} min={100} max={8000} invalidText={t('settings.memory.numberInvalid', { min: 100, max: 8000 })} disabled={cfg.saving} onSave={(value) => value !== null && save({ tokenBudget: value })} />
        </SettingRow>
        <SettingRow label={t('settings.memory.archive')} hint={t('settings.memory.archiveHint')} htmlFor="set-memory-archive">
          <NumberSetting id="set-memory-archive" value={memory.archiveUnusedAfterDays} min={0} max={3650} unit={t('settings.memory.days')} invalidText={t('settings.memory.numberInvalid', { min: 0, max: 3650 })} disabled={cfg.saving} onSave={(value) => value !== null && save({ archiveUnusedAfterDays: value })} />
        </SettingRow>
        <div className="text-fg-muted flex flex-col gap-1 text-sm">
          <p>{t('settings.memory.isolation')}</p>
          <p>{t('settings.memory.temporary')}</p>
          <Link href="/memory" className="text-accent-fg mt-1 text-base font-medium underline underline-offset-2">
            {t('settings.memory.openCenter')}
          </Link>
        </div>
      </Rows>
    </Card>
  );
}
