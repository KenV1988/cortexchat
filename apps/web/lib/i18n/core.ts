/**
 * Localization core: no React, no Next — usable on the server, in the
 * browser and in tests. English is the source language and the fallback.
 * See docs/LOCALIZATION.md.
 */

export const LANGS = ['en', 'et'] as const;
export type Lang = (typeof LANGS)[number];
export const DEFAULT_LANG: Lang = 'en';
export const LANG_COOKIE = 'cortexchat-lang';
export const LANG_NAMES: Record<Lang, string> = { en: 'English', et: 'Eesti' };

/** A message is a string, or forms chosen by the count's plural category. */
export interface PluralMessage {
  zero?: string;
  one: string;
  other: string;
}
export type Message = string | PluralMessage;
export interface Dict {
  [key: string]: Message | Dict;
}

/** The same keys as `T`, with any message text. Used to type a translation. */
export type Shape<T> = {
  [K in keyof T]: T[K] extends string ? string : T[K] extends PluralMessage ? PluralMessage : Shape<T[K]>;
};

type Join<K, P> = K extends string ? (P extends string ? `${K}.${P}` : never) : never;
/** Every dotted path to a message in `T`. */
export type KeyOf<T> = {
  [K in keyof T]: T[K] extends string | PluralMessage ? (K extends string ? K : never) : Join<K, KeyOf<T[K]>>;
}[keyof T];

export type Params = Record<string, string | number>;

export function isLang(value: unknown): value is Lang {
  return typeof value === 'string' && (LANGS as readonly string[]).includes(value);
}

/** First supported language in an Accept-Language header or a list of browser languages. */
export function pickLang(preferred: string | readonly string[] | null | undefined): Lang {
  if (!preferred) return DEFAULT_LANG;
  const list =
    typeof preferred === 'string'
      ? preferred
          .split(',')
          .map((part) => {
            const [tag, q] = part.trim().split(';q=');
            return { tag: tag ?? '', q: q === undefined ? 1 : Number(q) };
          })
          .filter((entry) => entry.tag && !Number.isNaN(entry.q))
          .sort((a, b) => b.q - a.q)
          .map((entry) => entry.tag)
      : preferred;
  for (const tag of list) {
    const base = tag.toLowerCase().split('-')[0];
    if (isLang(base)) return base;
  }
  return DEFAULT_LANG;
}

function isPlural(value: unknown): value is PluralMessage {
  return typeof value === 'object' && value !== null && typeof (value as PluralMessage).other === 'string' && typeof (value as PluralMessage).one === 'string';
}

export function lookup(dict: Dict, key: string): Message | undefined {
  let node: Message | Dict | undefined = dict;
  for (const part of key.split('.')) {
    if (typeof node !== 'object' || node === null || isPlural(node)) return undefined;
    node = (node as Dict)[part];
  }
  return typeof node === 'string' || isPlural(node) ? node : undefined;
}

const pluralRules = new Map<Lang, Intl.PluralRules>();
function pluralCategory(lang: Lang, count: number): Intl.LDMLPluralRule {
  let rules = pluralRules.get(lang);
  if (!rules) {
    rules = new Intl.PluralRules(lang);
    pluralRules.set(lang, rules);
  }
  return rules.select(count);
}

export function format(lang: Lang, message: Message, params?: Params): string {
  let text: string;
  if (typeof message === 'string') text = message;
  else {
    const count = typeof params?.count === 'number' ? params.count : Number(params?.count ?? 0);
    if (count === 0 && message.zero !== undefined) text = message.zero;
    else text = pluralCategory(lang, count) === 'one' ? message.one : message.other;
  }
  if (!params) return text;
  return text.replace(/\{(\w+)\}/g, (whole, name: string) => {
    const value = params[name];
    if (value === undefined) return whole;
    return typeof value === 'number' ? formatNumber(lang, value) : value;
  });
}

/** Translate `key`; falls back to English, then to the key itself. */
export function translate(dicts: Record<Lang, Dict>, lang: Lang, key: string, params?: Params): string {
  const message = lookup(dicts[lang], key) ?? lookup(dicts[DEFAULT_LANG], key);
  return message === undefined ? key : format(lang, message, params);
}

/** Every dotted message key in a dictionary. */
export function keysOf(dict: Dict, prefix = ''): string[] {
  const keys: string[] = [];
  for (const [name, value] of Object.entries(dict)) {
    const key = prefix ? `${prefix}.${name}` : name;
    if (typeof value === 'string' || isPlural(value)) keys.push(key);
    else keys.push(...keysOf(value, key));
  }
  return keys;
}

