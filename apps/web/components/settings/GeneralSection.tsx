'use client';

import { FolderOpen } from 'lucide-react';
import { useEffect, useState } from 'react';
import { desktop, type DesktopShellSettings } from '../../lib/client/desktop';
import { useI18n } from '../../lib/i18n/client';
import { ContrastSwitch, LanguagePicker, ThemePicker } from '../shell/Preferences';
import { Button, Card, Rows, Select, Switch } from '../ui';
import { SettingRow, useSettings } from './shared';

export function GeneralSection() {
  const { t } = useI18n();
  return (
    <>
      <Card>
        <Rows>
          <SettingRow label={t('settings.general.language')} hint={t('settings.general.languageHint')}>
            <LanguagePicker />
          </SettingRow>
          <ReplyLanguageRow />
          <SettingRow label={t('settings.general.theme')} hint={t('settings.general.themeHint')}>
            <ThemePicker />
          </SettingRow>
          <div>
            <ContrastSwitch />
            <p className="text-fg-muted mt-0.5 max-w-md text-sm">{t('settings.general.contrastHint')}</p>
          </div>
        </Rows>
      </Card>
      <DesktopSettings />
    </>
  );
}

/** The language of the assistant's replies, stored on the server beside the other settings; independent of the interface language. */
function ReplyLanguageRow() {
  const { t } = useI18n();
  const cfg = useSettings();
  const value = cfg.data?.settings.replyLanguage ?? 'auto';
  return (
    <SettingRow label={t('settings.general.replyLanguage')} hint={t('settings.general.replyLanguageHint')} htmlFor="set-reply-language">
      <Select
        id="set-reply-language"
        aria-describedby="set-reply-language-hint"
        className="w-56 sm:w-72"
        value={value}
        disabled={!cfg.data || cfg.saving}
        onChange={(event) => void cfg.save({ replyLanguage: event.target.value as typeof value })}
        data-testid="settings-reply-language"
      >
        <option value="auto">{t('settings.general.replyLanguageAuto')}</option>
        <option value="et">{t('settings.general.replyLanguageEt')}</option>
        <option value="en">{t('settings.general.replyLanguageEn')}</option>
      </Select>
    </SettingRow>
  );
}

/** Start-up, notification-area and notification settings. Rendered only inside the desktop application, which is what carries them out. */
function DesktopSettings() {
  const { t } = useI18n();
  const [shell, setShell] = useState<DesktopShellSettings | null>(null);

  useEffect(() => {
    const bridge = desktop();
    if (!bridge) return;
    let live = true;
    bridge
      .getSettings()
      .then((value) => {
        if (live) setShell(value);
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, []);

  const bridge = desktop();
  if (!bridge || !shell) return null;
  const update = (patch: Partial<DesktopShellSettings>) => {
    void bridge
      .updateSettings(patch)
      .then(setShell)
      .catch(() => {});
  };

  return (
    <Card className="mt-4" data-testid="desktop-settings">
      <h3 className="text-fg mb-3 text-base font-semibold">{t('settings.general.desktopTitle')}</h3>
      <Rows>
        <Switch checked={shell.launchAtStartup} onChange={(launchAtStartup) => update({ launchAtStartup })} label={t('settings.general.launchAtStartup')} />
        <Switch checked={shell.tray} onChange={(tray) => update(tray ? { tray } : { tray, closeToTray: false })} label={t('settings.general.tray')} description={t('settings.general.trayHint')} />
        <Switch checked={shell.closeToTray} disabled={!shell.tray} onChange={(closeToTray) => update({ closeToTray })} label={t('settings.general.closeToTray')} description={t('settings.general.closeToTrayHint')} />
        <Switch checked={shell.notifications} onChange={(notifications) => update({ notifications })} label={t('settings.general.notifications')} description={t('settings.general.notificationsHint')} />
        <Switch checked={shell.manageOllama} onChange={(manageOllama) => update({ manageOllama })} label={t('settings.general.manageOllama')} description={t('settings.general.manageOllamaHint')} />
        <div>
          <Button icon={<FolderOpen size={16} aria-hidden />} onClick={() => void bridge.showLogFolder()}>
            {t('settings.general.openLogs')}
          </Button>
        </div>
      </Rows>
    </Card>
  );
}
