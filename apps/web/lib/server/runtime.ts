import 'server-only';
import os from 'node:os';
import path from 'node:path';
import {
  ProviderError,
  Router,
  loadModelRegistry,
  providerErrorKind,
  type ModelInfo,
  type ProviderErrorKind,
} from '@cortexchat/core';
import { ModelStatsStore, SettingsStore, type CallMeasurement } from '@cortexchat/db';
import {
  buildIsAvailable,
  createOllamaRuntime,
  trustedRuntimeHosts,
  validateRuntimeUrl,
  type OllamaModelDetails,
  type OllamaRuntime,
} from '@cortexchat/providers';
import {
  InferenceScheduler,
  chooseContextWindow,
  computeResourceBudget,
  defaultHardwareDeps,
  detectHardware,
  estimateImageFootprint,
  planImageCall,
  memoryPressure,
  readAvailableMemoryMb,
  readNvidiaMemory,
  type HardwareInfo,
  type ImageCallPlan,
  type Priority,
  type ResourceBudget,
  type ResourceLimits,
} from '@cortexchat/system';
import { getDb } from './db';
import {
  MAX_LOCAL_CONTEXT,
  buildDynamicRegistry,
  routerViews,
  type DynamicRegistry,
  type RegistryEntry,
  type RuntimeSnapshot,
} from './modelRegistry';
import { processState } from './processState';
import { isLocalOnly, registerPrivateModeSource } from './privacy';
import { getProviders } from './providers';
import { applySettingsPatch, effectiveLimits, parseSettings, type AppSettings, type SettingsPatch } from './settingsSchema';

/**
 * Process-wide wiring for Phase 2: hardware, settings, the dynamic model
 * registry, the inference scheduler and the resource guard. The decisions
 * themselves live in pure modules (`@cortexchat/system`, modelRegistry.ts);
 * this file only gathers their inputs and caches them briefly.
 */

const MB = 1024 * 1024;

interface RuntimeState {
  settingsCache: AppSettings | undefined;
  privacyListeners: Array<() => void>;
  hardwareCache: { value: HardwareInfo; at: number } | undefined;
  hardwarePending: Promise<HardwareInfo> | undefined;
  ollamaRuntime: OllamaRuntime | undefined;
  snapshotCache: { value: RuntimeSnapshot; at: number } | undefined;
  snapshotPending: Promise<RuntimeSnapshot> | undefined;
    detailsByDigest: Map<string, OllamaModelDetails>;
  nvidiaCache: { freeMb: number | undefined; at: number } | undefined;
  catalogCache: ModelInfo[] | undefined;
  registryCache: { value: DynamicRegistry; at: number; localOnly: boolean } | undefined;
  scheduler: InferenceScheduler | undefined;
}

// One copy per process, however many times this module is evaluated: the
// inference queue and the privacy state must not exist twice.
const state = processState<RuntimeState>('runtime', () => ({
  settingsCache: undefined,
  privacyListeners: [],
  hardwareCache: undefined,
  hardwarePending: undefined,
  ollamaRuntime: undefined,
  snapshotCache: undefined,
  snapshotPending: undefined,
  detailsByDigest: new Map(),
  nvidiaCache: undefined,
  catalogCache: undefined,
  registryCache: undefined,
  scheduler: undefined,
}));

const SETTINGS_KEY = 'app';

// ---------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------


export function getSettings(): AppSettings {
  if (!state.settingsCache) {
    let raw: unknown;
    try {
      raw = new SettingsStore(getDb()).get(SETTINGS_KEY);
    } catch (error) {
      console.warn('[settings] could not read stored settings, using defaults:', error instanceof Error ? error.message : error);
    }
    state.settingsCache = parseSettings(raw);
  }
  return state.settingsCache;
}

// Registered when this module loads; providers.ts re-exports from here, so
// any code that can ask "is local-only on?" has this in place.
registerPrivateModeSource(() => getSettings().mode === 'private');

