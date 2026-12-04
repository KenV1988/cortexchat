import { Decimal } from 'decimal.js';
import { z } from 'zod';
import type { DataTable } from '@cortexchat/core';
import type { ChartSpec } from '../spec.js';
import { classifyCell, columnIndex, exact, isMissing, parseDate, parseNumber, profileColumn, profileTable, type Cell, type ColumnProfile } from './parse.js';

/**
 * Deterministic analysis of a table. A request is a small declarative
 * object — column names, literals and operation names. There is no
 * expression language and nothing is evaluated as code. Sums, means and
 * percentages are computed in exact decimal arithmetic.
 */

export const ANALYSIS_LIMITS = { maxRows: 200_000, maxColumns: 200, maxGroups: 5000, maxResultRows: 1000 } as const;

export class AnalysisError extends Error {
  constructor(
    message: string,
    /** 'unknown_column' | 'too_large' | 'invalid_request' | 'not_numeric' | 'too_many_groups' */
    readonly code: string,
  ) {
    super(message);
    this.name = 'AnalysisError';
  }
}

const literal = z.union([z.string().max(500), z.number().finite(), z.boolean(), z.null()]);
const column = z.string().min(1).max(200);
const conditionSchema = z
  .object({
    column,
    op: z.enum(['eq', 'ne', 'gt', 'gte', 'lt', 'lte', 'contains', 'in', 'isNull', 'notNull']),
    value: z.union([literal, z.array(literal).max(200)]).optional(),
  })
  .strict();
export type Condition = z.infer<typeof conditionSchema>;

const AGGREGATES = ['sum', 'count', 'avg', 'min', 'max', 'median', 'distinct'] as const;
const aggregateSchema = z.object({ fn: z.enum(AGGREGATES), column: column.optional(), as: z.string().min(1).max(100).optional() }).strict();
export type Aggregate = z.infer<typeof aggregateSchema>;

export const analysisRequestSchema = z.discriminatedUnion('operation', [
  z.object({ operation: z.literal('profile') }).strict(),
  z.object({ operation: z.literal('describe'), columns: z.array(column).max(50).optional() }).strict(),
  z
    .object({
      operation: z.literal('query'),
      /** All conditions must hold. */
      filter: z.array(conditionSchema).max(20).optional(),
      groupBy: z.array(column).max(4).optional(),
      aggregates: z.array(aggregateSchema).max(12).optional(),
      /** Adds a column with each group's share (in percent) of the total of this aggregate (its `as` name). */
      shareOf: z.string().max(100).optional(),
      select: z.array(column).max(50).optional(),
      sort: z.array(z.object({ column: z.string().min(1).max(200), direction: z.enum(['asc', 'desc']).default('asc') }).strict()).max(4).optional(),
      limit: z.number().int().min(1).max(ANALYSIS_LIMITS.maxResultRows).default(200),
    })
    .strict(),
  z.object({ operation: z.literal('duplicates'), columns: z.array(column).max(50).optional() }).strict(),
  z.object({ operation: z.literal('quality') }).strict(),
]);
export type AnalysisRequest = z.input<typeof analysisRequestSchema>;

export interface AnalysisResult {
  table: DataTable;
  /** Exactly what was computed, in plain words, in the order it was done. */
  computed: string[];
  warnings: string[];
}

function need(table: DataTable, name: string): number {
  const i = columnIndex(table, name);
  if (i < 0) throw new AnalysisError(`There is no column named "${name}". Columns: ${table.columns.slice(0, 30).join(', ')}`, 'unknown_column');
  return i;
}

function checkSize(table: DataTable): void {
  if (table.rows.length > ANALYSIS_LIMITS.maxRows) throw new AnalysisError(`The table has ${table.rows.length} rows; the limit is ${ANALYSIS_LIMITS.maxRows}.`, 'too_large');
  if (table.columns.length > ANALYSIS_LIMITS.maxColumns) throw new AnalysisError(`The table has ${table.columns.length} columns; the limit is ${ANALYSIS_LIMITS.maxColumns}.`, 'too_large');
}

