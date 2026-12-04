import { describe, expect, it } from 'vitest';
import { planContextBudget } from '../contextBudget.js';

const sum = (p: ReturnType<typeof planContextBudget>) =>
  p.system + p.toolDefinitions + p.summary + p.memories + p.documents + p.toolResponses + p.history;

describe('planContextBudget', () => {
  it('never allocates more than the input budget, and leaves the reply reserve free', () => {
    for (const contextWindow of [2048, 4096, 8192, 32768, 128000]) {
      const plan = planContextBudget({
        contextWindow,
        fixed: { system: 60, toolDefinitions: 300 },
        requested: { summary: 5000, memories: 5000, documents: 50_000, toolResponses: 4000, latestMessage: 200 },
      });
      expect(sum(plan)).toBeLessThanOrEqual(plan.inputBudget);
      expect(plan.inputBudget + plan.reservedOutput).toBeLessThanOrEqual(contextWindow);
      expect(plan.history).toBeGreaterThan(0);
    }
  });

  it('accounts for every source: system, tools, summary, memories, documents, tool responses, history, output', () => {
    const plan = planContextBudget({
      contextWindow: 8192,
      fixed: { system: 100, toolDefinitions: 200 },
      requested: { summary: 300, memories: 200, documents: 400, toolResponses: 150, latestMessage: 50 },
    });
    expect(plan).toMatchObject({ system: 100, toolDefinitions: 200, summary: 300, memories: 200, documents: 400, toolResponses: 150 });
    expect(plan.reservedOutput).toBe(2000);
    expect(plan.history).toBe(plan.inputBudget - 100 - 200 - 300 - 200 - 400 - 150);
  });

  it('scales the reply reserve down for small windows instead of starving the prompt', () => {
    const plan = planContextBudget({ contextWindow: 4096, fixed: { system: 50 }, requested: { latestMessage: 100 } });
    expect(plan.reservedOutput).toBe(1024);
  });

  it('gives nothing to sources that are not requested', () => {
    const plan = planContextBudget({ contextWindow: 8192, fixed: { system: 50 }, requested: { latestMessage: 100 } });
    expect(plan.summary + plan.memories + plan.documents + plan.toolResponses).toBe(0);
    expect(plan.history).toBe(plan.inputBudget - 50);
  });

  it('takes from documents, then memories, before letting the latest message be cut', () => {
    const plan = planContextBudget({
      contextWindow: 8192,
      fixed: { system: 50 },
      requested: { summary: 1000, memories: 1000, documents: 3000, latestMessage: 4500 },
    });
    expect(plan.history).toBeGreaterThanOrEqual(4500);
    expect(plan.latestMessageMustBeCondensed).toBe(false);
    expect(plan.documents).toBeLessThan(1000);
  });

  it('flags when even the latest message alone cannot fit', () => {
    const plan = planContextBudget({ contextWindow: 4096, fixed: { system: 50 }, requested: { latestMessage: 20_000 } });
    expect(plan.latestMessageMustBeCondensed).toBe(true);
    expect(sum(plan)).toBeLessThanOrEqual(plan.inputBudget);
  });

  it('honours a hard input cap on very large windows', () => {
    const plan = planContextBudget({ contextWindow: 128_000, maxInputTokens: 32_000, fixed: { system: 50 }, requested: { latestMessage: 100 } });
    expect(plan.inputBudget).toBe(32_000);
  });
});
