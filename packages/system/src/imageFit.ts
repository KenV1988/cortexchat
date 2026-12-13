/**
 * Will a picture model fit, and does the chat model have to make room?
 *
 * ESTIMATES made before a generation (docs/adr/0004-image-generation.md).
 * The picture runtime (stable-diffusion.cpp sd-server) is a separate program
 * that decides itself where its weights go; the app cannot place them. What
 * the app decides, and enforces, is whether to start a generation at all and
 * whether to unload its own chat models from Ollama first. The placement
 * returned here is what to expect, not something the app controls.
 *
 * The numbers are not measured: weights are the file size (or an assumed
 * size when unknown), the working memory is a rough allowance that grows
 * with the pixel count. They are to be replaced by measurements from a real
 * run (roadmap, Phase 7 backlog, step 6).
 */
import { assessFit, type Placement } from './modelFit.js';
import type { ResourceBudget } from './resources.js';

const MB = 1024 * 1024;

/** Assumed weights when the model file size is unknown: a quantised SD 1.5-class model with its text encoder and VAE, rounded up. */
export const DEFAULT_IMAGE_WEIGHTS_MB = 2560;
/** Working memory at 512×512 (denoising buffers and the VAE decode), and how it grows with the pixel count. Rough allowance, not measured. */
const BASE_COMPUTE_MB = 300;
const COMPUTE_MB_PER_512_SQUARE = 1200;

export interface ImageFootprintInput {
  /** Size of the model files on disk, when known. */
  weightsBytes?: number;
  width: number;
  height: number;
}

export interface ImageFootprint {
  weightsMb: number;
  computeMb: number;
  totalMb: number;
  /** `estimated`: from the real file size. `assumed`: the file size was unknown. */
  basis: 'estimated' | 'assumed';
}

export function estimateImageFootprint(input: ImageFootprintInput): ImageFootprint {
  const known = input.weightsBytes !== undefined && input.weightsBytes > 0;
  const weightsMb = Math.round(known ? input.weightsBytes! / MB : DEFAULT_IMAGE_WEIGHTS_MB);
  const pixels = Math.max(input.width, 1) * Math.max(input.height, 1);
  const computeMb = Math.round(BASE_COMPUTE_MB + COMPUTE_MB_PER_512_SQUARE * (pixels / (512 * 512)));
  return { weightsMb, computeMb, totalMb: weightsMb + computeMb, basis: known ? 'estimated' : 'assumed' };
}

export interface ImageCallInput {
  footprint: ImageFootprint;
  /** Budget with the chat models left loaded. */
  asIs: Pick<ResourceBudget, 'ramBudgetMb' | 'vramBudgetMb'>;
  /** Budget if the app unloads its chat models first. */
  ifChatModelsUnloaded: Pick<ResourceBudget, 'ramBudgetMb' | 'vramBudgetMb'>;
  /** How many chat models the app has loaded now. */
  loadedChatModels: number;
}

export interface ImageCallPlan {
  action: 'run' | 'refuse';
  /** Unload the app's chat models before the generation. */
  unloadChatModels: boolean;
  /** Where the generation is expected to run (not controlled by the app). */
  expectedPlacement: Placement;
  requiredMb: number;
  /** Short sentences for the details shown to the user. */
  notes: string[];
}

const gb = (mb: number) => (mb / 1024).toFixed(1);

export function planImageCall(input: ImageCallInput): ImageCallPlan {
  const { footprint, asIs, ifChatModelsUnloaded, loadedChatModels } = input;
  const required = footprint.totalMb;
  const notes: string[] = [];
  if (footprint.basis === 'assumed') notes.push(`model size unknown; assumed about ${gb(footprint.weightsMb)} GB`);

  const now = assessFit(required, asIs);
  if (now.placement === 'gpu' && now.fit !== 'no') {
    return { action: 'run', unloadChatModels: false, expectedPlacement: 'gpu', requiredMb: required, notes };
  }

  const freed = loadedChatModels > 0 ? assessFit(required, ifChatModelsUnloaded) : now;
  if (loadedChatModels > 0 && freed.placement === 'gpu' && freed.fit !== 'no') {
    notes.push('the chat model is unloaded from video memory to make room; the next reply loads it again');
    return { action: 'run', unloadChatModels: true, expectedPlacement: 'gpu', requiredMb: required, notes };
  }

  if (now.fit !== 'no') {
    if (now.placement !== 'gpu') notes.push(now.placement === 'cpu' ? 'runs on the processor: slow' : 'does not fit in video memory; runs partly in RAM: slow');
    return { action: 'run', unloadChatModels: false, expectedPlacement: now.placement, requiredMb: required, notes };
  }

  if (loadedChatModels > 0 && freed.fit !== 'no') {
    notes.push('the chat model is unloaded to make room; the next reply loads it again');
    if (freed.placement !== 'gpu') notes.push(freed.placement === 'cpu' ? 'runs on the processor: slow' : 'does not fit in video memory; runs partly in RAM: slow');
    return { action: 'run', unloadChatModels: true, expectedPlacement: freed.placement, requiredMb: required, notes };
  }

  const best = loadedChatModels > 0 ? freed : now;
  notes.push(`needs about ${gb(required)} GB; about ${gb(Math.max(best.requiredMb + best.headroomMb, 0))} GB is available within the limits`);
  return { action: 'refuse', unloadChatModels: false, expectedPlacement: 'none', requiredMb: required, notes };
}