/** Orders two cells: numbers by value, dates by date, everything else as text without regard to case. Missing sorts last. */
export function compareCells(a: Cell, b: Cell): number {
  const [ma, mb] = [isMissing(a), isMissing(b)];
  if (ma || mb) return ma === mb ? 0 : ma ? 1 : -1;
  const [da, db] = [parseDate(a), parseDate(b)];
  if (da !== undefined && db !== undefined) return da < db ? -1 : da > db ? 1 : 0;
  const [na, nb] = [parseNumber(a), parseNumber(b)];
  if (na && nb) return na.value.cmp(nb.value);
  const [sa, sb] = [String(a).trim().toLowerCase(), String(b).trim().toLowerCase()];
  return sa < sb ? -1 : sa > sb ? 1 : 0;
}

function matches(cell: Cell, c: Condition): boolean {
  if (c.op === 'isNull') return isMissing(cell);
  if (c.op === 'notNull') return !isMissing(cell);
  if (c.op === 'in') {
    const list = Array.isArray(c.value) ? c.value : [c.value ?? null];
    return list.some((v) => !isMissing(cell) && compareCells(cell, v) === 0);
  }
  if (Array.isArray(c.value) || c.value === undefined) throw new AnalysisError(`The condition on "${c.column}" (${c.op}) needs one value.`, 'invalid_request');
  if (c.op === 'contains') return !isMissing(cell) && String(cell).toLowerCase().includes(String(c.value ?? '').toLowerCase());
  if (isMissing(cell) || isMissing(c.value)) return c.op === 'ne' ? isMissing(cell) !== isMissing(c.value) : c.op === 'eq' && isMissing(cell) && isMissing(c.value);
  const order = compareCells(cell, c.value);
  // Ordering comparisons only mean something between two numbers or two dates.
  if (c.op !== 'eq' && c.op !== 'ne') {
    const comparable = (parseNumber(cell) && parseNumber(c.value)) || (parseDate(cell) !== undefined && parseDate(c.value) !== undefined);
    if (!comparable) return false;
  }
  return { eq: order === 0, ne: order !== 0, gt: order > 0, gte: order >= 0, lt: order < 0, lte: order <= 0 }[c.op];
}

export interface NumericSummary {
  count: number;
  skipped: number;
  sum: Decimal;
  mean: Decimal | undefined;
  median: Decimal | undefined;
  min: Decimal | undefined;
  max: Decimal | undefined;
  /** Sample standard deviation (n − 1). */
  stdev: Decimal | undefined;
}

export function median(sorted: readonly Decimal[]): Decimal | undefined {
  if (sorted.length === 0) return undefined;
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid]! : sorted[mid - 1]!.plus(sorted[mid]!).div(2);
}

/** Numbers of one column: cells that are not numbers are counted as skipped, never treated as zero. */
export function numericValues(rows: ReadonlyArray<ReadonlyArray<Cell>>, index: number): { values: Decimal[]; skipped: number } {
  const values: Decimal[] = [];
  let skipped = 0;
  for (const row of rows) {
    const cell = row[index] ?? null;
    if (isMissing(cell)) continue;
    const n = typeof cell === 'boolean' ? undefined : parseNumber(cell);
    if (n) values.push(n.value);
    else skipped++;
  }
  return { values, skipped };
}

export function summarize(rows: ReadonlyArray<ReadonlyArray<Cell>>, index: number): NumericSummary {
  const { values, skipped } = numericValues(rows, index);
  const sorted = [...values].sort((a, b) => a.cmp(b));
  const sum = values.reduce((a, b) => a.plus(b), new Decimal(0));
  const mean = values.length ? sum.div(values.length) : undefined;
  const stdev = values.length > 1 && mean ? values.reduce((a, v) => a.plus(v.minus(mean).pow(2)), new Decimal(0)).div(values.length - 1).sqrt() : undefined;
  return { count: values.length, skipped, sum, mean, median: median(sorted), min: sorted[0], max: sorted[sorted.length - 1], stdev };
}

const round = (d: Decimal | undefined, places = 6): number | string | null => (d === undefined ? null : exact(d.toDecimalPlaces(places, Decimal.ROUND_HALF_UP)));

