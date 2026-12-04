import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { createTranslator, DICTS, format, formatBytes, formatDate, formatDuration, formatNumber, keysOf, LANGS, lookup, pickLang, placeholdersOf, translate } from '../index';

const en = DICTS.en;

describe('translation resources', () => {
  for (const lang of LANGS.filter((l) => l !== 'en')) {
    it(`${lang} has exactly the English keys`, () => {
      const source = keysOf(en).sort();
      const target = keysOf(DICTS[lang]).sort();
      expect(target.filter((k) => !source.includes(k)), 'keys that do not exist in English').toEqual([]);
      expect(source.filter((k) => !target.includes(k)), 'keys missing a translation').toEqual([]);
    });

    it(`${lang} uses the same placeholders as English`, () => {
      const wrong: string[] = [];
      for (const key of keysOf(en)) {
        const a = lookup(en, key)!;
        const b = lookup(DICTS[lang], key);
        if (b === undefined) continue;
        if (typeof a !== typeof b) wrong.push(`${key}: plural form differs`);
        else if (placeholdersOf(a).join() !== placeholdersOf(b).join()) wrong.push(`${key}: ${placeholdersOf(a)} vs ${placeholdersOf(b)}`);
      }
      expect(wrong).toEqual([]);
    });

    it(`${lang} has no empty message`, () => {
      const empty = keysOf(DICTS[lang]).filter((key) => {
        const m = lookup(DICTS[lang], key)!;
        return typeof m === 'string' ? m.trim() === '' : m.one.trim() === '' || m.other.trim() === '';
      });
      expect(empty).toEqual([]);
    });
  }

  it('every key used in the source exists', () => {
    const known = new Set(keysOf(en));
    const root = path.resolve(__dirname, '../../..');
    const missing: string[] = [];
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        if (name === 'node_modules' || name === '.next' || name === '__tests__' || name === 'messages') continue;
        const full = path.join(dir, name);
        if (statSync(full).isDirectory()) walk(full);
        else if (/\.tsx?$/.test(name)) {
          const text = readFileSync(full, 'utf8');
          // t('a.b') and t("a.b") with a literal key.
          for (const match of text.matchAll(/\bt\(\s*['"]([a-zA-Z0-9_]+(?:\.[a-zA-Z0-9_]+)+)['"]/g)) {
            if (!known.has(match[1]!)) missing.push(`${path.relative(root, full)}: ${match[1]}`);
          }
        }
      }
    };
    for (const dir of ['app', 'components', 'lib/client']) walk(path.join(root, dir));
    expect(missing).toEqual([]);
  });
});

describe('translate', () => {
  it('falls back to English, then to the key', () => {
    const dicts = { en: { a: { b: 'Hello {name}' } }, et: { a: {} } };
    expect(translate(dicts, 'et', 'a.b', { name: 'Mari' })).toBe('Hello Mari');
    expect(translate(dicts, 'et', 'a.missing')).toBe('a.missing');
  });

  it('chooses plural forms by language rules', () => {
    const message = { zero: 'none', one: '{count} file', other: '{count} files' };
    expect(format('en', message, { count: 0 })).toBe('none');
    expect(format('en', message, { count: 1 })).toBe('1 file');
    expect(format('en', message, { count: 5 })).toBe('5 files');
    const t = createTranslator('et');
    expect(t('common.items', { count: 1 })).toBe('1 üksus');
    expect(t('common.items', { count: 3 })).toBe('3 üksust');
  });

  it('formats numbers inside messages for the language', () => {
    expect(format('et', '{n} baiti', { n: 1234567 }).replace(/\s/g, ' ')).toBe('1 234 567 baiti');
  });
});

describe('language choice', () => {
  it('reads Accept-Language by quality', () => {
    expect(pickLang('et-EE,et;q=0.9,en;q=0.8')).toBe('et');
    expect(pickLang('de-DE,de;q=0.9,en;q=0.5,et;q=0.7')).toBe('et');
    expect(pickLang('fr-FR')).toBe('en');
    expect(pickLang(null)).toBe('en');
    expect(pickLang(['fi', 'et-EE'])).toBe('et');
  });
});

describe('formatting', () => {
  it('numbers, sizes, dates and durations follow the language', () => {
    expect(formatNumber('en', 1234.5)).toBe('1,234.5');
    expect(formatNumber('et', 12345.5).replace(/\s/g, ' ')).toBe('12 345,5');
    expect(formatBytes('en', 1_500_000)).toBe('1.5 MB');
    expect(formatBytes('et', 1_500_000)).toBe('1,5 MB');
    expect(formatDate('en', '2026-03-05T10:00:00Z', 'date', 'UTC')).toBe('5 Mar 2026');
    expect(formatDate('et', '2026-03-05T10:00:00Z', 'date', 'UTC')).toMatch(/5\. märts 2026/);
    expect(formatDuration('en', 200_000)).toBe('3 min 20 s');
  });
});
