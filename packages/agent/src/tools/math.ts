import { z } from 'zod';
import { ToolError, type ToolSpec } from '../types.js';

/**
 * Deterministic arithmetic. The expression is parsed by the small grammar
 * below and nothing else — it is never handed to a JavaScript evaluator, so
 * "arithmetic" cannot run code.
 *
 *   expr   := term (('+' | '-') term)*
 *   term   := factor (('*' | '/' | '%' | 'mod') factor)*
 *   unary  := ('-' | '+') unary | power       so -2^2 is -(2^2)
 *   power  := postfix ('^' unary)?
 *   postfix:= primary ('%' | '!')*            a trailing % means "per cent"
 *
 * Percentages as people write them: "15% of 240" is 36, "200 + 15%" is 230.
 * A decimal comma ("1,5") is read as such outside a function call, where a
 * comma separates arguments.
 *   primary:= number | name | name '(' args ')' | '(' expr ')'
 */

const FUNCTIONS: Record<string, { arity: [number, number]; fn: (...a: number[]) => number }> = {
  sqrt: { arity: [1, 1], fn: Math.sqrt },
  cbrt: { arity: [1, 1], fn: Math.cbrt },
  abs: { arity: [1, 1], fn: Math.abs },
  round: { arity: [1, 2], fn: (x, d = 0) => Math.round(x * 10 ** d) / 10 ** d },
  floor: { arity: [1, 1], fn: Math.floor },
  ceil: { arity: [1, 1], fn: Math.ceil },
  ln: { arity: [1, 1], fn: Math.log },
  log: { arity: [1, 2], fn: (x, base) => (base === undefined ? Math.log10(x) : Math.log(x) / Math.log(base)) },
  log2: { arity: [1, 1], fn: Math.log2 },
  exp: { arity: [1, 1], fn: Math.exp },
  sin: { arity: [1, 1], fn: Math.sin },
  cos: { arity: [1, 1], fn: Math.cos },
  tan: { arity: [1, 1], fn: Math.tan },
  min: { arity: [1, 64], fn: Math.min },
  max: { arity: [1, 64], fn: Math.max },
  pow: { arity: [2, 2], fn: Math.pow },
};
const CONSTANTS: Record<string, number> = { pi: Math.PI, e: Math.E };
const MAX_EXPRESSION = 500;