function profileResult(table: DataTable): AnalysisResult {
  const profiles = profileTable(table);
  return {
    table: {
      name: 'profile',
      columns: ['column', 'type', 'values', 'missing', 'distinct', 'number notation'],
      rows: profiles.map((p) => [p.name, p.type, p.count, p.missing, p.distinct, p.notation.join(', ')]),
    },
    computed: [`Read ${table.rows.length} row(s) and ${table.columns.length} column(s); detected the type of each column from its values.`],
    warnings: mixedWarnings(profiles),
  };
}

function mixedWarnings(profiles: ColumnProfile[]): string[] {
  return profiles.filter((p) => p.type === 'mixed').map((p) => `column "${p.name}" mixes kinds of values (${Object.entries(p.kinds).map(([k, n]) => `${n} ${k}`).join(', ')})`);
}

function describeResult(table: DataTable, names: string[] | undefined): AnalysisResult {
  const warnings: string[] = [];
  const indexes = names ? names.map((n) => need(table, n)) : table.columns.map((_, i) => i).filter((i) => ['number', 'integer'].includes(profileColumn(table, i).type));
  const rows = indexes.map((i) => {
    const s = summarize(table.rows, i);
    if (s.count === 0) throw new AnalysisError(`Column "${table.columns[i]}" holds no numbers.`, 'not_numeric');
    if (s.skipped) warnings.push(`column "${table.columns[i]}": ${s.skipped} cell(s) are not numbers and were left out`);
    return [table.columns[i]!, s.count, exact(s.sum), round(s.mean), round(s.median), round(s.min), round(s.max), round(s.stdev)];
  });
  return {
    table: { name: 'describe', columns: ['column', 'count', 'sum', 'mean', 'median', 'min', 'max', 'stdev'], rows },
    computed: [`Count, sum, mean, median, minimum, maximum and sample standard deviation of ${indexes.length} numeric column(s) over ${table.rows.length} row(s), in exact decimal arithmetic (mean, median and deviation rounded to 6 places).`],
    warnings,
  };
}

function aggregateValue(fn: Aggregate['fn'], rows: ReadonlyArray<ReadonlyArray<Cell>>, index: number | undefined, label: string, warnings: Set<string>): number | string | null {
  if (fn === 'count') return index === undefined ? rows.length : rows.filter((r) => !isMissing(r[index] ?? null)).length;
  if (index === undefined) throw new AnalysisError(`The aggregate "${fn}" needs a column.`, 'invalid_request');
  if (fn === 'distinct') return new Set(rows.map((r) => r[index] ?? null).filter((c) => !isMissing(c)).map((c) => String(c).trim())).size;
  const s = summarize(rows, index);
  if (s.skipped) warnings.add(`${label}: cells that are not numbers were left out`);
  switch (fn) {
    case 'sum':
      return exact(s.sum);
    case 'avg':
      return round(s.mean);
    case 'median':
      return round(s.median);
    case 'min':
      return round(s.min);
    case 'max':
      return round(s.max);
  }
}

