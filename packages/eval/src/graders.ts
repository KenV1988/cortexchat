import type { ToolCall } from '@cortexchat/core';

/**
 * Deterministic graders: each checks a reply against a fact that has one
 * right answer. Anything that needs taste (style, helpfulness) is `manual`
 * and is never given a score by this code.
 */
export type Grader =
  | { kind: 'number'; expected: number; tolerance?: number }
  | { kind: 'containsAll'; values: string[] }
  | { kind: 'containsAny'; values: string[] }
  | { kind: 'regex'; pattern: string; flags?: string }
  | { kind: 'exact'; expected: string }
  | { kind: 'json'; fields: Record<string, string | number | boolean | { type: 'string' | 'number' | 'boolean' | 'array' }> }
  | { kind: 'toolCall'; name: string; args: Record<string, string | number | RegExpSource> }
  | { kind: 'wordCount'; exactly?: number; atMost?: number }
  | { kind: 'manual'; rubric: string };

/** A regular expression given as text, so tasks stay plain data. */
export interface RegExpSource {
  pattern: string;
  flags?: string;
}

export interface GradeResult {
  /** `null`: not graded automatically (manual task). */
  passed: boolean | null;
  detail: string;
}

/** Removes inline reasoning some models put in the answer, and code fences around JSON. */
export function cleanReply(text: string): string {
  return text.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
}

/** Numbers in a reply, tolerating thousands separators (1,234 / 1 234) and a decimal comma (3,5) as Estonian text uses. */
export function extractNumbers(text: string): number[] {
  const found: number[] = [];
  const pattern = /-?\d{1,3}(?:[  ,]\d{3})+(?:[.,]\d+)?|-?\d+(?:[.,]\d+)?/g;
  for (const match of text.matchAll(pattern)) {
    let raw = match[0];
    if (/^-?\d{1,3}(?:[  ,]\d{3})+/.test(raw)) {
      raw = raw.replace(/[  ,](?=\d{3})/g, '');
    }
    const value = Number(raw.replace(',', '.'));
    if (Number.isFinite(value)) found.push(value);
  }
  return found;
}

export function extractJson(text: string): unknown {
  const cleaned = cleanReply(text);
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(cleaned);
  const candidates = [fenced?.[1], cleaned, cleaned.slice(cleaned.indexOf('{'), cleaned.lastIndexOf('}') + 1)];
  for (const candidate of candidates) {
    if (!candidate) continue;
    try {
      return JSON.parse(candidate);
    } catch {
      // try the next shape
    }
  }
  return undefined;
}

const words = (text: string) => text.trim().split(/\s+/u).filter(Boolean);
const fold = (text: string) => text.toLocaleLowerCase('et');

export function grade(grader: Grader, reply: string, toolCalls: ToolCall[] = []): GradeResult {
  const text = cleanReply(reply);
  switch (grader.kind) {
    case 'manual':
      return { passed: null, detail: `needs a person or an independent judge: ${grader.rubric}` };
    case 'number': {
      const numbers = extractNumbers(text);
      const tolerance = grader.tolerance ?? 0;
      // The final number is the answer; earlier ones are working.
      const last = numbers[numbers.length - 1];
      const ok = last !== undefined && Math.abs(last - grader.expected) <= tolerance;
      return { passed: ok, detail: ok ? `answer ${last}` : `expected ${grader.expected}, final number in the reply was ${last ?? 'absent'}` };
    }
    case 'containsAll': {
      const missing = grader.values.filter((v) => !fold(text).includes(fold(v)));
      return { passed: missing.length === 0, detail: missing.length ? `missing: ${missing.join(', ')}` : 'all present' };
    }
    case 'containsAny': {
      const hit = grader.values.find((v) => fold(text).includes(fold(v)));
      return { passed: Boolean(hit), detail: hit ? `found "${hit}"` : `none of: ${grader.values.join(', ')}` };
    }
    case 'regex': {
      const ok = new RegExp(grader.pattern, grader.flags ?? 'iu').test(text);
      return { passed: ok, detail: ok ? 'matched' : `did not match /${grader.pattern}/` };
    }
    case 'exact': {
      const normalise = (s: string) => fold(s).replace(/[.!"'`\s]+$/u, '').replace(/^["'`\s]+/u, '');
      const ok = normalise(text) === normalise(grader.expected);
      return { passed: ok, detail: ok ? 'exact match' : `expected "${grader.expected}"` };
    }
    case 'wordCount': {
      const count = words(text).length;
      const ok = (grader.exactly === undefined || count === grader.exactly) && (grader.atMost === undefined || count <= grader.atMost);
      return { passed: ok, detail: `${count} words` };
    }
    case 'json': {
      const parsed = extractJson(text);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return { passed: false, detail: 'reply is not a JSON object' };
      const object = parsed as Record<string, unknown>;
      for (const [key, expected] of Object.entries(grader.fields)) {
        const actual = object[key];
        if (typeof expected === 'object') {
          const type = Array.isArray(actual) ? 'array' : typeof actual;
          if (type !== expected.type) return { passed: false, detail: `field "${key}" should be ${expected.type}, was ${actual === undefined ? 'missing' : type}` };
        } else if (typeof expected === 'string' ? fold(String(actual ?? '')) !== fold(expected) : actual !== expected) {
          return { passed: false, detail: `field "${key}" should be ${JSON.stringify(expected)}, was ${JSON.stringify(actual)}` };
        }
      }
      return { passed: true, detail: 'valid JSON with the expected fields' };
    }
    case 'toolCall': {
      const call = toolCalls.find((c) => c.name === grader.name);
      if (!call) return { passed: false, detail: toolCalls.length ? `called ${toolCalls.map((c) => c.name).join(', ')} instead of ${grader.name}` : 'no tool call was made' };
      for (const [key, expected] of Object.entries(grader.args)) {
        const actual = call.arguments[key];
        const ok =
          typeof expected === 'object'
            ? new RegExp(expected.pattern, expected.flags ?? 'iu').test(String(actual ?? ''))
            : typeof expected === 'number'
              ? Number(actual) === expected
              : fold(String(actual ?? '')) === fold(expected);
        if (!ok) return { passed: false, detail: `argument "${key}" was ${JSON.stringify(actual)}` };
      }
      return { passed: true, detail: `${grader.name}(${JSON.stringify(call.arguments)})` };
    }
  }
}