export function evaluateExpression(source: string): number {
  if (source.length > MAX_EXPRESSION) throw new ToolError('the expression is too long', 'invalid_expression');
  const text = source.replace(/[\s ]+/g, ' ').trim();
  let pos = 0;
  let depth = 0;
  let callDepth = 0;
  const fail = (message: string): never => {
    throw new ToolError(`${message} (at position ${pos + 1})`, 'invalid_expression');
  };
  const skip = () => {
    while (text[pos] === ' ') pos++;
  };
  const peek = () => {
    skip();
    return text[pos];
  };
  const eat = (ch: string) => {
    if (peek() === ch) {
      pos++;
      return true;
    }
    return false;
  };

  function primary(): number {
    skip();
    const numberMatch = (callDepth === 0 ? /^(?:\d+(?:[.,]\d+)?|\.\d+)(?:[eE][+-]?\d+)?/ : /^(?:\d+(?:\.\d+)?|\.\d+)(?:[eE][+-]?\d+)?/).exec(text.slice(pos));
    if (numberMatch) {
      pos += numberMatch[0].length;
      return Number(numberMatch[0].replace(',', '.'));
    }
    const nameMatch = /^[a-zA-Z_][a-zA-Z0-9_]*/.exec(text.slice(pos));
    if (nameMatch) {
      const name = nameMatch[0].toLowerCase();
      pos += nameMatch[0].length;
      if (eat('(')) {
        const def = FUNCTIONS[name];
        if (!def) return fail(`unknown function "${name}"`);
        const args: number[] = [];
        callDepth++;
        if (!eat(')')) {
          do args.push(expr());
          while (eat(','));
          if (!eat(')')) fail('expected ")"');
        }
        callDepth--;
        if (args.length < def.arity[0] || args.length > def.arity[1]) fail(`"${name}" takes ${def.arity[0] === def.arity[1] ? def.arity[0] : `${def.arity[0]}–${def.arity[1]}`} argument(s)`);
        return def.fn(...args);
      }
      const constant = CONSTANTS[name];
      if (constant === undefined) return fail(`unknown name "${name}"`);
      return constant;
    }
    if (eat('(')) {
      if (++depth > 50) fail('too deeply nested');
      const value = expr();
      depth--;
      if (!eat(')')) fail('expected ")"');
      return value;
    }
    return fail(pos >= text.length ? 'the expression ends too early' : `unexpected "${text[pos]}"`);
  }

  function postfix(): number {
    let value = primary();
    for (;;) {
      skip();
      // "50%" is a percentage; "50 % 3" is a remainder. A % followed by an operand is the remainder operator.
      if (/^%\s*(?:of|from)\b/i.test(text.slice(pos))) {
        // "15% of 240"
        pos += /^%\s*(?:of|from)/i.exec(text.slice(pos))![0].length;
        value = (value / 100) * unary();
      } else if (text[pos] === '%' && !/^%\s*[\d.(a-zA-Z_]/.test(text.slice(pos))) {
        pos++;
        value /= 100;
      } else if (text[pos] === '!') {
        pos++;
        if (!Number.isInteger(value) || value < 0 || value > 170) fail('factorial needs an integer from 0 to 170');
        let f = 1;
        for (let i = 2; i <= value; i++) f *= i;
        value = f;
      } else return value;
    }
  }

  function unary(): number {
    if (eat('-') || eat('−')) return -unary();
    if (eat('+')) return unary();
    const base = postfix();
    if (eat('^')) return Math.pow(base, unary());
    return base;
  }

  const factor = unary;

  /** "200 + 15%": a bare percentage added to or taken from a value means that share of the value. */
  function barePercent(): number | undefined {
    const m = /^\s*(\d+(?:[.,]\d+)?)\s*%\s*(?=$|[)+\-−,])/.exec(text.slice(pos));
    if (!m) return undefined;
    pos += m[0].length;
    return Number(m[1]!.replace(',', '.'));
  }

  function term(): number {
    let value = factor();
    for (;;) {
      skip();
      if (eat('*') || eat('×') || eat('·')) value *= factor();
      else if (eat('/') || eat('÷')) {
        const d = factor();
        if (d === 0) fail('division by zero');
        value /= d;
      } else if (text[pos] === '%') {
        pos++;
        const d = factor();
        if (d === 0) fail('division by zero');
        value %= d;
      } else if (/^mod\b/i.test(text.slice(pos))) {
        pos += 3;
        const d = factor();
        if (d === 0) fail('division by zero');
        value %= d;
      } else return value;
    }
  }

  function expr(): number {
    let value = term();
    for (;;) {
      if (eat('+')) {
        const pct = barePercent();
        value = pct === undefined ? value + term() : value * (1 + pct / 100);
      } else if (eat('-') || eat('−')) {
        const pct = barePercent();
        value = pct === undefined ? value - term() : value * (1 - pct / 100);
      } else return value;
    }
  }

  const result = expr();
  skip();
  if (pos < text.length) fail(`unexpected "${text[pos]}"`);
  if (!Number.isFinite(result)) throw new ToolError('the result is not a finite number', 'not_finite');
  return result;
}

/** Removes binary floating-point noise (0.1 + 0.2) without hiding real precision. */
export function tidy(n: number): number {
  return Number.parseFloat(n.toPrecision(15));
}

export interface Statistics {
  count: number;
  sum: number;
  mean: number;
  median: number;
  min: number;
  max: number;
  range: number;
  variance: number;
  standardDeviation: number;
  sampleVariance: number | null;
  sampleStandardDeviation: number | null;
  mode: number[];
}