export function updateSettings(patch: SettingsPatch): AppSettings {
  const next = applySettingsPatch(getSettings(), patch);
  new SettingsStore(getDb()).set(SETTINGS_KEY, next);
  const privacyChanged = (state.settingsCache?.mode === 'private') !== (next.mode === 'private');
  state.settingsCache = next;
  state.registryCache = undefined;
  if (privacyChanged) for (const listener of state.privacyListeners) listener();
  applySchedulerSettings();
  return next;
}


/** Called when Private Offline mode is switched on or off (the embedding backend must be chosen again). */
export function onPrivacyChange(listener: () => void): void {
  state.privacyListeners.push(listener);
}

export function getModelStats(): ModelStatsStore {
  return new ModelStatsStore(getDb());
}

// ---------------------------------------------------------------------------
// Hardware
// ---------------------------------------------------------------------------

const HARDWARE_TTL_MS = 10 * 60_000;

function dataDirectory(): string {
  return path.dirname(path.resolve(process.env.DATABASE_PATH ?? './data/cortexchat.sqlite'));
}

export function getHardware(force = false): Promise<HardwareInfo> {
  if (!force && state.hardwareCache && Date.now() - state.hardwareCache.at < HARDWARE_TTL_MS) return Promise.resolve(state.hardwareCache.value);
  if (!state.hardwarePending) {
    state.hardwarePending = detectHardware(defaultHardwareDeps(dataDirectory()))
      .then((value) => {
        state.hardwareCache = { value, at: Date.now() };
        return value;
      })
      .finally(() => {
        state.hardwarePending = undefined;
      });
  }
  return state.hardwarePending;
}

export function getLimits(hardware: HardwareInfo): ResourceLimits {
  return effectiveLimits(getSettings(), hardware);
}

// ---------------------------------------------------------------------------
// Local runtimes
// ---------------------------------------------------------------------------


export function getOllamaRuntime(): OllamaRuntime {
  if (!state.ollamaRuntime) state.ollamaRuntime = createOllamaRuntime(process.env);
  return state.ollamaRuntime;
}

const SNAPSHOT_TTL_MS = 15_000;
/**
 * An unanswered probe is remembered only briefly: right after start-up the
 * computer can be busy enough for one request to Ollama to time out, and a
 * cached "unreachable" would otherwise tell the user to install Ollama for
 * the next 15 seconds while it is in fact running.
 */
const UNREACHABLE_TTL_MS = 2_000;
/** `/api/show` results by model digest: a model's facts do not change while its digest stays the same. */

async function llamaCppSnapshot(): Promise<RuntimeSnapshot['llamacpp']> {
  const adapter = getProviders().get('llamacpp');
  if (!adapter) return undefined;
  const health = await adapter.health?.();
  if (!health?.ok) return { reachable: false, models: [] };
  const models = await adapter.discoverModels();
  let contextWindow: number | undefined;
  const verdict = validateRuntimeUrl(process.env.LLAMACPP_BASE_URL ?? '', trustedRuntimeHosts(process.env));
  if (verdict.ok && verdict.url) {
    try {
      const res = await fetch(`${verdict.url.replace(/\/v1$/, '')}/props`, { signal: AbortSignal.timeout(3000) });
      if (res.ok) {
        const body = (await res.json()) as { default_generation_settings?: { n_ctx?: number } };
        const n = body.default_generation_settings?.n_ctx;
        if (typeof n === 'number' && n > 0) contextWindow = n;
      }
    } catch {
      // Not every compatible server has /props; the default window is used.
    }
  }
  return { reachable: true, models, ...(contextWindow ? { contextWindow } : {}) };
}

