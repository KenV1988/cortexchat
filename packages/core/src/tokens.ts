import type { Message } from './types.js';

/**
 * Deterministic, dependency-free token estimation.
 *
 * Real tokenizers differ per model, and loading one per model would break
 * the "core has no dependencies and does no I/O" rule. Every budget in the
 * system is therefore computed from this estimate plus a safety margin (see
 * contextBudget.ts) rather than from an exact count.
 *
 * The estimate is deliberately conservative for non-English text: BPE
 * vocabularies are trained mostly on English, so letters outside ASCII
 * (Estonian õ/ä/ö/ü/š/ž, Cyrillic, CJK, emoji) usually cost a token or more
 * each, while plain ASCII averages roughly four characters per token.
 */
export function estimateTokens(text: string): number {
  if (!text) return 0;
  let ascii = 0;
  let other = 0;
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) < 128) ascii++;
    else other++;
  }
  return Math.ceil(ascii / 4 + other);
}

/** Chat templates wrap every message in role markers; budget a few tokens for that. */
export const MESSAGE_OVERHEAD_TOKENS = 4;

export function estimateMessageTokens(message: Pick<Message, 'content'>): number {
  return estimateTokens(message.content) + MESSAGE_OVERHEAD_TOKENS;
}

export function estimateMessagesTokens(messages: ReadonlyArray<Pick<Message, 'content'>>): number {
  let total = 0;
  for (const m of messages) total += estimateMessageTokens(m);
  return total;
}

/**
 * Shortens `text` to roughly `maxTokens` by keeping its beginning and end and
 * replacing the middle with an explicit marker. Used when a single message is
 * larger than the context it has to fit into: the omission is always visible
 * to the model (and, through the context report, to the user) — never silent.
 */
export function condenseText(text: string, maxTokens: number): { text: string; condensed: boolean; omittedChars: number } {
  if (estimateTokens(text) <= maxTokens) return { text, condensed: false, omittedChars: 0 };

  const marker = (n: number) => `\n\n[… ${n} characters omitted here to fit the model's context window; the full text is stored in the conversation …]\n\n`;
  const markerTokens = estimateTokens(marker(text.length));
  const available = Math.max(maxTokens - markerTokens, 0);
  if (available <= 0) {
    return { text: marker(text.length).trim(), condensed: true, omittedChars: text.length };
  }

  // Binary-search the number of characters we can keep: the estimate depends
  // on the character mix, so a fixed chars-per-token ratio would overshoot
  // on non-ASCII text.
  let lo = 0;
  let hi = text.length;
  const build = (keep: number) => {
    const head = Math.ceil(keep * 0.6);
    const tail = keep - head;
    return { head: text.slice(0, head), tail: tail > 0 ? text.slice(text.length - tail) : '' };
  };
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    const { head, tail } = build(mid);
    if (estimateTokens(head) + estimateTokens(tail) <= available) lo = mid;
    else hi = mid - 1;
  }
  const { head, tail } = build(lo);
  const omitted = text.length - lo;
  return { text: `${head}${marker(omitted)}${tail}`, condensed: true, omittedChars: omitted };
}