export function statistics(values: number[]): Statistics {
  if (values.length === 0) throw new ToolError('no numbers were given', 'invalid_arguments');
  const sorted = [...values].sort((a, b) => a - b);
  const n = sorted.length;
  const sum = sorted.reduce((a, b) => a + b, 0);
  const mean = sum / n;
  const squares = sorted.reduce((a, b) => a + (b - mean) ** 2, 0);
  const counts = new Map<number, number>();
  for (const v of sorted) counts.set(v, (counts.get(v) ?? 0) + 1);
  const top = Math.max(...counts.values());
  return {
    count: n,
    sum: tidy(sum),
    mean: tidy(mean),
    median: tidy(n % 2 ? sorted[(n - 1) / 2]! : (sorted[n / 2 - 1]! + sorted[n / 2]!) / 2),
    min: sorted[0]!,
    max: sorted[n - 1]!,
    range: tidy(sorted[n - 1]! - sorted[0]!),
    variance: tidy(squares / n),
    standardDeviation: tidy(Math.sqrt(squares / n)),
    sampleVariance: n > 1 ? tidy(squares / (n - 1)) : null,
    sampleStandardDeviation: n > 1 ? tidy(Math.sqrt(squares / (n - 1))) : null,
    mode: top > 1 ? [...counts].filter(([, c]) => c === top).map(([v]) => v) : [],
  };
}

/** Factor to the base unit of each dimension. Exact definitions (SI, international yard and pound, binary and decimal bytes). */
const UNITS: Record<string, Record<string, number>> = {
  length: { mm: 0.001, cm: 0.01, m: 1, km: 1000, in: 0.0254, ft: 0.3048, yd: 0.9144, mi: 1609.344, nmi: 1852 },
  mass: { mg: 1e-6, g: 0.001, kg: 1, t: 1000, oz: 0.028349523125, lb: 0.45359237 },
  time: { ms: 0.001, s: 1, min: 60, h: 3600, d: 86400, wk: 604800 },
  area: { cm2: 1e-4, m2: 1, ha: 1e4, km2: 1e6, ft2: 0.09290304, ac: 4046.8564224 },
  volume: { ml: 1e-6, l: 0.001, m3: 1, tsp: 4.92892159375e-6, tbsp: 1.478676478125e-5, cup: 2.365882365e-4, gal: 0.003785411784 },
  speed: { 'm/s': 1, 'km/h': 1 / 3.6, mph: 0.44704, kn: 1852 / 3600 },
  data: { bit: 0.125, b: 1, kb: 1000, mb: 1e6, gb: 1e9, tb: 1e12, kib: 1024, mib: 1024 ** 2, gib: 1024 ** 3, tib: 1024 ** 4 },
  energy: { j: 1, kj: 1000, wh: 3600, kwh: 3.6e6, cal: 4.184, kcal: 4184 },
  pressure: { pa: 1, kpa: 1000, bar: 1e5, psi: 6894.757293168, atm: 101325 },
};
const TEMPERATURE = new Set(['c', 'f', 'k']);
const ALIASES: Record<string, string> = {
  meter: 'm', meters: 'm', metre: 'm', metres: 'm', meeter: 'm', meetrit: 'm', kilometer: 'km', kilometers: 'km', kilometre: 'km', kilomeeter: 'km', kilomeetrit: 'km', centimeter: 'cm', sentimeeter: 'cm', millimeter: 'mm',
  inch: 'in', inches: 'in', toll: 'in', tolli: 'in', foot: 'ft', feet: 'ft', jalg: 'ft', jalga: 'ft', yard: 'yd', mile: 'mi', miles: 'mi', miil: 'mi', miili: 'mi',
  gram: 'g', grams: 'g', gramm: 'g', grammi: 'g', kilogram: 'kg', kilograms: 'kg', kilogramm: 'kg', kilogrammi: 'kg', tonne: 't', tonn: 't', tonni: 't', ounce: 'oz', pound: 'lb', pounds: 'lb', lbs: 'lb', nael: 'lb', naela: 'lb',
  second: 's', seconds: 's', sec: 's', sekund: 's', sekundit: 's', minute: 'min', minutes: 'min', minut: 'min', minutit: 'min', hour: 'h', hours: 'h', hr: 'h', tund: 'h', tundi: 'h', day: 'd', days: 'd', päev: 'd', päeva: 'd', week: 'wk', weeks: 'wk', nädal: 'wk', nädalat: 'wk',
  liter: 'l', liters: 'l', litre: 'l', liiter: 'l', liitrit: 'l', milliliter: 'ml', gallon: 'gal', hectare: 'ha', hektar: 'ha', hektarit: 'ha', acre: 'ac',
  kph: 'km/h', kmh: 'km/h', knot: 'kn', knots: 'kn', byte: 'b', bytes: 'b', bait: 'b', baiti: 'b',
  celsius: 'c', '°c': 'c', fahrenheit: 'f', '°f': 'f', kelvin: 'k',
};