/** Placeholder names used by a message, e.g. `{count}` → count. */
export function placeholdersOf(message: Message): string[] {
  const texts = typeof message === 'string' ? [message] : [message.zero ?? '', message.one, message.other];
  const names = new Set<string>();
  for (const text of texts) for (const match of text.matchAll(/\{(\w+)\}/g)) names.add(match[1]!);
  return [...names].sort();
}

// ---- Locale-sensitive formatting -------------------------------------------

const LOCALE: Record<Lang, string> = { en: 'en-GB', et: 'et-EE' };
export function localeOf(lang: Lang): string {
  return LOCALE[lang];
}

const numberFormats = new Map<string, Intl.NumberFormat>();
function numberFormat(lang: Lang, options: Intl.NumberFormatOptions): Intl.NumberFormat {
  const id = `${lang}:${JSON.stringify(options)}`;
  let instance = numberFormats.get(id);
  if (!instance) {
    instance = new Intl.NumberFormat(LOCALE[lang], options);
    numberFormats.set(id, instance);
  }
  return instance;
}

export function formatNumber(lang: Lang, value: number, options: Intl.NumberFormatOptions = {}): string {
  return numberFormat(lang, { maximumFractionDigits: 2, ...options }).format(value);
}

export function formatPercent(lang: Lang, fraction: number, digits = 0): string {
  return numberFormat(lang, { style: 'percent', maximumFractionDigits: digits }).format(fraction);
}

const BYTE_UNITS = ['B', 'kB', 'MB', 'GB', 'TB'] as const;
/** Decimal units (1 kB = 1000 B), as file managers on Windows label download sizes loosely; exact enough for display. */
export function formatBytes(lang: Lang, bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '—';
  let value = bytes;
  let unit = 0;
  while (value >= 1000 && unit < BYTE_UNITS.length - 1) {
    value /= 1000;
    unit += 1;
  }
  const digits = unit === 0 || value >= 100 ? 0 : value >= 10 ? 1 : 2;
  return `${formatNumber(lang, value, { maximumFractionDigits: digits })} ${BYTE_UNITS[unit]}`;
}

export type DateStyle = 'date' | 'time' | 'datetime' | 'day';
const DATE_OPTIONS: Record<DateStyle, Intl.DateTimeFormatOptions> = {
  date: { year: 'numeric', month: 'short', day: 'numeric' },
  time: { hour: '2-digit', minute: '2-digit' },
  datetime: { year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' },
  day: { weekday: 'long', month: 'long', day: 'numeric' },
};
export function formatDate(lang: Lang, value: Date | string | number, style: DateStyle = 'date', timeZone?: string): string {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return '—';
  return new Intl.DateTimeFormat(LOCALE[lang], { ...DATE_OPTIONS[style], ...(timeZone ? { timeZone } : {}) }).format(date);
}

/** "3 minutes ago", "in 2 days". */
export function formatRelative(lang: Lang, value: Date | string | number, now: number = Date.now()): string {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return '—';
  const seconds = Math.round((date.getTime() - now) / 1000);
  const abs = Math.abs(seconds);
  const rtf = new Intl.RelativeTimeFormat(LOCALE[lang], { numeric: 'auto' });
  if (abs < 45) return rtf.format(0, 'second');
  if (abs < 3600) return rtf.format(Math.round(seconds / 60), 'minute');
  if (abs < 86400) return rtf.format(Math.round(seconds / 3600), 'hour');
  if (abs < 86400 * 30) return rtf.format(Math.round(seconds / 86400), 'day');
  return formatDate(lang, date, 'date');
}

/** A length of time: "45 s", "3 min 20 s", "1 h 5 min". Unit symbols are the same in both languages. */
export function formatDuration(lang: Lang, ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return '—';
  if (ms < 1000) return `${formatNumber(lang, Math.round(ms))} ms`;
  const total = Math.round(ms / 1000);
  const h = Math.floor(total / 3600);
  const min = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) return `${h} h ${min} min`;
  if (min > 0) return `${min} min ${s} s`;
  return `${s} s`;
}

/** Which calendar bucket a date belongs to, for grouping lists. */
export type DateGroup = 'today' | 'yesterday' | 'week' | 'month' | 'older';
export function dateGroup(value: Date | string | number, now: Date = new Date()): DateGroup {
  const date = value instanceof Date ? value : new Date(value);
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const t = date.getTime();
  if (t >= startOfToday) return 'today';
  if (t >= startOfToday - 86400_000) return 'yesterday';
  if (t >= startOfToday - 7 * 86400_000) return 'week';
  if (t >= startOfToday - 30 * 86400_000) return 'month';
  return 'older';
}
