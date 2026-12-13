import { describe, expect, it } from 'vitest';
import { DEFAULT_IMAGE_WEIGHTS_MB, estimateImageFootprint, planImageCall } from '../imageFit.js';

const MB = 1024 * 1024;
const budget = (ramBudgetMb: number, vramBudgetMb: number) => ({ ramBudgetMb, vramBudgetMb, pressure: 'ok' as const });

describe('estimateImageFootprint', () => {
  it('uses the file size when it is known and grows with the picture size', () => {
    const small = estimateImageFootprint({ weightsBytes: 2000 * MB, width: 512, height: 512 });
    const large = estimateImageFootprint({ weightsBytes: 2000 * MB, width: 1024, height: 1024 });
    expect(small.weightsMb).toBe(2000);
    expect(small.basis).toBe('estimated');
    expect(large.computeMb).toBeGreaterThan(small.computeMb);
    expect(small.totalMb).toBe(small.weightsMb + small.computeMb);
  });

  it('assumes a conservative weight size when the model file is unknown, and says so', () => {
    const footprint = estimateImageFootprint({ width: 512, height: 512 });
    expect(footprint.weightsMb).toBe(DEFAULT_IMAGE_WEIGHTS_MB);
    expect(footprint.basis).toBe('assumed');
  });
});

describe('planImageCall', () => {
  // About an SD 1.5 Q8 model with its text encoder and VAE.
  const footprint = estimateImageFootprint({ weightsBytes: 1400 * MB, width: 512, height: 512 });

  it('runs on the GPU as things are when it fits next to the loaded chat model', () => {
    const plan = planImageCall({ footprint, asIs: budget(20000, 8000), ifChatModelsUnloaded: budget(24000, 10000), loadedChatModels: 1 });
    expect(plan).toMatchObject({ action: 'run', unloadChatModels: false, expectedPlacement: 'gpu' });
  });

  // The owner's case: a 4 GB card already holding the chat model.
  it('unloads the chat model when only then the picture model fits in video memory', () => {
    const plan = planImageCall({ footprint, asIs: budget(20000, 300), ifChatModelsUnloaded: budget(24000, 3300), loadedChatModels: 1 });
    expect(plan).toMatchObject({ action: 'run', unloadChatModels: true, expectedPlacement: 'gpu' });
    expect(plan.notes.join(' ')).toMatch(/unload/i);
  });

  it('runs partly in RAM, without unloading anything, when the GPU is too small even when empty', () => {
    const plan = planImageCall({ footprint, asIs: budget(20000, 1200), ifChatModelsUnloaded: budget(24000, 1500), loadedChatModels: 1 });
    expect(plan).toMatchObject({ action: 'run', unloadChatModels: false, expectedPlacement: 'gpu+cpu' });
    expect(plan.notes.join(' ')).toMatch(/slow/i);
  });

  it('runs on the CPU on a machine without a GPU', () => {
    const plan = planImageCall({ footprint, asIs: budget(12000, 0), ifChatModelsUnloaded: budget(12000, 0), loadedChatModels: 0 });
    expect(plan).toMatchObject({ action: 'run', unloadChatModels: false, expectedPlacement: 'cpu' });
  });

  it('unloads the chat model when only then there is enough RAM at all', () => {
    const plan = planImageCall({ footprint, asIs: budget(1000, 0), ifChatModelsUnloaded: budget(6000, 0), loadedChatModels: 1 });
    expect(plan).toMatchObject({ action: 'run', unloadChatModels: true, expectedPlacement: 'cpu' });
  });

  it('refuses, with the sizes, when it does not fit even after unloading', () => {
    const plan = planImageCall({ footprint, asIs: budget(500, 0), ifChatModelsUnloaded: budget(900, 0), loadedChatModels: 1 });
    expect(plan.action).toBe('refuse');
    expect(plan.unloadChatModels).toBe(false);
    expect(plan.notes.join(' ')).toMatch(/GB/);
  });
});
