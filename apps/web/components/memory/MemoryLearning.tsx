'use client';

import { ShieldCheck } from 'lucide-react';
import type { MessageKey } from '../../lib/i18n';
import { useI18n } from '../../lib/i18n/client';
import { NumberSetting, SettingRow, useSettings } from '../settings/shared';
import { Card, ErrorNotice, Rows, Select, Skeleton, Switch } from '../ui';

/**
 * The memory settings, the same ones as Settings → Memory, next to the
 * memories they govern. Saving goes through `PUT /api/settings`.
 */
export function MemoryLearning({ onChanged }: { onChanged: () => void }) {
  const { t } = useI18n();
  const cfg = useSettings();
  if (cfg.failure) return <ErrorNotice error={cfg.failure} onRetry={() => void cfg.reload()} />;
  if (!cfg.data) return <Skeleton className="h-64 w-full" />;
  const memory = cfg.data.settings.memory;
  const save = (patch: Partial<typeof memory>) =>
    void cfg.save({ memory: patch }).then((ok) => {
      if (ok) onChanged();
    });

  return (
    <div className="flex max-w-3xl flex-col gap-4" data-testid="memory-learning">
      <p className="text-fg-muted text-sm">{t('memory.learning.intro')}</p>
      <Card>
        <Rows>
          <SettingRow
            label={t('settings.memory.mode')}
            hint={t('settings.memory.modeHint')}
            htmlFor="mem-mode"
          >
            <Select
              id="mem-mode"
              aria-describedby="mem-mode-hint"
              className="w-full sm:w-72"
              value={memory.mode}
              disabled={cfg.saving}
              onChange={(e) => save({ mode: e.target.value as typeof memory.mode })}
              data-testid="memory-mode"
            >
              {(['normal', 'read_only', 'disabled'] as const).map((id) => (
                <option key={id} value={id}>
                  {t(`settings.memory.modeNames.${id}` as MessageKey)}
                </option>
              ))}
            </Select>
          </SettingRow>
          <Switch
            checked={memory.autoExtract}
            disabled={cfg.saving || memory.mode !== 'normal'}
            onChange={(autoExtract) => save({ autoExtract })}
            label={t('settings.memory.autoExtract')}
            description={t('settings.memory.autoExtractHint')}
            data-testid="memory-auto-extract"
          />
          <Switch
            checked={memory.recallMessages}
            disabled={cfg.saving || memory.mode === 'disabled'}
            onChange={(recallMessages) => save({ recallMessages })}
            label={t('settings.memory.recallMessages')}
            description={t('settings.memory.recallMessagesHint')}
          />
          <SettingRow label={t('settings.memory.sensitive')} htmlFor="mem-sensitive">
            <Select
              id="mem-sensitive"
              className="w-full sm:w-56"
              value={memory.sensitive}
              disabled={cfg.saving}
              onChange={(e) => save({ sensitive: e.target.value as typeof memory.sensitive })}
            >
              {(['ask', 'never', 'store'] as const).map((id) => (
                <option key={id} value={id}>
                  {t(`settings.memory.sensitiveNames.${id}` as MessageKey)}
                </option>
              ))}
            </Select>
          </SettingRow>
          <SettingRow
            label={t('settings.memory.tokenBudget')}
            hint={t('settings.memory.tokenBudgetHint')}
            htmlFor="mem-budget"
          >
            <NumberSetting
              id="mem-budget"
              value={memory.tokenBudget}
              min={100}
              max={8000}
              invalidText={t('settings.memory.numberInvalid', { min: 100, max: 8000 })}
              disabled={cfg.saving}
              onSave={(value) => value !== null && save({ tokenBudget: value })}
            />
          </SettingRow>
          <SettingRow
            label={t('settings.memory.archive')}
            hint={t('settings.memory.archiveHint')}
            htmlFor="mem-archive"
          >
            <NumberSetting
              id="mem-archive"
              value={memory.archiveUnusedAfterDays}
              min={0}
              max={3650}
              unit={t('settings.memory.days')}
              invalidText={t('settings.memory.numberInvalid', { min: 0, max: 3650 })}
              disabled={cfg.saving}
              onSave={(value) => value !== null && save({ archiveUnusedAfterDays: value })}
            />
          </SettingRow>
        </Rows>
      </Card>
      <div className="text-fg-muted flex gap-2 text-sm">
        <ShieldCheck size={16} aria-hidden className="text-success mt-0.5 shrink-0" />
        <div className="flex flex-col gap-1">
          <p>{t('memory.learning.privacy')}</p>
          <p>{t('settings.memory.isolation')}</p>
          <p>{t('settings.memory.temporary')}</p>
        </div>
      </div>
    </div>
  );
}
