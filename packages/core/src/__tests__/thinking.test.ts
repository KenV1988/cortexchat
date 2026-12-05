import { describe, expect, it } from 'vitest';
import { classify } from '../classifier.js';
import { decideThinking } from '../thinking.js';
import type { IntelligenceMode } from '../types.js';

const decide = (text: string, mode?: IntelligenceMode) => {
  const v = classify([{ role: 'user', content: text }]);
  return decideThinking({ category: v.category, confidence: v.confidence, estimatedTokens: v.estimatedTokens, ...(mode ? { mode } : {}) });
};

const LONG_CODE_TASK = `Refactor this module so that the cache is invalidated per user and the database calls are batched.
${'function load(id) { return db.get(id); } // keep the public API stable and add tests for each branch\n'.repeat(12)}`;
const REASONING_QUESTION =
  'Compare the long-term costs and risks of renting versus buying a flat in Tallinn for a family that may move abroad in five years, and explain which factors matter most and why.';

describe('decideThinking — the app always decides, never the model default', () => {
  it('Auto: no reasoning for greetings, simple questions, translations, summaries and plain calculations (EN and ET)', () => {
    for (const text of [
      'Hi!',
      'Tere!',
      'What is the capital of Estonia?',
      'Mis on Eesti pealinn?',
      'What is 17 * 23?',
      'Translate "good morning" into Estonian.',
      'Summarise this paragraph in two sentences: the meeting moved to Friday and the budget was approved.',
      'How are you today?',
    ]) {
      expect(decide(text).think, text).toBe(false);
    }
  });

  it('Auto: reasoning for an explicit, substantial reasoning request and for large coding tasks', () => {
    expect(decide(REASONING_QUESTION).think).toBe(true);
    expect(decide(LONG_CODE_TASK).think).toBe(true);
  });

  it('Fast: never', () => {
    expect(decide(REASONING_QUESTION, 'fast').think).toBe(false);
    expect(decide(LONG_CODE_TASK, 'fast').think).toBe(false);
  });

  it('Balanced: off for ordinary requests, on only for substantial reasoning', () => {
    expect(decide('What is the capital of Estonia?', 'balanced').think).toBe(false);
    expect(decide(LONG_CODE_TASK, 'balanced').think).toBe(false);
    expect(decide(`${REASONING_QUESTION} Please weigh interest rates, maintenance, property tax, the time it takes to resell, the cost of moving twice, rental market trends in Tallinn and what happens if we stay longer than planned.`, 'balanced').think).toBe(true);
  });

  it('Deep Think: on with the larger reasoning share, except for greetings', () => {
    const d = decide('What is the capital of Estonia?', 'deep');
    expect(d).toMatchObject({ think: true, budgetShare: 0.75, maxReasoningMs: 240_000 });
    expect(decide('Hello', 'deep').think).toBe(false);
  });

  it('Coding: no reasoning for a simple explanation or a small edit; reasoning for a substantial task', () => {
    expect(decide('What does Array.prototype.map do?', 'coding').think).toBe(false);
    expect(decide('Rename the variable x to count in this function: function f(x) { return x + 1; }', 'coding').think).toBe(false);
    expect(decide(LONG_CODE_TASK, 'coding').think).toBe(true);
  });

  it('an enabled decision always leaves part of the reply budget for the answer', () => {
    for (const mode of ['auto', 'balanced', 'deep', 'coding', 'private'] as const) {
      const d = decide(`${REASONING_QUESTION} ${REASONING_QUESTION}`, mode);
      if (d.think) {
        expect(d.budgetShare).toBeLessThan(1);
        expect(d.maxReasoningMs).toBeGreaterThan(0);
        expect(d.maxReasoningMs).toBeLessThanOrEqual(240_000);
      }
    }
  });
});
