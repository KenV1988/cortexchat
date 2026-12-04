import { Decimal } from 'decimal.js';

/**
 * Small financial calculations done in exact decimal arithmetic. Inputs are
 * numbers or decimal strings; results are decimal strings rounded to the
 * requested number of places (half up), so "0.1 + 0.2" is 0.3.
 */

type Num = number | string | Decimal;
const D = (n: Num) => new Decimal(n);
const out = (n: Decimal, places: number) => n.toDecimalPlaces(places, Decimal.ROUND_HALF_UP).toFixed(places);

/** Change from `from` to `to` as a percentage of `from`. Undefined when `from` is zero. */
export function percentageChange(from: Num, to: Num, places = 2): string | undefined {
  const a = D(from);
  if (a.isZero()) return undefined;
  return out(D(to).minus(a).div(a.abs()).times(100), places);
}

/** `part` as a percentage of `total`. Undefined when the total is zero. */
export function shareOf(part: Num, total: Num, places = 2): string | undefined {
  const t = D(total);
  return t.isZero() ? undefined : out(D(part).div(t).times(100), places);
}

/** Price with VAT added. `rate` is a percentage, e.g. 24. */
export function addVat(net: Num, rate: Num, places = 2): { net: string; vat: string; gross: string } {
  const n = D(net);
  const vat = n.times(D(rate)).div(100);
  return { net: out(n, places), vat: out(vat, places), gross: out(n.plus(vat), places) };
}

/** Net price and VAT contained in a price that includes VAT. */
export function removeVat(gross: Num, rate: Num, places = 2): { net: string; vat: string; gross: string } {
  const g = D(gross);
  const net = g.div(D(rate).div(100).plus(1));
  return { net: out(net, places), vat: out(g.minus(net), places), gross: out(g, places) };
}

/** Margin is profit as a share of the price; markup is profit as a share of the cost. Both in percent. */
export function marginAndMarkup(cost: Num, price: Num, places = 2): { profit: string; marginPercent: string | undefined; markupPercent: string | undefined } {
  const c = D(cost);
  const p = D(price);
  const profit = p.minus(c);
  return { profit: out(profit, places), marginPercent: p.isZero() ? undefined : out(profit.div(p).times(100), places), markupPercent: c.isZero() ? undefined : out(profit.div(c).times(100), places) };
}

/** Value after `periods` periods of growth at `ratePercent` per period. */
export function compoundGrowth(start: Num, ratePercent: Num, periods: number, places = 2): string {
  if (!Number.isInteger(periods) || periods < 0 || periods > 1200) throw new RangeError('periods must be a whole number between 0 and 1200');
  return out(D(start).times(D(ratePercent).div(100).plus(1).pow(periods)), places);
}

/** The constant growth rate per period, in percent, that takes `start` to `end` in `periods` periods (CAGR). */
export function growthRate(start: Num, end: Num, periods: number, places = 2): string | undefined {
  const s = D(start);
  const e = D(end);
  if (s.lte(0) || e.lt(0) || periods <= 0) return undefined;
  return out(e.div(s).pow(D(1).div(periods)).minus(1).times(100), places);
}

/** Fixed periodic payment of an annuity loan. `annualRatePercent` is the yearly rate; payments are monthly unless stated. */
export function loanPayment(principal: Num, annualRatePercent: Num, payments: number, paymentsPerYear = 12, places = 2): { payment: string; totalPaid: string; totalInterest: string } {
  if (!Number.isInteger(payments) || payments <= 0 || payments > 1200) throw new RangeError('payments must be a whole number between 1 and 1200');
  const p = D(principal);
  const r = D(annualRatePercent).div(100).div(paymentsPerYear);
  const payment = r.isZero() ? p.div(payments) : p.times(r).div(D(1).minus(r.plus(1).pow(-payments)));
  const rounded = payment.toDecimalPlaces(places, Decimal.ROUND_HALF_UP);
  const total = rounded.times(payments);
  return { payment: rounded.toFixed(places), totalPaid: total.toFixed(places), totalInterest: total.minus(p).toFixed(places) };
}