function queryResult(table: DataTable, req: Extract<z.infer<typeof analysisRequestSchema>, { operation: 'query' }>): AnalysisResult {
  const computed: string[] = [];
  const warnings = new Set<string>();
  let rows = table.rows as Cell[][];
  if (req.filter?.length) {
    const conditions = req.filter.map((c) => ({ c, i: need(table, c.column) }));
    const before = rows.length;
    rows = rows.filter((row) => conditions.every(({ c, i }) => matches(row[i] ?? null, c)));
    computed.push(`Kept the ${rows.length} of ${before} row(s) where ${req.filter.map((c) => `${c.column} ${c.op}${c.value !== undefined ? ` ${JSON.stringify(c.value)}` : ''}`).join(' and ')}.`);
  }
  let columns = table.columns;
  const grouping = (req.groupBy?.length ?? 0) > 0 || (req.aggregates?.length ?? 0) > 0;
  if (grouping) {
    const keys = (req.groupBy ?? []).map((g) => need(table, g));
    const aggregates = (req.aggregates?.length ? req.aggregates : [{ fn: 'count' as const }]).map((a) => ({ ...a, index: a.column !== undefined ? need(table, a.column) : undefined, label: a.as ?? (a.column ? `${a.fn} of ${a.column}` : 'count') }));
    if (new Set(aggregates.map((a) => a.label)).size !== aggregates.length) throw new AnalysisError('Two aggregates have the same name; give them different "as" names.', 'invalid_request');
    const groups = new Map<string, { key: Cell[]; rows: Cell[][] }>();
    for (const row of rows) {
      const key = keys.map((k) => {
        const cell = row[k] ?? null;
        return typeof cell === 'string' ? cell.trim() : cell;
      });
      const id = JSON.stringify(key);
      let group = groups.get(id);
      if (!group) {
        if (groups.size >= ANALYSIS_LIMITS.maxGroups) throw new AnalysisError(`Grouping gives more than ${ANALYSIS_LIMITS.maxGroups} groups; group by a column with fewer distinct values.`, 'too_many_groups');
        group = { key, rows: [] };
        groups.set(id, group);
      }
      group.rows.push(row);
    }
    columns = [...keys.map((k) => table.columns[k]!), ...aggregates.map((a) => a.label)];
    let result: Cell[][] = [...groups.values()].map((g) => [...g.key, ...aggregates.map((a) => aggregateValue(a.fn, g.rows, a.index, a.label, warnings))]);
    if (keys.length === 0 && result.length === 0) result = [aggregates.map((a) => aggregateValue(a.fn, [], a.index, a.label, warnings))];
    computed.push(`${keys.length ? `Grouped by ${keys.map((k) => table.columns[k]).join(', ')} (${groups.size} group(s)) and computed` : 'Computed'} ${aggregates.map((a) => a.label).join(', ')} over ${rows.length} row(s).`);
    if (req.shareOf !== undefined) {
      const at = columns.indexOf(req.shareOf);
      if (at < keys.length) throw new AnalysisError(`"shareOf" must name one of the aggregates: ${aggregates.map((a) => a.label).join(', ')}.`, 'invalid_request');
      const total = result.reduce((sum, r) => sum.plus(parseNumber(r[at] ?? null)?.value ?? 0), new Decimal(0));
      columns = [...columns, `% of total ${req.shareOf}`];
      result = result.map((r) => [...r, total.isZero() ? null : exact((parseNumber(r[at] ?? null)?.value ?? new Decimal(0)).div(total).times(100).toDecimalPlaces(2, Decimal.ROUND_HALF_UP))]);
      computed.push(`Added each group's share of the total ${req.shareOf} (${exact(total)}), in percent, rounded to 2 places.`);
    }
    rows = result;
  } else if (req.shareOf !== undefined) {
    throw new AnalysisError('"shareOf" needs grouping with aggregates.', 'invalid_request');
  }
  if (req.sort?.length) {
    const order = req.sort.map((s) => {
      const i = columns.findIndex((c) => c === s.column || c.trim().toLowerCase() === s.column.trim().toLowerCase());
      if (i < 0) throw new AnalysisError(`Cannot sort by "${s.column}": the result has the columns ${columns.join(', ')}.`, 'unknown_column');
      return { i, sign: s.direction === 'desc' ? -1 : 1 };
    });
    rows = rows
      .map((row, at) => ({ row, at }))
      .sort((a, b) => {
        for (const { i, sign } of order) {
          const [x, y] = [a.row[i] ?? null, b.row[i] ?? null];
          // Missing values stay last in either direction.
          const c = isMissing(x) || isMissing(y) ? compareCells(x, y) : compareCells(x, y) * sign;
          if (c) return c;
        }
        return a.at - b.at;
      })
      .map((e) => e.row);
    computed.push(`Sorted by ${req.sort.map((s) => `${s.column} (${s.direction === 'desc' ? 'descending' : 'ascending'})`).join(', ')}.`);
  }
  if (!grouping && req.select?.length) {
    const picks = req.select.map((n) => need(table, n));
    columns = picks.map((i) => table.columns[i]!);
    rows = rows.map((row) => picks.map((i) => row[i] ?? null));
  }
  const total = rows.length;
  const truncated = total > req.limit;
  if (truncated) {
    rows = rows.slice(0, req.limit);
    computed.push(`Returned the first ${req.limit} of ${total} row(s).`);
  }
  return { table: { name: 'result', columns: [...columns], rows, ...(truncated ? { truncated: true } : {}) }, computed, warnings: [...warnings] };
}

