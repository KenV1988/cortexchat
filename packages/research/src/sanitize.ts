import { createHash } from 'node:crypto';
import { detectSecrets, detectSensitive } from '@cortexchat/core';

/**
 * Checks text before it leaves the computer in a search query or a URL.
 *
 * Three outcomes:
 *  - ok:        nothing private was recognised;
 *  - refuse:    it contains a secret, or is too long to be a query — never sent;
 *  - disclose:  it contains personal data or repeats private text (a memory,
 *               a document, a file) that the user did not type in this
 *               request — sent only after the user saw it and agreed.
 *
 * Recognition is bounded: word sequences and identifier-like tokens. A
 * private fact reworded by a model is not recognised; that limit is why
 * private material is kept out of research prompts in the first place.
 */

export const MAX_OUTBOUND_CHARS = 400;
const NGRAM = 5;
const MAX_GRAMS = 200_000;
const MAX_TOKENS = 50_000;

const words = (text: string): string[] =>
  text
    .toLowerCase()
    .normalize('NFKC')
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);

const hash = (s: string): string => createHash('sha256').update(s).digest('base64').slice(0, 12);

/** Tokens that identify something specific: e-mail addresses, long numbers, hex strings, host names, long mixed codes. */
export function identifierLikeTokens(text: string): string[] {
  const found = new Set<string>();
  const add = (re: RegExp) => {
    for (const m of text.matchAll(re)) found.add(m[0].toLowerCase().replace(/[.,;:]+$/, ''));
  };
  add(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g); // e-mail
  add(/\b\d[\d -]{5,}\d\b/g); // long numbers (phone, account, registry code)
  add(/\b[0-9a-f]{12,}\b/gi); // hashes
  add(/\b(?:[a-z0-9-]+\.)+[a-z]{2,}\b/gi); // host names
  add(/\b(?=[A-Za-z0-9_-]*\d)(?=[A-Za-z0-9_-]*[A-Za-z])[A-Za-z0-9_-]{8,}\b/g); // mixed codes
  return [...found].map((t) => t.replace(/[ -]/g, '')).filter((t) => t.length >= 6);
}

export interface PrivateMatch {
  label: string;
  excerpt: string;
}

/** Remembers fingerprints (not the text) of private material a task has seen. */
export class PrivateTextIndex {
  private readonly grams = new Map<string, string>();
  private readonly tokens = new Map<string, string>();

  /** Adds private text under a label shown to the user ("memory", "document Contract.pdf", "file src/app.ts"). */
  add(text: string, label: string): void {
    const w = words(text);
    for (let i = 0; i + NGRAM <= w.length && this.grams.size < MAX_GRAMS; i++) {
      const key = hash(w.slice(i, i + NGRAM).join(' '));
      if (!this.grams.has(key)) this.grams.set(key, label);
    }
    for (const token of identifierLikeTokens(text)) {
      if (this.tokens.size >= MAX_TOKENS) break;
      const key = hash(token);
      if (!this.tokens.has(key)) this.tokens.set(key, label);
    }
  }

  get size(): number {
    return this.grams.size + this.tokens.size;
  }

  /** Parts of `text` that repeat private material and that the user did not type in `userRequest`. */
  matches(text: string, userRequest = ''): PrivateMatch[] {
    const out: PrivateMatch[] = [];
    const seen = new Set<string>();
    const push = (label: string, excerpt: string) => {
      const key = `${label}\n${excerpt}`;
      if (seen.has(key) || out.length >= 8) return;
      seen.add(key);
      out.push({ label, excerpt: excerpt.slice(0, 120) });
    };
    const own = new Set(identifierLikeTokens(userRequest));
    for (const token of identifierLikeTokens(text)) {
      if (own.has(token)) continue;
      const label = this.tokens.get(hash(token));
      if (label) push(label, token);
    }
    const ownWords = words(userRequest);
    const ownGrams = new Set<string>();
    for (let i = 0; i + NGRAM <= ownWords.length; i++) ownGrams.add(ownWords.slice(i, i + NGRAM).join(' '));
    const w = words(text);
    for (let i = 0; i + NGRAM <= w.length; i++) {
      const gram = w.slice(i, i + NGRAM).join(' ');
      if (ownGrams.has(gram)) continue;
      const label = this.grams.get(hash(gram));
      if (label) push(label, gram);
    }
    return out;
  }
}