async function takeSnapshot(): Promise<RuntimeSnapshot> {
  const runtime = getOllamaRuntime();
  const [installed, loaded, version, llamacpp] = await Promise.all([
    runtime.listModels(),
    runtime.loaded(),
    runtime.version(),
    llamaCppSnapshot().catch(() => undefined),
  ]);
  const details: Record<string, OllamaModelDetails> = {};
  if (installed) {
    await Promise.all(
      installed.map(async (m) => {
        const cached = m.digest ? state.detailsByDigest.get(m.digest) : undefined;
        const found = cached ?? (await runtime.show(m.name));
        if (found) {
          details[m.name] = found;
          if (m.digest) state.detailsByDigest.set(m.digest, found);
        }
      }),
    );
  }
  return {
    ollama: {
      reachable: installed !== null,
      ...(version ? { version } : {}),
      installed: installed ?? [],
      details,
      loaded,
      ...(runtime.endpoint.invalidReason ? { invalidReason: runtime.endpoint.invalidReason } : {}),
    },
    ...(llamacpp ? { llamacpp } : {}),
  };
}

export function getRuntimeSnapshot(force = false): Promise<RuntimeSnapshot> {
  const ttl = state.snapshotCache && !state.snapshotCache.value.ollama.reachable ? UNREACHABLE_TTL_MS : SNAPSHOT_TTL_MS;
  if (!force && state.snapshotCache && Date.now() - state.snapshotCache.at < ttl) return Promise.resolve(state.snapshotCache.value);
  if (!state.snapshotPending) {
    state.snapshotPending = takeSnapshot()
      .then((value) => {
        state.snapshotCache = { value, at: Date.now() };
        return value;
      })
      .finally(() => {
        state.snapshotPending = undefined;
      });
  }
  return state.snapshotPending;
}

/** Forget what was cached about the runtimes (after a pull, delete, load or unload). */
export function invalidateRuntime(): void {
  state.snapshotCache = undefined;
  state.registryCache = undefined;
}

// ---------------------------------------------------------------------------
// Resources
// ---------------------------------------------------------------------------

export interface ResourceState {
  hardware: HardwareInfo;
  limits: ResourceLimits;
  availableMb: number;
  /** Free video memory, when the GPU reports it live (NVIDIA only). */
  freeVramMb?: number;
  /** Memory held by models this app has loaded in Ollama. */
  loadedRamMb: number;
  loadedVramMb: number;
  /** What a model may use if the models already loaded are unloaded first. */
  budget: ResourceBudget;
}


async function freeVram(hardware: HardwareInfo): Promise<number | undefined> {
  if (hardware.acceleration.kind !== 'nvidia-cuda') return undefined;
  if (state.nvidiaCache && Date.now() - state.nvidiaCache.at < 10_000) return state.nvidiaCache.freeMb;
  const gpus = await readNvidiaMemory();
  const known = gpus.filter((g) => g.freeMemoryMb !== undefined);
  const freeMb = known.length > 0 ? known.reduce((sum, g) => sum + (g.freeMemoryMb ?? 0), 0) : undefined;
  state.nvidiaCache = { freeMb, at: Date.now() };
  return freeMb;
}

export async function getResourceState(snapshot?: RuntimeSnapshot): Promise<ResourceState> {
  const [hardware, runtime, availableMb] = await Promise.all([
    getHardware(),
    snapshot ? Promise.resolve(snapshot) : getRuntimeSnapshot(),
    readAvailableMemoryMb(),
  ]);
  const limits = getLimits(hardware);
  const freeVramMb = await freeVram(hardware);
  const loadedVramMb = runtime.ollama.loaded.reduce((sum, m) => sum + m.sizeVramBytes / MB, 0);
  const loadedRamMb = runtime.ollama.loaded.reduce((sum, m) => sum + Math.max(m.sizeBytes - m.sizeVramBytes, 0) / MB, 0);
  const budget = computeResourceBudget(
    {
      totalMb: hardware.memory.totalMb,
      availableMb,
      usableVramMb: hardware.acceleration.usableVramMb,
      ...(freeVramMb !== undefined ? { freeVramMb } : {}),
      reclaimableRamMb: loadedRamMb,
      reclaimableVramMb: loadedVramMb,
    },
    limits,
  );
  return {
    hardware,
    limits,
    availableMb,
    ...(freeVramMb !== undefined ? { freeVramMb } : {}),
    loadedRamMb: Math.round(loadedRamMb),
    loadedVramMb: Math.round(loadedVramMb),
    budget,
  };
}

