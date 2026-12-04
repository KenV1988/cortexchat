import { describe, expect, it } from 'vitest';
import type { DataTable } from '@cortexchat/core';
import { AnalysisError, addVat, compoundGrowth, loanPayment, marginAndMarkup, parseDate, parseNumber, percentageChange, removeVat, runAnalysis, shareOf } from '../analysis/index.js';

const orders: DataTable = {
  name: 'orders',
  columns: ['order_id', 'customer', 'region', 'amount', 'paid'],
  rows: [
    [1001, 'Kivi Kodu AS', 'Tartu', 250, true],
    [1002, 'Põhja Puit OÜ', 'Tallinn', 1240.5, false],
    [1003, 'Kivi Kodu AS', 'Tartu', 89.9, true],
    [1004, 'Saare Kala', 'Tallinn', 410.25, true],
    [1005, 'Saare Kala', 'Tallinn', 0.1, true],
    [1006, 'Saare Kala', 'Tallinn', 0.2, true],
    [1004, 'Saare Kala', 'Tallinn', 410.25, true],
    [1007, 'Lõuna Mööbel', null, null, false],
  ],
};
const cell = (result: { table: DataTable }, row: number, column: string) => result.table.rows[row]![result.table.columns.indexOf(column)];

describe('deterministic analysis', () => {
  it('sums exactly: 0.1 + 0.2 is 0.3, not 0.30000000000000004', () => {
    const r = runAnalysis(orders, { operation: 'query', filter: [{ column: 'order_id', op: 'in', value: [1005, 1006] }], aggregates: [{ fn: 'sum', column: 'amount', as: 'total' }] });
    expect(cell(r, 0, 'total')).toBe(0.3);
  });

  it('groups, aggregates, computes shares and sorts; every step is listed', () => {
    const r = runAnalysis(orders, { operation: 'query', filter: [{ column: 'amount', op: 'notNull' }], groupBy: ['region'], aggregates: [{ fn: 'sum', column: 'amount', as: 'total' }, { fn: 'count', as: 'orders' }, { fn: 'avg', column: 'amount', as: 'mean' }], shareOf: 'total', sort: [{ column: 'total', direction: 'desc' }] });
    expect(r.table.rows.map((row) => row[0])).toEqual(['Tallinn', 'Tartu']);
    expect(cell(r, 0, 'total')).toBe(2061.3);
    expect(cell(r, 1, 'total')).toBe(339.9);
    expect(cell(r, 0, 'orders')).toBe(5);
    expect(r.computed.length).toBeGreaterThan(2);
    const shares = r.table.rows.map((row) => Number(row[row.length - 1]));
    expect(Math.round((shares[0]! + shares[1]!) * 100) / 100).toBe(100);
  });

  it('finds duplicate rows and reports which rows they are', () => {
    const r = runAnalysis(orders, { operation: 'duplicates', columns: ['order_id'] });
    expect(JSON.stringify(r.table.rows)).toContain('1004');
    expect(r.computed.join(' ')).toMatch(/occur more than once/);
  });

  it('reports missing values and mixed types instead of guessing', () => {
    const r = runAnalysis(orders, { operation: 'quality' });
    const text = JSON.stringify(r.table.rows) + r.warnings.join(' ') + r.computed.join(' ');
    expect(text).toMatch(/region/);
    expect(text).toMatch(/missing|empty/i);
  });

  it('describes numeric columns: count, min, max, mean, median', () => {
    const r = runAnalysis(orders, { operation: 'describe', columns: ['amount'] });
    const row = Object.fromEntries(r.table.columns.map((c, i) => [c, r.table.rows[0]![i]]));
    expect(row).toMatchObject({ count: 7, min: 0.1, max: 1240.5 });
    expect(row.median).toBe(250);
  });

  it('refuses an unknown column, an unknown operation and anything that looks like code', () => {
    expect(() => runAnalysis(orders, { operation: 'query', aggregates: [{ fn: 'sum', column: 'profit' }] })).toThrow(AnalysisError);
    expect(() => runAnalysis(orders, { operation: 'eval', code: 'process.exit()' })).toThrow();
    expect(() => runAnalysis(orders, { operation: 'query', filter: [{ column: 'amount', op: 'gt', value: 1, script: 'x' }] })).toThrow();
    expect(() => runAnalysis(orders, { operation: 'query', aggregates: [{ fn: 'exec', column: 'amount' }] })).toThrow();
  });

  it('reads Estonian and English number and date formats', () => {
    expect(parseNumber('1 284,50')?.value.toString()).toBe('1284.5');
    expect(parseNumber('1,284.50')?.value.toString()).toBe('1284.5');
    expect(parseNumber('12,5 %')?.value.toString()).toBe('12.5');
    expect(parseNumber('abc')).toBeUndefined();
    expect(parseDate('28.04.2026')).toBe('2026-04-28');
    expect(parseDate('2026-04-28')).toBe('2026-04-28');
    expect(parseDate('31.02.2026')).toBeUndefined();
  });

  it('business calculations are exact to the cent', () => {
    expect(addVat('100', '24')).toEqual({ net: '100.00', vat: '24.00', gross: '124.00' });
    expect(removeVat('124', '24')).toEqual({ net: '100.00', vat: '24.00', gross: '124.00' });
    expect(percentageChange('80', '100')).toBe('25.00');
    expect(percentageChange('0', '100')).toBeUndefined();
    expect(shareOf('25', '200')).toBe('12.50');
    expect(marginAndMarkup('60', '100')).toEqual({ profit: '40.00', marginPercent: '40.00', markupPercent: '66.67' });
    expect(compoundGrowth('1000', '5', 2)).toBe('1102.50');
    expect(loanPayment('10000', '6', 12).payment).toBe('860.66');
  });
});