const rowKey = (row: ReadonlyArray<Cell>, indexes: number[]) => JSON.stringify(indexes.map((i) => (typeof row[i] === 'string' ? (row[i] as string).trim() : (row[i] ?? null))));

/** Rows that occur more than once (compared on the given columns, or on all), with the number of times each occurs. */
export function findDuplicates(table: DataTable, names?: string[]): { groups: Array<{ values: Cell[]; count: number; rowNumbers: number[] }>; duplicateRows: number; indexes: number[] } {
  const indexes = names?.length ? names.map((n) => need(table, n)) : table.columns.map((_, i) => i);
  const seen = new Map<string, { values: Cell[]; rowNumbers: number[] }>();
  table.rows.forEach((row, r) => {
    const key = rowKey(row, indexes);
    const entry = seen.get(key) ?? { values: indexes.map((i) => row[i] ?? null), rowNumbers: [] };
    entry.rowNumbers.push(r + 1);
    seen.set(key, entry);
  });
  const groups = [...seen.values()].filter((g) => g.rowNumbers.length > 1).map((g) => ({ values: g.values, count: g.rowNumbers.length, rowNumbers: g.rowNumbers }));
  return { groups, duplicateRows: groups.reduce((n, g) => n + g.count - 1, 0), indexes };
}

function duplicatesResult(table: DataTable, names: string[] | undefined): AnalysisResult {
  const { groups, duplicateRows, indexes } = findDuplicates(table, names);
  const shown = groups.slice(0, ANALYSIS_LIMITS.maxResultRows);
  return {
    table: {
      name: 'duplicates',
      columns: [...indexes.map((i) => table.columns[i]!), 'occurrences', 'data rows'],
      rows: shown.map((g) => [...g.values, g.count, g.rowNumbers.slice(0, 20).join(', ')]),
      ...(shown.length < groups.length ? { truncated: true } : {}),
    },
    computed: [`Compared ${table.rows.length} row(s) on ${names?.length ? indexes.map((i) => table.columns[i]).join(', ') : 'all columns'} (ignoring surrounding spaces): ${groups.length} value(s) occur more than once, ${duplicateRows} row(s) are repeats.`],
    warnings: [],
  };
}

/** Values outside 1.5 × the interquartile range from the quartiles. */
export function iqrOutliers(values: readonly Decimal[]): { low: Decimal; high: Decimal; outliers: Decimal[] } | undefined {
  if (values.length < 4) return undefined;
  const sorted = [...values].sort((a, b) => a.cmp(b));
  const half = Math.floor(sorted.length / 2);
  const q1 = median(sorted.slice(0, half))!;
  const q3 = median(sorted.slice(sorted.length - half))!;
  const iqr = q3.minus(q1);
  const [low, high] = [q1.minus(iqr.times(1.5)), q3.plus(iqr.times(1.5))];
  return { low, high, outliers: sorted.filter((v) => v.lt(low) || v.gt(high)) };
}