// ---------------------------------------------------------------------------
// Dynamic registry and router
// ---------------------------------------------------------------------------


function getCatalog(): ModelInfo[] {
  if (!state.catalogCache) {
    state.catalogCache = loadModelRegistry(process.env.MODEL_REGISTRY_PATH ?? path.resolve(process.cwd(), '../../config/models.yaml'));
  }
  return state.catalogCache;
}

function envContextCap(): number | undefined {
  const configured = Number(process.env.OLLAMA_NUM_CTX);
  return Number.isFinite(configured) && configured >= 1024 ? Math.floor(configured) : undefined;
}

const REGISTRY_TTL_MS = 5_000;

export async function getRegistry(force = false): Promise<DynamicRegistry> {
  const localOnly = isLocalOnly();
  // A registry built while Ollama did not answer is rebuilt as soon as the probe may be repeated.
  const registryTtl = state.snapshotCache && !state.snapshotCache.value.ollama.reachable ? Math.min(REGISTRY_TTL_MS, UNREACHABLE_TTL_MS) : REGISTRY_TTL_MS;
  if (!force && state.registryCache && state.registryCache.localOnly === localOnly && Date.now() - state.registryCache.at < registryTtl) {
    return state.registryCache.value;
  }
  const snapshot = await getRuntimeSnapshot(force);
  const resources = await getResourceState(snapshot);
  const settings = getSettings();
  let stats = new Map<string, ReturnType<ModelStatsStore['all']>[number]>();
  try {
    stats = new Map(getModelStats().all().map((row) => [row.key, row]));
  } catch (error) {
    console.warn('[models] could not read model statistics:', error instanceof Error ? error.message : error);
  }
  const cap = envContextCap();
  const value = buildDynamicRegistry({
    catalog: getCatalog(),
    runtime: snapshot,
    hostedConfigured: buildIsAvailable(getProviders()),
    localOnly,
    budget: resources.budget,
    settings,
    ...(cap ? { envContextCap: cap } : {}),
    stats,
    now: Date.now(),
  });
  state.registryCache = { value, at: Date.now(), localOnly };
  return value;
}

/** Router built against what can actually answer right now, on this machine, within its memory budget. */
export async function getRouter(): Promise<Router> {
  const views = routerViews(await getRegistry());
  return new Router(views.models, { isAvailable: views.isAvailable, assess: views.assess });
}

export async function findEntry(key: string): Promise<RegistryEntry | undefined> {
  return (await getRegistry()).entries.find((e) => e.key === key || e.model.id === key);
}

/**
 * The model for low-stakes internal work (summaries). Local models only,
 * unless `allowCloud` — true only when the conversation being processed was
 * itself answered by a hosted model — so background work never sends a
 * locally answered conversation to the cloud. A model that is already
 * loaded is preferred, so background work does not swap models in and out.
 */
export async function cheapestAvailableModel(options: { allowCloud?: boolean } = {}): Promise<ModelInfo | undefined> {
  const registry = await getRegistry();
  const usable = registry.entries.filter((e) => e.available && e.health.healthy && e.fit?.fit !== 'no');
  const local = usable.filter((e) => !e.hosted);
  const loaded = local.filter((e) => e.loaded).sort((a, b) => (a.model.parametersB ?? 99) - (b.model.parametersB ?? 99))[0];
  if (loaded) return loaded.model;
  const smallest = [...local].sort(
    (a, b) => (a.model.parametersB ?? a.footprint?.weightsMb ?? 99) - (b.model.parametersB ?? b.footprint?.weightsMb ?? 99),
  )[0];
  if (smallest) return smallest.model;
  if (!options.allowCloud || isLocalOnly()) return undefined;
  const byCost = (a: RegistryEntry, b: RegistryEntry) =>
    a.model.costPerMTokIn + a.model.costPerMTokOut - (b.model.costPerMTokIn + b.model.costPerMTokOut);
  return usable.filter((e) => e.hosted).sort(byCost)[0]?.model;
}

// ---------------------------------------------------------------------------
// Scheduler
// ---------------------------------------------------------------------------


