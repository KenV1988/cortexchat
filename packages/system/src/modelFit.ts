/**
 * Will a model fit, and with how much context? These are ESTIMATES made
 * before loading. The measured footprint (what the runtime reports after a
 * load) replaces them when it is known.
 */
import type { ResourceBudget } from './resources.js';

const MB = 1024 * 1024;

/** Transformer dimensions as reported by the runtime (`/api/show` model_info). */
export interface ModelArchitecture {
  blockCount: number;
  embeddingLength: number;
  headCount: number;
  headCountKv?: number;
}

export interface ModelFootprintInput {
  /** Size of the weights on disk. */
  sizeBytes?: number;
  /** Parameter count in billions; used when the file size is unknown. */
  parametersB?: number;
  contextTokens: number;
  architecture?: ModelArchitecture;
  /** Footprint the runtime reported for a previous load, with the context it was loaded at. */
  measured?: { totalMb: number; contextTokens: number };
}

/**
 * Bytes of key/value cache per context token.
 * With the architecture known: layers × (embedding/heads × kv-heads) × 2 (K and V) × 2 bytes (f16).
 * Otherwise ~16 KB per billion parameters, which matches common 4-bit models
 * within about a factor of two (8B Llama: 128 KB/token).
 */
export function kvBytesPerToken(input: Pick<ModelFootprintInput, 'architecture' | 'parametersB' | 'sizeBytes'>): number {
  const a = input.architecture;
  if (a && a.blockCount > 0 && a.embeddingLength > 0 && a.headCount > 0) {
    const perHead = a.embeddingLength / a.headCount;
    return a.blockCount * perHead * (a.headCountKv ?? a.headCount) * 2 * 2;
  }
  const billions = input.parametersB ?? (input.sizeBytes ? input.sizeBytes / 0.62e9 : 4);
  return Math.max(billions, 0.75) * 16 * 1024;
}

export interface ModelFootprint {
  weightsMb: number;
  contextMb: number;
  overheadMb: number;
  totalMb: number;
  /** `measured`: scaled from a real load. `estimated`: computed from size and architecture. */
  basis: 'measured' | 'estimated';
}

export function estimateModelFootprint(input: ModelFootprintInput): ModelFootprint {
  const perTokenMb = kvBytesPerToken(input) / MB;
  const contextMb = perTokenMb * input.contextTokens;
  if (input.measured && input.measured.totalMb > 0) {
    // Only the context part changes with the window; the rest was observed.
    const delta = perTokenMb * (input.contextTokens - input.measured.contextTokens);
    const totalMb = Math.max(input.measured.totalMb + delta, 1);
    return { weightsMb: Math.round(totalMb - contextMb), contextMb: Math.round(contextMb), overheadMb: 0, totalMb: Math.round(totalMb), basis: 'measured' };
  }
  // ~0.62 GB per billion parameters approximates 4-bit (Q4_K_M) weights.
  const weightsMb = input.sizeBytes ? input.sizeBytes / MB : ((input.parametersB ?? 4) * 0.62e9) / MB;
  // Compute buffers and runtime overhead.
  const overheadMb = 350 + weightsMb * 0.05;
  return {
    weightsMb: Math.round(weightsMb),
    contextMb: Math.round(contextMb),
    overheadMb: Math.round(overheadMb),
    totalMb: Math.round(weightsMb + contextMb + overheadMb),
    basis: 'estimated',
  };
}

export type Placement = 'gpu' | 'gpu+cpu' | 'cpu' | 'none';

export interface FitVerdict {
  fit: 'ok' | 'tight' | 'no';
  placement: Placement;
  requiredMb: number;
  /** Budget left after loading (negative when it does not fit). */
  headroomMb: number;
}

/** Share of the budget above which a fit is called tight. */
const TIGHT_SHARE = 0.85;