function unitKey(unit: string): string {
  const u = unit.trim().toLowerCase().replace(/²/g, '2').replace(/³/g, '3');
  return ALIASES[u] ?? u;
}

export function convertUnits(value: number, from: string, to: string): { value: number; dimension: string } {
  const a = unitKey(from);
  const b = unitKey(to);
  if (TEMPERATURE.has(a) && TEMPERATURE.has(b)) {
    const kelvin = a === 'c' ? value + 273.15 : a === 'f' ? ((value - 32) * 5) / 9 + 273.15 : value;
    if (kelvin < 0) throw new ToolError('that is below absolute zero', 'invalid_arguments');
    return { value: tidy(b === 'c' ? kelvin - 273.15 : b === 'f' ? ((kelvin - 273.15) * 9) / 5 + 32 : kelvin), dimension: 'temperature' };
  }
  for (const [dimension, table] of Object.entries(UNITS)) {
    const fa = table[a];
    const fb = table[b];
    if (fa !== undefined && fb !== undefined) return { value: tidy((value * fa) / fb), dimension };
  }
  throw new ToolError(`cannot convert "${from}" to "${to}": unknown unit, or the units measure different things`, 'invalid_arguments');
}

const finite = z.number().refine(Number.isFinite, 'must be a finite number');

export const mathTools: ToolSpec[] = [
  {
    id: 'math_eval',
    name: 'Calculator',
    description: 'Evaluate an arithmetic expression exactly. Supports + - * / % ^, parentheses, percentages ("15% * 80"), factorial, and sqrt, abs, round, floor, ceil, ln, log, exp, sin, cos, tan, min, max, pow, pi, e. Use it for every calculation instead of computing in your head.',
    input: z.object({ expression: z.string().min(1).max(MAX_EXPRESSION) }).strict(),
    output: z.object({ expression: z.string(), result: z.number() }),
    category: 'read',
    sideEffect: 'none',
    platforms: ['win32', 'linux', 'darwin'],
    timeoutMs: 2_000,
    network: false,
    resources: { cpu: 'low' },
    needsWorkspace: false,
    onError: 'report',
    run: async (args) => {
      const { expression } = args as { expression: string };
      return { expression, result: tidy(evaluateExpression(expression)) };
    },
  },
  {
    id: 'math_stats',
    name: 'Statistics',
    description: 'Descriptive statistics of a list of numbers: count, sum, mean, median, mode, min, max, range, variance and standard deviation (population and sample).',
    input: z.object({ values: z.array(finite).min(1).max(100_000) }).strict(),
    output: z.object({ count: z.number(), sum: z.number(), mean: z.number(), median: z.number(), min: z.number(), max: z.number(), range: z.number(), variance: z.number(), standardDeviation: z.number(), sampleVariance: z.number().nullable(), sampleStandardDeviation: z.number().nullable(), mode: z.array(z.number()) }),
    category: 'read',
    sideEffect: 'none',
    platforms: ['win32', 'linux', 'darwin'],
    timeoutMs: 5_000,
    network: false,
    resources: { cpu: 'low' },
    needsWorkspace: false,
    onError: 'report',
    run: async (args) => statistics((args as { values: number[] }).values),
  },
  {
    id: 'math_convert',
    name: 'Unit conversion',
    description: 'Convert a value between units of the same kind: length, mass, time, area, volume, speed, data size, energy, pressure, temperature (c, f, k). Example units: km, mi, kg, lb, l, gal, km/h, mph, mb, gib, kwh.',
    input: z.object({ value: finite, from: z.string().min(1).max(20), to: z.string().min(1).max(20) }).strict(),
    output: z.object({ value: z.number(), from: z.string(), to: z.string(), result: z.number(), dimension: z.string() }),
    category: 'read',
    sideEffect: 'none',
    platforms: ['win32', 'linux', 'darwin'],
    timeoutMs: 2_000,
    network: false,
    resources: { cpu: 'low' },
    needsWorkspace: false,
    onError: 'report',
    run: async (args) => {
      const { value, from, to } = args as { value: number; from: string; to: string };
      const r = convertUnits(value, from, to);
      return { value, from, to, result: r.value, dimension: r.dimension };
    },
  },
];