/** Background work is held while free memory is critically low (a synchronous, cheap check). */
function backgroundMayRun(): boolean {
  const hardware = state.hardwareCache?.value;
  if (!hardware) return true;
  const limits = getLimits(hardware);
  const availableMb = os.freemem() / MB;
  return memoryPressure(availableMb, hardware.memory.totalMb, limits.reserveRamMb) !== 'critical';
}

function applySchedulerSettings(): void {
  if (!state.scheduler) return;
  const settings = getSettings();
  state.scheduler.setConcurrency(settings.limits.maxConcurrentInference ?? 1);
  state.scheduler.setBackgroundPaused(settings.backgroundPaused);
}

export function getScheduler(): InferenceScheduler {
  if (!state.scheduler) {
    state.scheduler = new InferenceScheduler({
      concurrency: 1,
      // Give a follow-up question a moment before background work takes the model.
      backgroundDelayMs: 3000,
      canRunBackground: backgroundMayRun,
      recheckMs: 15_000,
    });
    applySchedulerSettings();
  }
  return state.scheduler;
}

/**
 * Waits for an inference slot and returns the function that gives it back.
 * Used for streamed replies, which hold their slot until the stream ends.
 */
export function acquireSlot(priority: Priority, options: { signal?: AbortSignal; modelKey?: string; label?: string } = {}): Promise<() => void> {
  return new Promise<() => void>((resolve, reject) => {
    getScheduler()
      .run(priority, () => new Promise<void>((release) => resolve(release)), options)
      .catch(reject);
  });
}

// ---------------------------------------------------------------------------
// Resource guard
// ---------------------------------------------------------------------------

export interface PreparedCall {
  /** Context window to allocate for this call. */
  contextWindow: number;
  threads?: number;
  keepAliveSeconds?: number;
  /** What the guard did, for the routing details shown to the user. */
  notes: string[];
}

/**
 * Pre-flight check before a local model is used. Enforced here:
 *  - a model that does not fit the memory budget is not loaded (an error is raised instead);
 *  - other loaded models are unloaded first when both would not fit together;
 *  - the context window is sized to the budget, and reused as loaded when it is large enough
 *    (changing it would make the runtime reload the model);
 *  - the thread limit and the idle-unload time are passed to the runtime.
 */
