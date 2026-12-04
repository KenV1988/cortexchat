'use client';

import { Monitor, Moon, Sun } from 'lucide-react';
import { useEffect, useState } from 'react';
import { applyTheme, readContrast, readTheme, saveContrast, saveTheme, type ThemeChoice } from '../../lib/client/theme';
import { LANG_NAMES, LANGS, type Lang } from '../../lib/i18n';
import { useI18n } from '../../lib/i18n/client';
import { Segmented, Switch } from '../ui';

/** Follows the operating system while the choice is "System". */
export function useTheme(): { theme: ThemeChoice; setTheme: (choice: ThemeChoice) => void; contrast: boolean; setContrast: (more: boolean) => void } {
  const [theme, setThemeState] = useState<ThemeChoice>('system');
  const [contrast, setContrastState] = useState(false);

  useEffect(() => {
    setThemeState(readTheme());
    setContrastState(readContrast());
    const media = window.matchMedia('(prefers-color-scheme: dark)');
    const onChange = () => applyTheme(readTheme(), readContrast());
    media.addEventListener('change', onChange);
    return () => media.removeEventListener('change', onChange);
  }, []);

  return {
    theme,
    contrast,
    setTheme: (choice) => {
      saveTheme(choice);
      setThemeState(choice);
      applyTheme(choice, readContrast());
    },
    setContrast: (more) => {
      saveContrast(more);
      setContrastState(more);
      applyTheme(readTheme(), more);
    },
  };
}

export function ThemePicker({ size = 'md' }: { size?: 'sm' | 'md' }) {
  const { t } = useI18n();
  const { theme, setTheme } = useTheme();
  return (
    <Segmented<ThemeChoice>
      label={t('shell.theme.label')}
      size={size}
      value={theme}
      onChange={setTheme}
      options={[
        { value: 'light', label: t('shell.theme.light'), icon: <Sun size={14} aria-hidden /> },
        { value: 'dark', label: t('shell.theme.dark'), icon: <Moon size={14} aria-hidden /> },
        { value: 'system', label: t('shell.theme.system'), icon: <Monitor size={14} aria-hidden /> },
      ]}
    />
  );
}

export function ContrastSwitch() {
  const { t } = useI18n();
  const { contrast, setContrast } = useTheme();
  return <Switch checked={contrast} onChange={setContrast} label={t('shell.theme.contrast')} data-testid="contrast-switch" />;
}

export function LanguagePicker({ size = 'md' }: { size?: 'sm' | 'md' }) {
  const { t, lang, setLang } = useI18n();
  return <Segmented<Lang> label={t('shell.language.label')} size={size} value={lang} onChange={setLang} options={LANGS.map((code) => ({ value: code, label: LANG_NAMES[code] }))} />;
}
