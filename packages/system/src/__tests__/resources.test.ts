import { describe, expect, it } from 'vitest';
import { assessFit, chooseContextWindow, estimateModelFootprint, kvBytesPerToken } from '../modelFit.js';
import { computeResourceBudget, defaultResourceLimits, memoryPressure } from '../resources.js';

const hw = (totalMb: number, physicalCores?: number, logicalCores = 8) => ({
  memory: { totalMb, availableMb: totalMb },
  cpu: { vendor: 'x', model: 'x', logicalCores, ...(physicalCores ? { physicalCores } : {}) },
});

describe('default limits', () => {
  it('reserves a fifth of RAM, never less than 1.5 GB or more than 8 GB', () => {
    expect(defaultResourceLimits(hw(4096, 2)).reserveRamMb).toBe(1536);
    expect(defaultResourceLimits(hw(16384, 6)).reserveRamMb).toBe(3277);
    expect(defaultResourceLimits(hw(65536, 16)).reserveRamMb).toBe(8192);
  });

  it('leaves cores for the desktop and never plans more than one inference at a time', () => {
    expect(defaultResourceLimits(hw(16384, 6)).maxThreads).toBe(4);
    expect(defaultResourceLimits(hw(8192, 4)).maxThreads).toBe(3);
    expect(defaultResourceLimits(hw(8192, 1, 1)).maxThreads).toBe(1);
    // Physical count unknown: half of the logical count is assumed.
    expect(defaultResourceLimits(hw(8192, undefined, 8)).maxThreads).toBe(3);
    expect(defaultResourceLimits(hw(8192, 4)).maxConcurrentInference).toBe(1);
  });
});

describe('resource budget', () => {
  const limits = { ...defaultResourceLimits(hw(16384, 6)), reserveRamMb: 4096 };

  it('is what is available minus the reserve', () => {
    const b = computeResourceBudget({ totalMb: 16384, availableMb: 10000, usableVramMb: 0 }, limits);
    expect(b).toMatchObject({ ramBudgetMb: 5904, vramBudgetMb: 0, pressure: 'ok', threads: 4 });
  });

  it('is zero, not negative, on a machine that is already full', () => {
    const b = computeResourceBudget({ totalMb: 8192, availableMb: 900, usableVramMb: 0 }, { ...limits, reserveRamMb: 2048 });
    expect(b.ramBudgetMb).toBe(0);
    expect(b.pressure).toBe('critical');
  });

  it('counts memory our own loaded models would give back', () => {
    const b = computeResourceBudget({ totalMb: 16384, availableMb: 3000, usableVramMb: 0, reclaimableRamMb: 5000 }, limits);
    expect(b.ramBudgetMb).toBe(3904);
    expect(b.pressure).toBe('ok');
  });

  it('budgets video memory separately with its own reserve, and uses the live free figure when known', () => {
    expect(computeResourceBudget({ totalMb: 16384, availableMb: 10000, usableVramMb: 12288 }, limits).vramBudgetMb).toBe(11520);
    expect(computeResourceBudget({ totalMb: 16384, availableMb: 10000, usableVramMb: 12288, freeVramMb: 4000 }, limits).vramBudgetMb).toBe(3232);
  });

  it('grades memory pressure', () => {
    expect(memoryPressure(6000, 16384, 4096)).toBe('ok');
    expect(memoryPressure(3000, 16384, 4096)).toBe('elevated');
    expect(memoryPressure(1500, 16384, 4096)).toBe('critical');
  });

  it('omits the thread limit when the user removed it', () => {
    expect(computeResourceBudget({ totalMb: 16384, availableMb: 10000, usableVramMb: 0 }, { ...limits, maxThreads: null }).threads).toBeUndefined();
  });
});