export async function prepareCall(model: ModelInfo, neededTokens: number, contextOverride?: number): Promise<PreparedCall> {
  if (!model.local || model.provider !== 'ollama') return { contextWindow: contextOverride ?? model.contextWindow, notes: [] };

  const runtime = getOllamaRuntime();
  const loaded = await runtime.loaded();
  const sameName = (name: string) => name === model.id || name === `${model.id}:latest`;
  const mine = loaded.find((m) => sameName(m.name));
  const others = loaded.filter((m) => !sameName(m.name));
  const hardware = await getHardware();
  const limits = getLimits(hardware);
  const settings = getSettings();
  const notes: string[] = [];
  const common = {
    ...(limits.maxThreads ? { threads: limits.maxThreads } : {}),
    keepAliveSeconds: limits.idleUnloadMinutes * 60,
  };

  // Already loaded with a window that is large enough: use it as it is.
  if (!contextOverride && mine?.contextLength && mine.contextLength >= Math.min(neededTokens, model.usableContextWindow ?? model.contextWindow)) {
    return { contextWindow: mine.contextLength, ...common, notes };
  }

  const [availableMb, freeVramMb] = await Promise.all([readAvailableMemoryMb(), freeVram(hardware)]);
  const ramOf = (list: typeof loaded) => list.reduce((sum, m) => sum + Math.max(m.sizeBytes - m.sizeVramBytes, 0) / MB, 0);
  const vramOf = (list: typeof loaded) => list.reduce((sum, m) => sum + m.sizeVramBytes / MB, 0);
  const budgetWith = (reclaim: typeof loaded) =>
    computeResourceBudget(
      {
        totalMb: hardware.memory.totalMb,
        availableMb,
        usableVramMb: hardware.acceleration.usableVramMb,
        ...(freeVramMb !== undefined ? { freeVramMb } : {}),
        reclaimableRamMb: ramOf(reclaim),
        reclaimableVramMb: vramOf(reclaim),
      },
      limits,
    );

  const key = `${model.provider}:${model.id}`;
  const stats = getModelStats().get(key);
  const details = (await getRuntimeSnapshot()).ollama.details[model.id] ?? (await getRuntimeSnapshot()).ollama.details[`${model.id}:latest`];
  const override = contextOverride ?? settings.modelOverrides[key]?.contextWindow;
  const cap = Math.min(settings.limits.maxContextTokens ?? Infinity, envContextCap() ?? Infinity, override ?? Infinity, MAX_LOCAL_CONTEXT);
  const choose = (budget: ResourceBudget) =>
    chooseContextWindow(
      {
        ...(model.sizeBytes ? { sizeBytes: model.sizeBytes } : {}),
        ...(model.parametersB ? { parametersB: model.parametersB } : {}),
        ...(details?.architecture ? { architecture: details.architecture } : {}),
        ...(stats?.memoryMb && stats.memoryContextTokens ? { measured: { totalMb: stats.memoryMb, contextTokens: stats.memoryContextTokens } } : {}),
        maxContextTokens: model.maxContextWindow ?? model.usableContextWindow ?? model.contextWindow,
        targetTokens: override ?? model.contextWindow,
        limitTokens: cap,
        neededTokens,
      },
      budget,
    );

  // First try to fit next to what is already loaded; only if that fails, make room.
  const reloadSelf = mine ? [mine] : [];
  let choice = choose(budgetWith(reloadSelf));
  let unload: typeof loaded = [];
  if (choice.verdict.fit !== 'ok' && others.length > 0) {
    const withRoom = choose(budgetWith([...reloadSelf, ...others]));
    if (withRoom.verdict.fit !== 'no' && (choice.verdict.fit === 'no' || withRoom.contextTokens >= choice.contextTokens)) {
      choice = withRoom;
      unload = others;
    }
  }

  if (choice.verdict.fit === 'no') {
    const need = (choice.footprint.totalMb / 1024).toFixed(1);
    const have = ((choice.verdict.requiredMb + choice.verdict.headroomMb) / 1024).toFixed(1);
    throw new ProviderError(
      'ollama',
      'out_of_memory',
      `Not enough free memory to run ${model.id}: it needs about ${need} GB and ${have} GB is available within the limit you set ` +
        `(${Math.round(limits.reserveRamMb / 1024)} GB is kept free for Windows and other programs). Close other programs, choose a smaller model, or lower the reserve in Settings.`,
    );
  }

  for (const other of unload) {
    try {
      await runtime.unload(other.name);
      notes.push(`unloaded ${other.name} to make room`);
    } catch (error) {
      console.warn(`[guard] could not unload ${other.name}:`, error instanceof Error ? error.message : error);
    }
  }
  if (unload.length > 0) invalidateRuntime();
  if (choice.reason === 'memory') notes.push(`context window set to ${choice.contextTokens} tokens to fit the memory budget`);
  if (choice.reason === 'needed') notes.push(`context window raised to ${choice.contextTokens} tokens for this long request`);

  return { contextWindow: choice.contextTokens, ...common, notes };
}

/**
 * Pre-flight check before a picture is generated (docs/adr/0004). The picture
 * runtime is a separate program that places its own weights; what is
 * ENFORCED here is that a generation that does not fit the memory budget is
 * refused, and that the app's own chat models are unloaded from Ollama first
 * when only then it fits. The expected placement is a prediction.
 */