function qualityResult(table: DataTable): AnalysisResult {
  const rows: Cell[][] = [];
  const profiles = profileTable(table);
  profiles.forEach((p, i) => {
    if (p.missing) rows.push([p.name, 'missing values', p.missing, `${exact(new Decimal(p.missing).div(Math.max(1, table.rows.length)).times(100).toDecimalPlaces(1))}% of rows`]);
    if (p.type === 'mixed') rows.push([p.name, 'mixed types', p.count, Object.entries(p.kinds).map(([k, n]) => `${n} ${k}`).join(', ')]);
    const padded = table.rows.filter((r) => typeof r[i] === 'string' && (r[i] as string) !== (r[i] as string).trim() && (r[i] as string).trim() !== '').length;
    if (padded) rows.push([p.name, 'leading or trailing spaces', padded, 'values differ only by surrounding spaces from their trimmed form']);
    if (p.type === 'number' || p.type === 'integer') {
      const found = iqrOutliers(numericValues(table.rows, i).values);
      if (found?.outliers.length) rows.push([p.name, 'outliers', found.outliers.length, `outside ${exact(found.low.toDecimalPlaces(4))} … ${exact(found.high.toDecimalPlaces(4))} (1.5 × interquartile range): ${found.outliers.slice(0, 5).map((v) => exact(v)).join(', ')}`]);
    }
    if (p.count > 0 && p.distinct === 1 && table.rows.length > 1) rows.push([p.name, 'constant column', p.count, 'every value is the same']);
  });
  const names = new Map<string, number>();
  for (const c of table.columns) names.set(c.trim().toLowerCase(), (names.get(c.trim().toLowerCase()) ?? 0) + 1);
  for (const [name, n] of names) if (n > 1 || name === '') rows.push([name || '(no name)', name === '' ? 'unnamed column' : 'repeated column name', n, '']);
  const dup = findDuplicates(table);
  if (dup.duplicateRows) rows.push(['(whole row)', 'duplicate rows', dup.duplicateRows, `${dup.groups.length} row value(s) occur more than once`]);
  const empty = table.rows.filter((r) => table.columns.every((_, i) => isMissing(r[i] ?? null))).length;
  if (empty) rows.push(['(whole row)', 'empty rows', empty, '']);
  return {
    table: { name: 'quality', columns: ['column', 'issue', 'count', 'detail'], rows },
    computed: [`Checked ${table.rows.length} row(s) and ${table.columns.length} column(s) for missing values, mixed types, surrounding spaces, outliers (1.5 × interquartile range), constant columns, repeated column names, duplicate rows and empty rows: ${rows.length} finding(s).`],
    warnings: table.truncated ? ['the table was cut at the size limit when it was read; the figures cover the rows that were read'] : [],
  };
}

/** The single entry point: validates the request, runs it, and says what was computed. */
export function runAnalysis(table: DataTable, rawRequest: unknown): AnalysisResult {
  checkSize(table);
  const parsed = analysisRequestSchema.safeParse(rawRequest);
  if (!parsed.success) {
    throw new AnalysisError(`The analysis request is not valid: ${parsed.error.issues.slice(0, 5).map((i) => `${i.path.join('.') || '(request)'}: ${i.message}`).join('; ')}`, 'invalid_request');
  }
  const req = parsed.data;
  let result: AnalysisResult;
  switch (req.operation) {
    case 'profile':
      result = profileResult(table);
      break;
    case 'describe':
      result = describeResult(table, req.columns);
      break;
    case 'query':
      result = queryResult(table, req);
      break;
    case 'duplicates':
      result = duplicatesResult(table, req.columns);
      break;
    case 'quality':
      result = qualityResult(table);
      break;
  }
  if (table.truncated && !result.warnings.some((w) => w.includes('cut at the size limit'))) result.warnings.push('the table was cut at the size limit when it was read; the figures cover the rows that were read');
  return result;
}

/** A chart of one numeric column of a result table against its first column. At most 60 categories. */
export function chartFromAggregation(table: DataTable, options: { type?: ChartSpec['type']; category?: string; values?: string[]; title?: string } = {}): ChartSpec {
  const categoryAt = options.category !== undefined ? need(table, options.category) : 0;
  const valueAt = options.values?.length ? options.values.map((v) => need(table, v)) : table.columns.map((_, i) => i).filter((i) => i !== categoryAt && table.rows.some((r) => !isMissing(r[i] ?? null)) && table.rows.every((r) => isMissing(r[i] ?? null) || ['number', 'integer'].includes(classifyCell(r[i] ?? null))));
  if (valueAt.length === 0) throw new AnalysisError('The table has no numeric column to chart.', 'not_numeric');
  if (table.rows.length === 0) throw new AnalysisError('There are no rows to chart.', 'invalid_request');
  const rows = table.rows.slice(0, 60);
  const type = options.type ?? 'bar';
  return {
    type,
    ...(options.title ? { title: options.title } : {}),
    categories: rows.map((r) => String(r[categoryAt] ?? '').slice(0, 120) || '(empty)'),
    series: valueAt.slice(0, type === 'pie' ? 1 : 8).map((i) => ({ name: table.columns[i]!.slice(0, 120), values: rows.map((r) => parseNumber(r[i] ?? null)?.value.toNumber() ?? 0) })),
  };
}
