import { describe, expect, it } from 'vitest';
import { condenseText, estimateMessagesTokens, estimateTokens } from '../tokens.js';

describe('estimateTokens', () => {
  it('is zero for empty text and roughly chars/4 for ASCII', () => {
    expect(estimateTokens('')).toBe(0);
    expect(estimateTokens('a'.repeat(400))).toBe(100);
  });

  it('counts non-ASCII text (Estonian, Cyrillic, CJK) more conservatively than ASCII', () => {
    const english = 'ooo'.repeat(100);
    const estonian = 'õäü'.repeat(100);
    expect(estimateTokens(estonian)).toBeGreaterThan(estimateTokens(english) * 2);
    expect(estimateTokens('漢字'.repeat(50))).toBe(100);
  });

  it('adds per-message overhead', () => {
    expect(estimateMessagesTokens([{ content: 'abcd' }, { content: 'abcd' }])).toBe(2 * (1 + 4));
  });
});

describe('condenseText', () => {
  it('returns short text unchanged', () => {
    expect(condenseText('short', 100)).toEqual({ text: 'short', condensed: false, omittedChars: 0 });
  });

  it('fits the budget, keeps the beginning and end, and marks the omission explicitly', () => {
    const text = `START ${'x'.repeat(40_000)} END`;
    const result = condenseText(text, 500);
    expect(result.condensed).toBe(true);
    expect(estimateTokens(result.text)).toBeLessThanOrEqual(500);
    expect(result.text.startsWith('START')).toBe(true);
    expect(result.text.endsWith('END')).toBe(true);
    expect(result.text).toMatch(/\d+ characters omitted/);
    expect(result.omittedChars).toBeGreaterThan(30_000);
  });

  it('stays within budget for non-ASCII text, where a fixed chars-per-token ratio would overshoot', () => {
    const result = condenseText('õ'.repeat(20_000), 400);
    expect(estimateTokens(result.text)).toBeLessThanOrEqual(400);
  });

  it('degrades to just the marker when the budget is too small for any content', () => {
    const result = condenseText('y'.repeat(5000), 5);
    expect(result.condensed).toBe(true);
    expect(result.text).toMatch(/characters omitted/);
  });
});