export async function prepareImageCall(input: { width: number; height: number; weightsBytes?: number }): Promise<ImageCallPlan> {
  const runtime = getOllamaRuntime();
  const loaded = await runtime.loaded().catch(() => []);
  const hardware = await getHardware();
  const limits = getLimits(hardware);
  const [availableMb, freeVramMb] = await Promise.all([readAvailableMemoryMb(), freeVram(hardware)]);
  const budgetWith = (reclaimRamMb: number, reclaimVramMb: number) =>
    computeResourceBudget(
      {
        totalMb: hardware.memory.totalMb,
        availableMb,
        usableVramMb: hardware.acceleration.usableVramMb,
        ...(freeVramMb !== undefined ? { freeVramMb } : {}),
        reclaimableRamMb: reclaimRamMb,
        reclaimableVramMb: reclaimVramMb,
      },
      limits,
    );
  const loadedVramMb = loaded.reduce((sum, m) => sum + m.sizeVramBytes / MB, 0);
  const loadedRamMb = loaded.reduce((sum, m) => sum + Math.max(m.sizeBytes - m.sizeVramBytes, 0) / MB, 0);
  const plan = planImageCall({
    footprint: estimateImageFootprint(input),
    asIs: budgetWith(0, 0),
    ifChatModelsUnloaded: budgetWith(loadedRamMb, loadedVramMb),
    loadedChatModels: loaded.length,
  });
  if (plan.action === 'refuse') {
    throw new ProviderError(
      'sdcpp',
      'out_of_memory',
      `Not enough free memory to generate this picture: ${plan.notes.join('; ')}. ` +
        `(${Math.round(limits.reserveRamMb / 1024)} GB is kept free for Windows and other programs.) Choose a smaller picture, close other programs, or lower the reserve in Settings.`,
    );
  }
  if (plan.unloadChatModels) {
    for (const model of loaded) {
      try {
        await runtime.unload(model.name);
      } catch (error) {
        console.warn(`[guard] could not unload ${model.name}:`, error instanceof Error ? error.message : error);
      }
    }
    invalidateRuntime();
  }
  return plan;
}

// ---------------------------------------------------------------------------
// Measurements and health
// ---------------------------------------------------------------------------

/** Failure kinds that say something about the model on this machine (and so count toward pausing it). */
const MODEL_FAULTS: ProviderErrorKind[] = ['out_of_memory', 'server', 'timeout', 'model_not_found', 'context_overflow'];

export function recordModelSuccess(model: ModelInfo, measurement: CallMeasurement): void {
  try {
    getModelStats().recordSuccess(`${model.provider}:${model.id}`, measurement);
    state.registryCache = undefined;
  } catch (error) {
    console.warn('[models] could not record statistics:', error instanceof Error ? error.message : error);
  }
  if (model.local && model.provider === 'ollama') void recordFootprint(model);
}

export function recordModelFailure(model: ModelInfo, error: unknown): ProviderErrorKind {
  const kind = providerErrorKind(error);
  if (MODEL_FAULTS.includes(kind)) {
    try {
      getModelStats().recordFailure(`${model.provider}:${model.id}`, kind, error instanceof Error ? error.message : String(error));
      state.registryCache = undefined;
    } catch (e) {
      console.warn('[models] could not record failure:', e instanceof Error ? e.message : e);
    }
  }
  return kind;
}

/** Stores what the runtime reports the loaded model actually occupies. A measurement, not an estimate. */
async function recordFootprint(model: ModelInfo): Promise<void> {
  try {
    const loaded = await getOllamaRuntime().loaded();
    const mine = loaded.find((m) => m.name === model.id || m.name === `${model.id}:latest`);
    if (!mine || mine.sizeBytes <= 0) return;
    getModelStats().recordFootprint(`${model.provider}:${model.id}`, {
      memoryMb: Math.round(mine.sizeBytes / MB),
      vramMb: Math.round(mine.sizeVramBytes / MB),
      ...(mine.contextLength ? { contextTokens: mine.contextLength } : {}),
    });
    invalidateRuntime();
  } catch {
    // A missing measurement only means the estimate keeps being used.
  }
}

/** Warm the slow, one-time discoveries so the first chat turn does not wait for them. */
export function warmRuntime(): void {
  void getHardware().catch(() => {});
  void getRuntimeSnapshot().catch(() => {});
  try {
    getSettings();
    getScheduler();
  } catch {
    // The database may not be ready in unusual start-up orders; first use will retry.
  }
}
