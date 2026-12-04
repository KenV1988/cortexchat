import { Decimal } from 'decimal.js';
import type { DataTable } from '@cortexchat/core';

/**
 * Reading values out of table cells. Numbers written the Estonian way
 * ("1 234,50", "12,5 %", "99 €") and the English way ("1,234.50", "$99")
 * are both understood; anything ambiguous is left as text and reported,
 * never guessed.
 */

export type Cell = string | number | boolean | null;
export type ValueType = 'number' | 'integer' | 'date' | 'boolean' | 'text' | 'mixed' | 'empty';

export interface ParsedNumber {
  value: Decimal;
  /** 'plain' | 'decimal_comma' | 'thousands' | 'currency' | 'percent' — how the text was read. */
  notation: string[];
}

const CURRENCY = /^(?:€|\$|£|EUR|USD|GBP|SEK|kr)\s*|\s*(?:€|\$|£|EUR|USD|GBP|SEK|kr)$/gi;
const SPACES = /[\s   ']/g;

/** Parses a number out of a cell. A percentage is returned as written ("12,5 %" → 12.5), with the notation saying so. */
export function parseNumber(cell: Cell): ParsedNumber | undefined {
  if (typeof cell === 'number') return Number.isFinite(cell) ? { value: new Decimal(cell), notation: ['plain'] } : undefined;
  if (typeof cell !== 'string') return undefined;
  let text = cell.trim();
  if (!text || text.length > 40) return undefined;
  const notation: string[] = [];
  let negative = false;
  if (/^\(.*\)$/.test(text)) {
    negative = true;
    text = text.slice(1, -1).trim();
    notation.push('parentheses');
  }
  if (/%$/.test(text)) {
    text = text.slice(0, -1).trim();
    notation.push('percent');
  }
  const withoutCurrency = text.replace(CURRENCY, '');
  if (withoutCurrency !== text) {
    text = withoutCurrency.trim();
    notation.push('currency');
  }
  text = text.replace(/^[−–]/, '-');
  if (/^[+-]/.test(text)) {
    if (text[0] === '-') negative = !negative;
    text = text.slice(1).trim();
  }
  if (!/^\d/.test(text) && !/^[.,]\d/.test(text)) return undefined;
  const hadSpace = SPACES.test(text);
  SPACES.lastIndex = 0;
  if (hadSpace) {
    // Spaces are accepted only as thousands separators: groups of three digits.
    if (!/^\d{1,3}(?:[\s   ']\d{3})+(?:[.,]\d+)?$/.test(text)) return undefined;
    text = text.replace(SPACES, '');
    notation.push('thousands');
  }
  const commas = (text.match(/,/g) ?? []).length;
  const dots = (text.match(/\./g) ?? []).length;
  if (commas && dots) {
    const decimalIsComma = text.lastIndexOf(',') > text.lastIndexOf('.');
    const [thousand, decimal] = decimalIsComma ? ['.', ','] : [',', '.'];
    const [whole, fraction, ...rest] = text.split(decimal);
    if (rest.length || !new RegExp(`^\\d{1,3}(?:\\${thousand}\\d{3})+$`).test(whole!)) return undefined;
    text = `${whole!.split(thousand).join('')}.${fraction}`;
    notation.push('thousands', ...(decimalIsComma ? ['decimal_comma'] : []));
  } else if (commas === 1) {
    // "1,5" and "1234,50" are decimals. "1,234" alone is ambiguous: read as a decimal comma only when
    // the fraction is not exactly three digits or the whole part could not be a thousands group.
    const [whole, fraction] = text.split(',') as [string, string];
    if (fraction.length === 3 && /^\d{1,3}$/.test(whole) && whole !== '0' && !hadSpace) return undefined;
    text = `${whole || '0'}.${fraction}`;
    notation.push('decimal_comma');
  } else if (commas > 1) {
    if (!/^\d{1,3}(?:,\d{3})+$/.test(text)) return undefined;
    text = text.replace(/,/g, '');
    notation.push('thousands');
  } else if (dots > 1) {
    if (!/^\d{1,3}(?:\.\d{3})+$/.test(text)) return undefined;
    text = text.replace(/\./g, '');
    notation.push('thousands');
  }
  if (!/^\d*\.?\d+$|^\d+\.$/.test(text)) return undefined;
  const value = new Decimal(text.replace(/\.$/, ''));
  return { value: negative ? value.neg() : value, notation: notation.length ? [...new Set(notation)] : ['plain'] };
}

/** An ISO date (YYYY-MM-DD) for a cell holding a date in ISO, Estonian (31.12.2026) or slash (31/12/2026) form. */
export function parseDate(cell: Cell): string | undefined {
  if (typeof cell !== 'string') return undefined;
  const text = cell.trim();
  let y: number, m: number, d: number;
  let match = /^(\d{4})-(\d{2})-(\d{2})(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)?$/.exec(text);
  if (match) [y, m, d] = [Number(match[1]), Number(match[2]), Number(match[3])];
  else {
    match = /^(\d{1,2})[./](\d{1,2})[./](\d{4})$/.exec(text);
    if (!match) return undefined;
    [d, m, y] = [Number(match[1]), Number(match[2]), Number(match[3])];
  }
  const date = new Date(Date.UTC(y, m - 1, d));
  if (date.getUTCFullYear() !== y || date.getUTCMonth() !== m - 1 || date.getUTCDate() !== d) return undefined;
  return `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

const TRUE = new Set(['true', 'yes', 'jah', 'tõene']);
const FALSE = new Set(['false', 'no', 'ei', 'väär']);
export function parseBoolean(cell: Cell): boolean | undefined {
  if (typeof cell === 'boolean') return cell;
  if (typeof cell !== 'string') return undefined;
  const t = cell.trim().toLowerCase();
  return TRUE.has(t) ? true : FALSE.has(t) ? false : undefined;
}

export const isMissing = (cell: Cell | undefined): boolean => cell === null || cell === undefined || (typeof cell === 'string' && cell.trim() === '');

export function classifyCell(cell: Cell): Exclude<ValueType, 'mixed'> {
  if (isMissing(cell)) return 'empty';
  if (typeof cell === 'boolean') return 'boolean';
  if (typeof cell === 'number') return Number.isInteger(cell) ? 'integer' : 'number';
  if (parseDate(cell) !== undefined) return 'date';
  const n = parseNumber(cell);
  if (n) return n.value.isInteger() && !n.notation.includes('decimal_comma') ? 'integer' : 'number';
  if (parseBoolean(cell) !== undefined) return 'boolean';
  return 'text';
}

export interface ColumnProfile {
  name: string;
  type: ValueType;
  count: number;
  missing: number;
  distinct: number;
  /** How numbers in the column were written, when they were text: e.g. ['decimal_comma', 'thousands']. */
  notation: string[];
  /** Number of cells of each kind, when the column is mixed. */
  kinds: Partial<Record<Exclude<ValueType, 'mixed'>, number>>;
}

export function columnIndex(table: DataTable, name: string): number {
  const exact = table.columns.indexOf(name);
  if (exact >= 0) return exact;
  const folded = name.trim().toLowerCase();
  return table.columns.findIndex((c) => c.trim().toLowerCase() === folded);
}

export function profileColumn(table: DataTable, index: number): ColumnProfile {
  const kinds: Partial<Record<Exclude<ValueType, 'mixed'>, number>> = {};
  const notation = new Set<string>();
  const distinct = new Set<string>();
  let missing = 0;
  for (const row of table.rows) {
    const cell = row[index] ?? null;
    const kind = classifyCell(cell);
    if (kind === 'empty') {
      missing++;
      continue;
    }
    kinds[kind] = (kinds[kind] ?? 0) + 1;
    distinct.add(typeof cell === 'string' ? cell.trim() : String(cell));
    if (typeof cell === 'string' && (kind === 'number' || kind === 'integer')) for (const n of parseNumber(cell)!.notation) if (n !== 'plain') notation.add(n);
  }
  const present = Object.keys(kinds) as Array<Exclude<ValueType, 'mixed'>>;
  let type: ValueType;
  if (present.length === 0) type = 'empty';
  else if (present.length === 1) type = present[0]!;
  else if (present.every((k) => k === 'integer' || k === 'number')) type = 'number';
  else type = 'mixed';
  return { name: table.columns[index] ?? `column ${index + 1}`, type, count: table.rows.length - missing, missing, distinct: distinct.size, notation: [...notation], kinds };
}

export function profileTable(table: DataTable): ColumnProfile[] {
  return table.columns.map((_, i) => profileColumn(table, i));
}

/** A decimal as a plain JSON number when that loses nothing, otherwise as its exact decimal text. */
export function exact(value: Decimal): number | string {
  const asNumber = value.toNumber();
  return new Decimal(asNumber).equals(value) && Math.abs(asNumber) < Number.MAX_SAFE_INTEGER ? asNumber : value.toFixed();
}
