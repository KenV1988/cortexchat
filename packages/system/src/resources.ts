/**
 * Resource budget: how much memory a model may use so that Windows and the
 * user's other programs stay responsive.
 *
 * What is ENFORCED by the app (see apps/web/lib/server/resourceGuard.ts):
 *  - a model that does not fit the budget is not loaded;
 *  - the context window is sized to the budget;
 *  - the CPU thread count is passed to the runtime (`num_thread`);
 *  - one inference at a time by default; idle models are unloaded.
 * What is NOT enforced: the operating system does not cap the runtime's
 * memory or CPU. The budget is a pre-flight check, not a hard limit.
 */
import type { HardwareInfo } from './hardware.js';

export interface ResourceLimits {
  /** RAM kept free for the operating system and other programs. */
  reserveRamMb: number;
  /** Video memory kept free for the desktop and other programs. */
  gpuReserveMb: number;
  /** CPU threads inference may use. `null`: let the runtime decide. */
  maxThreads: number | null;
  /** Model calls allowed to run at the same time. */
  maxConcurrentInference: number;
  /** Minutes an unused model stays in memory. */
  idleUnloadMinutes: number;
  /** Upper bound for the context window of local models. `null`: decided from memory. */
  maxContextTokens: number | null;
}

export type MemoryPressure = 'ok' | 'elevated' | 'critical';

export interface ResourceBudget {
  /** RAM a model may occupy right now. */
  ramBudgetMb: number;
  /** Video memory a model may occupy right now. 0 on CPU-only machines. */
  vramBudgetMb: number;
  pressure: MemoryPressure;
  /** Threads to hand to the runtime, when a limit applies. */
  threads?: number;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}

/**
 * Conservative defaults derived from the machine. A fifth of RAM (at least
 * 1.5 GB, at most 8 GB) stays free on top of what other programs already
 * use; one or two physical cores are left for the desktop.
 */
export function defaultResourceLimits(hw: Pick<HardwareInfo, 'memory' | 'cpu'>): ResourceLimits {
  const cores = hw.cpu.physicalCores ?? Math.max(1, Math.floor(hw.cpu.logicalCores / 2));
  return {
    reserveRamMb: Math.round(clamp(hw.memory.totalMb * 0.2, 1536, 8192)),
    gpuReserveMb: 768,
    maxThreads: Math.max(1, cores - (cores > 4 ? 2 : 1)),
    maxConcurrentInference: 1,
    idleUnloadMinutes: 5,
    maxContextTokens: null,
  };
}

export function memoryPressure(availableMb: number, totalMb: number, reserveRamMb: number): MemoryPressure {
  if (availableMb < Math.max(reserveRamMb / 2, totalMb * 0.05)) return 'critical';
  if (availableMb < reserveRamMb) return 'elevated';
  return 'ok';
}

export interface BudgetInput {
  totalMb: number;
  availableMb: number;
  /** Video memory a runtime can use (0 for CPU-only) and, when known, how much of it is free now. */
  usableVramMb: number;
  freeVramMb?: number;
  /** Memory held by models this app already has loaded and would unload to make room. */
  reclaimableRamMb?: number;
  reclaimableVramMb?: number;
}

export function computeResourceBudget(input: BudgetInput, limits: ResourceLimits): ResourceBudget {
  const reclaimRam = Math.max(input.reclaimableRamMb ?? 0, 0);
  const reclaimVram = Math.max(input.reclaimableVramMb ?? 0, 0);
  // Never more than what would remain of total RAM after the reserve, whatever "available" says.
  const ramBudgetMb = Math.max(
    0,
    Math.min(input.availableMb + reclaimRam - limits.reserveRamMb, input.totalMb - limits.reserveRamMb),
  );
  const freeVram = input.usableVramMb > 0 ? Math.min((input.freeVramMb ?? input.usableVramMb) + reclaimVram, input.usableVramMb) : 0;
  const vramBudgetMb = Math.max(0, freeVram - (input.usableVramMb > 0 ? limits.gpuReserveMb : 0));
  return {
    ramBudgetMb: Math.round(ramBudgetMb),
    vramBudgetMb: Math.round(vramBudgetMb),
    pressure: memoryPressure(input.availableMb + reclaimRam, input.totalMb, limits.reserveRamMb),
    ...(limits.maxThreads ? { threads: limits.maxThreads } : {}),
  };
}
