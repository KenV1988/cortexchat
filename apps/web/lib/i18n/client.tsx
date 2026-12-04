'use client';

import { useRouter } from 'next/navigation';
import { createContext, useCallback, useContext, useMemo, useState } from 'react';
import {
  createTranslator,
  dateGroup,
  formatBytes,
  formatDate,
  formatDuration,
  formatNumber,
  formatPercent,
  formatRelative,
  LANG_COOKIE,
  type DateStyle,
  type Lang,
  type Translate,
} from './index';

export interface Formatters {
  number: (value: number, options?: Intl.NumberFormatOptions) => string;
  percent: (fraction: number, digits?: number) => string;
  bytes: (bytes: number) => string;
  date: (value: Date | string | number, style?: DateStyle) => string;
  relative: (value: Date | string | number) => string;
  duration: (ms: number) => string;
}

interface I18nValue {
  lang: Lang;
  t: Translate;
  fmt: Formatters;
  setLang: (lang: Lang) => void;
}

const I18nContext = createContext<I18nValue | null>(null);

function build(lang: Lang, setLang: (lang: Lang) => void): I18nValue {
  return {
    lang,
    setLang,
    t: createTranslator(lang),
    fmt: {
      number: (value, options) => formatNumber(lang, value, options),
      percent: (fraction, digits) => formatPercent(lang, fraction, digits),
      bytes: (bytes) => formatBytes(lang, bytes),
      date: (value, style) => formatDate(lang, value, style),
      relative: (value) => formatRelative(lang, value),
      duration: (ms) => formatDuration(lang, ms),
    },
  };
}

export function I18nProvider({ lang: initial, children }: { lang: Lang; children: React.ReactNode }) {
  const [lang, setLangState] = useState<Lang>(initial);
  const router = useRouter();

  const setLang = useCallback(
    (next: Lang) => {
      // The cookie is what the server reads; one year, this site only.
      document.cookie = `${LANG_COOKIE}=${next}; path=/; max-age=31536000; samesite=lax`;
      document.documentElement.lang = next;
      setLangState(next);
      router.refresh();
    },
    [router],
  );

  const value = useMemo(() => build(lang, setLang), [lang, setLang]);
  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

/** Translation, formatting and the language switch. Works without a provider (English) so components can be tested alone. */
export function useI18n(): I18nValue {
  return useContext(I18nContext) ?? FALLBACK;
}

export function useT(): Translate {
  return useI18n().t;
}

const FALLBACK = build('en', () => {});

export { dateGroup };
