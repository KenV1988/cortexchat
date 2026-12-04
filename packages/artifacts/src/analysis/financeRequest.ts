import { z } from 'zod';
import { AnalysisError } from './run.js';
import { addVat, compoundGrowth, growthRate, loanPayment, marginAndMarkup, percentageChange, removeVat, shareOf } from './finance.js';

/**
 * One validated entry point to the financial helpers, shared by the agent
 * tool and the API. Amounts are numbers or decimal strings; the arithmetic
 * is exact decimal and done by the application. A result is a calculation
 * from the figures given — never advice.
 */

export const FINANCE_NOTE = {
  en: 'This is a calculation from the figures you entered, not financial, tax or investment advice.',
  et: 'See on arvutus sisestatud arvude põhjal, mitte finants-, maksu- ega investeerimisnõuanne.',
} as const;

/** A plain decimal amount: bounded size, no exponent, no text. */
const amount = z.union([
  z.number().refine((n) => Number.isFinite(n) && Math.abs(n) <= 1e15, 'must be a finite number of at most 1e15'),
  z.string().regex(/^-?\d{1,16}(\.\d{1,10})?$/, 'must be a plain decimal number'),
]);
const rate = z.union([
  z.number().refine((n) => Number.isFinite(n) && n > -100 && n <= 1000, 'must be between -100 and 1000'),
  z.string().regex(/^-?\d{1,4}(\.\d{1,10})?$/, 'must be a plain decimal number').refine((s) => Number(s) > -100 && Number(s) <= 1000, 'must be between -100 and 1000'),
]);
const places = z.number().int().min(0).max(8).default(2);
const periods = z.number().int().min(1).max(1200);

export const financeRequestSchema = z.discriminatedUnion('operation', [
  z.object({ operation: z.literal('percentage_change'), from: amount, to: amount, places }).strict(),
  z.object({ operation: z.literal('share'), part: amount, total: amount, places }).strict(),
  z.object({ operation: z.literal('add_vat'), net: amount, ratePercent: rate, places }).strict(),
  z.object({ operation: z.literal('remove_vat'), gross: amount, ratePercent: rate, places }).strict(),
  z.object({ operation: z.literal('margin'), cost: amount, price: amount, places }).strict(),
  z.object({ operation: z.literal('compound_growth'), start: amount, ratePercent: rate, periods: z.number().int().min(0).max(1200), places }).strict(),
  z.object({ operation: z.literal('growth_rate'), start: amount, end: amount, periods, places }).strict(),
  z.object({ operation: z.literal('loan_payment'), principal: amount, annualRatePercent: rate, payments: periods, paymentsPerYear: z.number().int().min(1).max(366).default(12), places }).strict(),
]);
export type FinanceRequest = z.infer<typeof financeRequestSchema>;
export const FINANCE_OPERATIONS = ['percentage_change', 'share', 'add_vat', 'remove_vat', 'margin', 'compound_growth', 'growth_rate', 'loan_payment'] as const;

export interface FinanceResult {
  operation: FinanceRequest['operation'];
  /** Named results as decimal strings; a value that is not defined for the inputs (division by zero) is null. */
  values: Record<string, string | null>;
  /** What was computed, in words, with the inputs. */
  computed: string;
  note: { en: string; et: string };
}

const orNull = (v: string | undefined) => v ?? null;

export function runFinance(raw: unknown): FinanceResult {
  const parsed = financeRequestSchema.safeParse(raw);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw new AnalysisError(`The request is not valid: ${issue ? `${issue.path.join('.') || 'request'}: ${issue.message}` : 'unknown problem'}`, 'invalid_request');
  }
  const r = parsed.data;
  const done = (values: Record<string, string | null>, computed: string): FinanceResult => ({ operation: r.operation, values, computed, note: { ...FINANCE_NOTE } });
  try {
    switch (r.operation) {
      case 'percentage_change':
        return done({ changePercent: orNull(percentageChange(r.from, r.to, r.places)) }, `change from ${r.from} to ${r.to} as a percentage of ${r.from}`);
      case 'share':
        return done({ sharePercent: orNull(shareOf(r.part, r.total, r.places)) }, `${r.part} as a percentage of ${r.total}`);
      case 'add_vat':
        return done(addVat(r.net, r.ratePercent, r.places), `${r.net} plus ${r.ratePercent}% VAT`);
      case 'remove_vat':
        return done(removeVat(r.gross, r.ratePercent, r.places), `net amount and VAT contained in ${r.gross} at ${r.ratePercent}% VAT`);
      case 'margin': {
        const m = marginAndMarkup(r.cost, r.price, r.places);
        return done({ profit: m.profit, marginPercent: orNull(m.marginPercent), markupPercent: orNull(m.markupPercent) }, `profit, margin (share of price) and markup (share of cost) for cost ${r.cost} and price ${r.price}`);
      }
      case 'compound_growth':
        return done({ endValue: compoundGrowth(r.start, r.ratePercent, r.periods, r.places) }, `${r.start} growing ${r.ratePercent}% per period for ${r.periods} periods`);
      case 'growth_rate':
        return done({ ratePercent: orNull(growthRate(r.start, r.end, r.periods, r.places)) }, `constant growth per period taking ${r.start} to ${r.end} in ${r.periods} periods`);
      case 'loan_payment':
        return done(loanPayment(r.principal, r.annualRatePercent, r.payments, r.paymentsPerYear, r.places), `annuity payment for ${r.principal} at ${r.annualRatePercent}% a year, ${r.payments} payments, ${r.paymentsPerYear} a year`);
    }
  } catch (error) {
    throw new AnalysisError(error instanceof Error ? error.message.slice(0, 300) : 'the calculation failed', 'invalid_request');
  }
}