describe('model footprint (estimates)', () => {
  it('computes the KV cache from the architecture: 8B Llama is 128 KB per token', () => {
    expect(kvBytesPerToken({ architecture: { blockCount: 32, embeddingLength: 4096, headCount: 32, headCountKv: 8 } })).toBe(131072);
  });

  it('context costs memory: doubling the window adds the KV cache again', () => {
    const arch = { blockCount: 32, embeddingLength: 4096, headCount: 32, headCountKv: 8 };
    const small = estimateModelFootprint({ sizeBytes: 4.9e9, contextTokens: 4096, architecture: arch });
    const large = estimateModelFootprint({ sizeBytes: 4.9e9, contextTokens: 32768, architecture: arch });
    expect(small.contextMb).toBe(512);
    expect(large.contextMb).toBe(4096);
    expect(large.totalMb - small.totalMb).toBe(3584);
    expect(small.basis).toBe('estimated');
  });

  it('falls back to the parameter count and labels a real measurement as measured', () => {
    expect(estimateModelFootprint({ parametersB: 8, contextTokens: 8192 }).totalMb).toBeGreaterThan(5000);
    const measured = estimateModelFootprint({ parametersB: 8, contextTokens: 8192, measured: { totalMb: 6200, contextTokens: 8192 } });
    expect(measured).toMatchObject({ totalMb: 6200, basis: 'measured' });
  });
});

describe('compatibility', () => {
  it('fits on the GPU, splits, runs on CPU, is tight, or does not fit', () => {
    expect(assessFit(6000, { ramBudgetMb: 8000, vramBudgetMb: 11000 })).toMatchObject({ fit: 'ok', placement: 'gpu' });
    expect(assessFit(14000, { ramBudgetMb: 8000, vramBudgetMb: 11000 })).toMatchObject({ fit: 'ok', placement: 'gpu+cpu' });
    expect(assessFit(5000, { ramBudgetMb: 8000, vramBudgetMb: 0 })).toMatchObject({ fit: 'ok', placement: 'cpu' });
    expect(assessFit(7500, { ramBudgetMb: 8000, vramBudgetMb: 0 })).toMatchObject({ fit: 'tight', placement: 'cpu' });
    expect(assessFit(9000, { ramBudgetMb: 8000, vramBudgetMb: 0 })).toMatchObject({ fit: 'no', placement: 'none' });
    expect(assessFit(9000, { ramBudgetMb: 8000, vramBudgetMb: 0 }).headroomMb).toBe(-1000);
  });

  it('nothing fits a zero budget (low RAM)', () => {
    expect(assessFit(700, { ramBudgetMb: 0, vramBudgetMb: 0 }).fit).toBe('no');
  });
});

describe('context window choice', () => {
  const eightB = { sizeBytes: 4.9e9, parametersB: 8, maxContextTokens: 131072 };

  it('aims for the target, not the advertised maximum', () => {
    const c = chooseContextWindow(eightB, { ramBudgetMb: 32000, vramBudgetMb: 0 });
    expect(c).toMatchObject({ contextTokens: 8192, reason: 'target' });
  });

  it('shrinks the window to fit the memory budget', () => {
    const c = chooseContextWindow({ ...eightB, targetTokens: 32768 }, { ramBudgetMb: 8000, vramBudgetMb: 0 });
    expect(c.contextTokens).toBeLessThan(32768);
    expect(c.reason).toBe('memory');
    expect(c.verdict.fit).toBe('ok');
  });

  it('grows past the target for a long request when memory allows, and respects a user limit', () => {
    expect(chooseContextWindow({ ...eightB, neededTokens: 20000 }, { ramBudgetMb: 32000, vramBudgetMb: 0 })).toMatchObject({ contextTokens: 32768, reason: 'needed' });
    expect(chooseContextWindow({ ...eightB, neededTokens: 20000, limitTokens: 4096 }, { ramBudgetMb: 32000, vramBudgetMb: 0 }).contextTokens).toBe(4096);
  });

  it('never exceeds what the model supports', () => {
    const c = chooseContextWindow({ parametersB: 1, maxContextTokens: 2048, targetTokens: 8192 }, { ramBudgetMb: 16000, vramBudgetMb: 0 });
    expect(c.contextTokens).toBe(2048);
  });

  it('says "no" at the smallest window when the weights alone do not fit', () => {
    const c = chooseContextWindow({ sizeBytes: 18e9, maxContextTokens: 32768 }, { ramBudgetMb: 6000, vramBudgetMb: 0 });
    expect(c.contextTokens).toBe(2048);
    expect(c.verdict.fit).toBe('no');
  });

  it('is stable: the same inputs give the same window, so the runtime does not reload', () => {
    const budget = { ramBudgetMb: 9000, vramBudgetMb: 0 };
    expect(chooseContextWindow(eightB, budget).contextTokens).toBe(chooseContextWindow(eightB, { ramBudgetMb: 9300, vramBudgetMb: 0 }).contextTokens);
  });
});
