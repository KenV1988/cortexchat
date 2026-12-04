import { describe, expect, it } from 'vitest';
import { AnalysisError, FINANCE_NOTE, FINANCE_OPERATIONS, runFinance } from '../index.js';

describe('validated finance calculations', () => {
  it('computes each operation exactly', () => {
    expect(runFinance({ operation: 'add_vat', net: '100', ratePercent: 24 }).values).toEqual({ net: '100.00', vat: '24.00', gross: '124.00' });
    expect(runFinance({ operation: 'remove_vat', gross: 124, ratePercent: '24' }).values).toEqual({ net: '100.00', vat: '24.00', gross: '124.00' });
    expect(runFinance({ operation: 'percentage_change', from: 80, to: 100 }).values).toEqual({ changePercent: '25.00' });
    expect(runFinance({ operation: 'share', part: 1, total: 3, places: 4 }).values).toEqual({ sharePercent: '33.3333' });
    expect(runFinance({ operation: 'margin', cost: 60, price: 100 }).values).toEqual({ profit: '40.00', marginPercent: '40.00', markupPercent: '66.67' });
    expect(runFinance({ operation: 'compound_growth', start: 1000, ratePercent: 5, periods: 2 }).values).toEqual({ endValue: '1102.50' });
    expect(runFinance({ operation: 'growth_rate', start: 100, end: 121, periods: 2 }).values).toEqual({ ratePercent: '10.00' });
    expect(runFinance({ operation: 'loan_payment', principal: 1200, annualRatePercent: 0, payments: 12 }).values).toEqual({ payment: '100.00', totalPaid: '1200.00', totalInterest: '0.00' });
    // 0.1 + 0.2 style inputs stay exact.
    expect(runFinance({ operation: 'add_vat', net: 0.1, ratePercent: 200, places: 1 }).values).toEqual({ net: '0.1', vat: '0.2', gross: '0.3' });
  });

  it('returns null where a result is not defined, never a guess', () => {
    expect(runFinance({ operation: 'percentage_change', from: 0, to: 5 }).values.changePercent).toBeNull();
    expect(runFinance({ operation: 'share', part: 5, total: 0 }).values.sharePercent).toBeNull();
    expect(runFinance({ operation: 'growth_rate', start: 0, end: 5, periods: 3 }).values.ratePercent).toBeNull();
  });

  it('carries the not-advice note in English and Estonian on every result', () => {
    for (const operation of FINANCE_OPERATIONS) {
      const request: Record<string, unknown> = { operation, from: 1, to: 2, part: 1, total: 2, net: 1, gross: 1, ratePercent: 1, cost: 1, price: 2, start: 1, end: 2, periods: 1, principal: 1, annualRatePercent: 1, payments: 1 };
      const shape: Record<string, string[]> = { percentage_change: ['from', 'to'], share: ['part', 'total'], add_vat: ['net', 'ratePercent'], remove_vat: ['gross', 'ratePercent'], margin: ['cost', 'price'], compound_growth: ['start', 'ratePercent', 'periods'], growth_rate: ['start', 'end', 'periods'], loan_payment: ['principal', 'annualRatePercent', 'payments'] };
      const result = runFinance(Object.fromEntries([['operation', operation], ...shape[operation]!.map((k) => [k, request[k]])]));
      expect(result.note).toEqual(FINANCE_NOTE);
      expect(result.note.en).toMatch(/not financial/);
      expect(result.note.et).toMatch(/mitte finants/);
    }
  });

  it('refuses malformed and out-of-bounds requests', () => {
    for (const bad of [
      { operation: 'unknown' },
      { operation: 'add_vat', net: 'abc', ratePercent: 24 },
      { operation: 'add_vat', net: '1e400', ratePercent: 24 },
      { operation: 'add_vat', net: Infinity, ratePercent: 24 },
      { operation: 'add_vat', net: 1, ratePercent: 24, extra: true },
      { operation: 'add_vat', net: 1, ratePercent: -100 },
      { operation: 'loan_payment', principal: 1, annualRatePercent: 5, payments: 5000 },
      { operation: 'compound_growth', start: 1, ratePercent: 5, periods: 1.5 },
      { operation: 'share', part: 1, total: 2, places: 40 },
      { operation: 'add_vat', net: 1e16, ratePercent: 1 },
    ]) {
      expect(() => runFinance(bad), JSON.stringify(bad)).toThrow(AnalysisError);
    }
  });
});