export function assessFit(requiredMb: number, budget: Pick<ResourceBudget, 'ramBudgetMb' | 'vramBudgetMb'>): FitVerdict {
  const { ramBudgetMb, vramBudgetMb } = budget;
  if (vramBudgetMb > 0 && requiredMb <= vramBudgetMb) {
    return {
      fit: requiredMb <= vramBudgetMb * TIGHT_SHARE || ramBudgetMb > 0 ? 'ok' : 'tight',
      placement: 'gpu',
      requiredMb,
      headroomMb: vramBudgetMb - requiredMb,
    };
  }
  const combined = ramBudgetMb + vramBudgetMb;
  const placement: Placement = vramBudgetMb >= 1024 ? 'gpu+cpu' : 'cpu';
  const available = placement === 'cpu' ? ramBudgetMb : combined;
  if (requiredMb <= available * TIGHT_SHARE) return { fit: 'ok', placement, requiredMb, headroomMb: available - requiredMb };
  if (requiredMb <= available) return { fit: 'tight', placement, requiredMb, headroomMb: available - requiredMb };
  return { fit: 'no', placement: 'none', requiredMb, headroomMb: available - requiredMb };
}

/** Context sizes offered. Fixed steps keep the value stable, so the runtime does not reload the model on every turn. */
export const CONTEXT_LADDER = [2048, 4096, 8192, 16384, 32768, 65536, 131072] as const;

/** A window worth having on ordinary hardware; larger ones cost memory and speed for little gain in chat. */
export const DEFAULT_CONTEXT_TARGET = 8192;

export interface ContextChoiceInput extends Omit<ModelFootprintInput, 'contextTokens'> {
  /** Largest window the model supports. */
  maxContextTokens: number;
  /** Window to aim for (the user's target, or the default). */
  targetTokens?: number;
  /** Hard upper limit set by the user. */
  limitTokens?: number | null;
  /** Smallest window that still holds this request; the choice never goes below it if it fits. */
  neededTokens?: number;
}

export interface ContextChoice {
  contextTokens: number;
  verdict: FitVerdict;
  footprint: ModelFootprint;
  /** Why this size: `target`, `needed` (raised for a long request), `memory` (lowered to fit), `model` (model maximum), `limit` (user limit). */
  reason: 'target' | 'needed' | 'memory' | 'model' | 'limit';
}

/**
 * The largest step that fits comfortably, between what the request needs and
 * the target. A model that cannot fit even the smallest window is reported
 * as `no` at that smallest window.
 */
export function chooseContextWindow(input: ContextChoiceInput, budget: Pick<ResourceBudget, 'ramBudgetMb' | 'vramBudgetMb'>): ContextChoice {
  const smallest = CONTEXT_LADDER[0];
  const modelMax = Math.max(input.maxContextTokens, smallest);
  const cap = Math.min(modelMax, input.limitTokens ?? Infinity);
  const target = Math.min(input.targetTokens ?? DEFAULT_CONTEXT_TARGET, cap);
  const wanted = Math.min(Math.max(target, input.neededTokens ?? 0), cap);

  // Steps not above the cap; the cap itself is offered when it is below the first step above it.
  const steps = CONTEXT_LADDER.filter((s) => s <= cap).map(Number);
  if (steps.length === 0) steps.push(Math.max(Math.floor(cap), 512));
  const ceiling = steps.find((s) => s >= wanted) ?? steps[steps.length - 1] ?? smallest;
  const descending = steps.filter((s) => s <= ceiling).sort((a, b) => b - a);

  const evaluate = (contextTokens: number) => {
    const footprint = estimateModelFootprint({ ...input, contextTokens });
    return { contextTokens, footprint, verdict: assessFit(footprint.totalMb, budget) };
  };

  let tight: ReturnType<typeof evaluate> | undefined;
  let lowered = false;
  for (const step of descending) {
    const result = evaluate(step);
    if (result.verdict.fit === 'ok') {
      const reason: ContextChoice['reason'] = lowered
        ? 'memory'
        : step > target
          ? 'needed'
          : step >= modelMax
            ? 'model'
            : input.limitTokens && step >= input.limitTokens
              ? 'limit'
              : 'target';
      return { ...result, reason };
    }
    if (result.verdict.fit === 'tight' && !tight) tight = result;
    lowered = true;
  }
  if (tight) return { ...tight, reason: 'memory' };
  return { ...evaluate(descending[descending.length - 1] ?? smallest), reason: 'memory' };
}