export type OutboundVerdict =
  | { verdict: 'ok' }
  | { verdict: 'refuse'; reason: string }
  | { verdict: 'disclose'; reason: string; matches: PrivateMatch[] };

export interface OutboundContext {
  /** What the user typed for this task. Their own words are theirs to send. */
  userRequest?: string;
  privateIndex?: PrivateTextIndex;
}

export function checkOutboundText(text: string, context: OutboundContext = {}): OutboundVerdict {
  if (text.length > MAX_OUTBOUND_CHARS) return { verdict: 'refuse', reason: `longer than ${MAX_OUTBOUND_CHARS} characters; a search query that long is not sent` };
  const secrets = detectSecrets(text);
  if (secrets.found) return { verdict: 'refuse', reason: `it looks like it contains a secret (${secrets.kinds.join(', ')})` };

  const userRequest = context.userRequest ?? '';
  const matches: PrivateMatch[] = [];
  const reasons: string[] = [];

  const sensitive = detectSensitive(text);
  if (sensitive.length) {
    // Categories the user's own request already touches are theirs to search for.
    const own = new Set(detectSensitive(userRequest));
    const added = sensitive.filter((c) => !own.has(c));
    if (added.length) {
      reasons.push(`mentions personal information (${added.join(', ')}) that is not in your request`);
      for (const c of added) matches.push({ label: 'personal information', excerpt: c });
    }
  }
  // E-mail addresses and phone-like numbers the user did not type.
  const ownTokens = new Set(identifierLikeTokens(userRequest));
  for (const m of text.matchAll(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g)) {
    if (!ownTokens.has(m[0].toLowerCase())) {
      matches.push({ label: 'e-mail address', excerpt: m[0] });
      if (!reasons.includes('contains an e-mail address that is not in your request')) reasons.push('contains an e-mail address that is not in your request');
    }
  }
  const overlap = context.privateIndex?.matches(text, userRequest) ?? [];
  if (overlap.length) {
    reasons.push('repeats text from private material');
    matches.push(...overlap);
  }
  if (reasons.length) return { verdict: 'disclose', reason: reasons.join('; '), matches: matches.slice(0, 8) };
  return { verdict: 'ok' };
}

/** The same check for an address: its path and query, decoded. The host itself is judged by the URL policy. */
export function checkOutboundUrl(rawUrl: string, context: OutboundContext = {}): OutboundVerdict {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return { verdict: 'refuse', reason: 'not a valid address' };
  }
  let carried = `${url.pathname} ${url.search.replace(/^\?/, '').replace(/[&=]/g, ' ')}`;
  try {
    carried = decodeURIComponent(carried.replace(/\+/g, ' '));
  } catch {
    /* keep the undecoded text */
  }
  if (rawUrl.length > 2000) return { verdict: 'refuse', reason: 'the address is longer than 2,000 characters' };
  // A URL the user typed is theirs to open.
  if (context.userRequest && context.userRequest.includes(rawUrl)) return { verdict: 'ok' };
  const secrets = detectSecrets(carried);
  if (secrets.found) return { verdict: 'refuse', reason: `the address looks like it carries a secret (${secrets.kinds.join(', ')})` };
  const verdict = checkOutboundText(carried.slice(0, MAX_OUTBOUND_CHARS), { ...context, userRequest: `${context.userRequest ?? ''} ${url.hostname}` });
  return verdict;
}
