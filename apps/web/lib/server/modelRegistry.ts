import type { Category, ModelAssessment, ModelFeature, ModelInfo, Tier } from '@cortexchat/core';
import type { ModelStatsRow } from '@cortexchat/db';
import type { OllamaInstalledModel, OllamaLoadedModel, OllamaModelDetails } from '@cortexchat/providers';
import {
  DEFAULT_CONTEXT_TARGET,
  chooseContextWindow,
  type ContextChoice,
  type FitVerdict,
  type ModelFootprint,
} from '@cortexchat/system';
import type { AppSettings } from './settingsSchema';

/**
 * The dynamic model registry: the catalog (config/models.yaml) merged with
 * what the local runtimes actually have installed, what this machine can
 * hold, what the user overrode and what was measured.
 *
 * Pure: everything it needs is passed in, so it is tested with fixtures.
 */

/** Context windows above this are not planned for local models: latency and memory grow faster than usefulness in chat. */
export const MAX_LOCAL_CONTEXT = 32_768;
/** Why a cloud-backed model of the local runtime is not used until the user allows it. */
export const CLOUD_OPT_IN = 'cloud-backed model: runs on someone else’s servers; not used unless you allow it in Settings';
/** After this many failures in a row a model is paused. */
export const FAILURE_THRESHOLD = 2;
/** How long a paused model is left alone before it may be tried again. */
export const COOLDOWN_MS = 10 * 60_000;

const MB = 1024 * 1024;

const TEXT_CATEGORIES: Category[] = [
  'greeting', 'small_talk', 'simple_question', 'complex_reasoning', 'programming', 'math', 'research',
  'translation', 'planning', 'writing', 'document_analysis', 'long_context', 'multi_agent_task',
];
const TINY_CATEGORIES: Category[] = ['greeting', 'small_talk', 'simple_question', 'translation'];

export interface RuntimeSnapshot {
  ollama: {
    reachable: boolean;
    version?: string;
    installed: OllamaInstalledModel[];
    /** `/api/show` results by model name, for the models that were inspected. */
    details: Record<string, OllamaModelDetails>;
    loaded: OllamaLoadedModel[];
    /** Set when the configured address was refused. */
    invalidReason?: string;
  };
  llamacpp?: { reachable: boolean; models: string[]; contextWindow?: number };
}

export interface RegistryInput {
  catalog: ModelInfo[];
  runtime: RuntimeSnapshot;
  /** Whether a hosted model's provider has what it needs (an API key). */
  hostedConfigured: (model: ModelInfo) => boolean;
  localOnly: boolean;
  /** Memory a model may use, counting what unloading our other models would free. */
  budget: { ramBudgetMb: number; vramBudgetMb: number };
  settings: Pick<AppSettings, 'contextTarget' | 'modelOverrides' | 'limits'>;
  /** `OLLAMA_NUM_CTX`, when the user set it: both the target and the limit. */
  envContextCap?: number;
  stats: Map<string, ModelStatsRow>;
  now: number;
}

export interface ModelHealth {
  healthy: boolean;
  consecutiveFailures: number;
  lastErrorKind?: string;
  lastError?: string;
  /** When a paused model may be tried again. */
  retryAt?: number;
}

export interface RegistryEntry {
  key: string;
  model: ModelInfo;
  /** Present in a local runtime (always false for hosted models). */
  installed: boolean;
  /** Could answer a request right now. */
  available: boolean;
  unavailableReason?: string;
  /** Runs on someone else's servers, including cloud-backed entries of a local runtime. */
  hosted: boolean;
  disabled: boolean;
  fit?: FitVerdict;
  footprint?: ModelFootprint;
  contextReason?: ContextChoice['reason'];
  health: ModelHealth;
  measured?: {
    calls: number;
    failures: number;
    tokensPerSecond?: number;
    ttftMs?: number;
    loadMs?: number;
    memoryMb?: number;
    vramMb?: number;
  };
  loaded?: { memoryMb: number; vramMb: number; contextWindow?: number };
}

export interface DynamicRegistry {
  entries: RegistryEntry[];
  /** Installed models that only produce embeddings. */
  embeddingModels: Array<{ name: string; sizeBytes: number }>;
}

const stripLatest = (name: string) => (name.endsWith(':latest') ? name.slice(0, -':latest'.length) : name);

function inferTier(parametersB: number | undefined, sizeBytes: number, hosted: boolean): Tier {
  if (hosted) return 'open_cloud';
  const billions = parametersB ?? sizeBytes / 0.62e9;
  return billions < 3 ? 'tiny_local' : 'medium_local';
}

function capabilitiesFor(tier: Tier, features: ModelFeature[]): Category[] {
  const base = tier === 'tiny_local' ? TINY_CATEGORIES : TEXT_CATEGORIES;
  return features.includes('vision') ? [...base, 'image_understanding', 'ocr'] : [...base];
}

function healthOf(row: ModelStatsRow | undefined, now: number): ModelHealth {
  const consecutiveFailures = row?.consecutiveFailures ?? 0;
  const retryAt = (row?.lastFailureAt ?? 0) + COOLDOWN_MS;
  const paused = consecutiveFailures >= FAILURE_THRESHOLD && now < retryAt;
  return {
    healthy: !paused,
    consecutiveFailures,
    ...(row?.lastErrorKind ? { lastErrorKind: row.lastErrorKind } : {}),
    ...(row?.lastError ? { lastError: row.lastError } : {}),
    ...(paused ? { retryAt } : {}),
  };
}

function measuredOf(row: ModelStatsRow | undefined): RegistryEntry['measured'] {
  if (!row) return undefined;
  return {
    calls: row.calls,
    failures: row.failures,
    ...(row.tokensPerSecond ? { tokensPerSecond: row.tokensPerSecond } : {}),
    ...(row.ttftMs ? { ttftMs: row.ttftMs } : {}),
    ...(row.loadMs ? { loadMs: row.loadMs } : {}),
    ...(row.memoryMb ? { memoryMb: row.memoryMb } : {}),
    ...(row.vramMb !== null && row.vramMb !== undefined && row.memoryMb ? { vramMb: row.vramMb } : {}),
  };
}

export function buildDynamicRegistry(input: RegistryInput): DynamicRegistry {
  const { runtime, settings } = input;
  const entries: RegistryEntry[] = [];
  const embeddingModels: DynamicRegistry['embeddingModels'] = [];

  const installedByName = new Map<string, OllamaInstalledModel>();
  for (const m of runtime.ollama.installed) {
    installedByName.set(m.name, m);
    installedByName.set(stripLatest(m.name), m);
  }
  const loadedByName = new Map<string, OllamaLoadedModel>();
  for (const m of runtime.ollama.loaded) {
    loadedByName.set(m.name, m);
    loadedByName.set(stripLatest(m.name), m);
  }
  const detailsOf = (name: string): OllamaModelDetails | undefined =>
    runtime.ollama.details[name] ?? runtime.ollama.details[stripLatest(name)] ?? runtime.ollama.details[`${name}:latest`];

  const limit = Math.min(settings.limits.maxContextTokens ?? Infinity, input.envContextCap ?? Infinity);
  const globalLimit = Number.isFinite(limit) ? limit : null;
  const globalTarget = settings.contextTarget ?? input.envContextCap ?? DEFAULT_CONTEXT_TARGET;

  /** Sizes a local model for this machine and returns the entry fields that depend on memory. */
  const sizeLocal = (base: ModelInfo, key: string, installed: OllamaInstalledModel | undefined, details: OllamaModelDetails | undefined) => {
    const override = settings.modelOverrides[key]?.contextWindow;
    const row = input.stats.get(key);
    const footprintInput = {
      ...(installed?.sizeBytes ? { sizeBytes: installed.sizeBytes } : base.sizeBytes ? { sizeBytes: base.sizeBytes } : {}),
      ...(details?.parametersB ?? installed?.parametersB ?? base.parametersB
        ? { parametersB: (details?.parametersB ?? installed?.parametersB ?? base.parametersB) as number }
        : {}),
      ...(details?.architecture ? { architecture: details.architecture } : {}),
      ...(row?.memoryMb && row.memoryContextTokens ? { measured: { totalMb: row.memoryMb, contextTokens: row.memoryContextTokens } } : {}),
      maxContextTokens: details?.contextLength ?? base.maxContextWindow ?? base.contextWindow,
    };
    const normal = chooseContextWindow(
      { ...footprintInput, targetTokens: override ?? globalTarget, limitTokens: override ?? globalLimit },
      input.budget,
    );
    // How far the window may grow for one long request.
    const ceiling = override ?? Math.min(globalLimit ?? MAX_LOCAL_CONTEXT, MAX_LOCAL_CONTEXT);
    const largest = chooseContextWindow({ ...footprintInput, targetTokens: ceiling, limitTokens: ceiling }, input.budget);
    return { normal, usable: largest.verdict.fit === 'no' ? normal.contextTokens : Math.max(largest.contextTokens, normal.contextTokens) };
  };

  const seenOllama = new Set<string>();

  for (const base of input.catalog) {
    const key = `${base.provider}:${base.id}`;
    const row = input.stats.get(key);
    const disabled = settings.modelOverrides[key]?.disabled === true;
    const health = healthOf(row, input.now);
    const measured = measuredOf(row);

    if (base.provider === 'ollama') {
      const installed = installedByName.get(base.id);
      const details = installed ? detailsOf(installed.name) : undefined;
      if (installed) seenOllama.add(installed.name);
      const hosted = installed?.cloud === true || details?.cloud === true || !base.local;
      const loaded = loadedByName.get(base.id);
      const features = details ? details.features : (base.features ?? []);

      if (hosted) {
        // A cloud-backed entry of the local runtime: never local, never sized for this machine.
        const reason = input.localOnly
          ? 'hosted model; local-only mode is on'
          : !runtime.ollama.reachable
            ? 'Ollama is not running'
            : !installed
              ? 'not installed'
              : settings.modelOverrides[key]?.allowCloud !== true
                ? CLOUD_OPT_IN
                : undefined;
        entries.push({
          key,
          model: { ...base, local: false, tier: base.local ? 'open_cloud' : base.tier, features, origin: installed ? 'catalog+discovered' : 'catalog' },
          installed: Boolean(installed),
          available: !reason && !disabled,
          ...(reason ? { unavailableReason: reason } : {}),
          hosted: true,
          disabled,
          health,
          ...(measured ? { measured } : {}),
        });
        continue;
      }

      const { normal, usable } = sizeLocal(base, key, installed, details);
      const reason = !runtime.ollama.reachable
        ? (runtime.ollama.invalidReason ?? 'Ollama is not running')
        : !installed
          ? 'not installed'
          : normal.verdict.fit === 'no'
            ? 'does not fit the memory budget'
            : undefined;
      entries.push({
        key,
        model: {
          ...base,
          contextWindow: normal.contextTokens,
          usableContextWindow: usable,
          maxContextWindow: details?.contextLength ?? base.maxContextWindow ?? base.contextWindow,
          features,
          ...(installed?.sizeBytes ? { sizeBytes: installed.sizeBytes } : {}),
          ...(details?.parametersB ?? installed?.parametersB ? { parametersB: (details?.parametersB ?? installed?.parametersB) as number } : {}),
          ...(details?.quantization ?? installed?.quantization ? { quantization: (details?.quantization ?? installed?.quantization) as string } : {}),
          origin: installed ? 'catalog+discovered' : 'catalog',
        },
        installed: Boolean(installed),
        available: !reason && !disabled,
        ...(reason ? { unavailableReason: reason } : disabled ? { unavailableReason: 'disabled in settings' } : {}),
        hosted: false,
        disabled,
        fit: normal.verdict,
        footprint: normal.footprint,
        contextReason: normal.reason,
        health,
        ...(measured ? { measured } : {}),
        ...(loaded
          ? {
              loaded: {
                memoryMb: Math.round(loaded.sizeBytes / MB),
                vramMb: Math.round(loaded.sizeVramBytes / MB),
                ...(loaded.contextLength ? { contextWindow: loaded.contextLength } : {}),
              },
            }
          : {}),
      });
      continue;
    }

    if (base.provider === 'llamacpp') continue; // llama.cpp models are discovered, not catalogued

    // Hosted provider (OpenRouter, OpenAI, Anthropic).
    const configured = input.hostedConfigured(base);
    const reason = input.localOnly ? 'hosted model; local-only mode is on' : !configured ? 'no API key configured' : undefined;
    entries.push({
      key,
      model: { ...base, local: false },
      installed: false,
      available: !reason && !disabled,
      ...(reason ? { unavailableReason: reason } : disabled ? { unavailableReason: 'disabled in settings' } : {}),
      hosted: true,
      disabled,
      health,
      ...(measured ? { measured } : {}),
    });
  }

  // Installed Ollama models the catalog does not know: usable without any code or catalog change.
  for (const installed of runtime.ollama.installed) {
    if (seenOllama.has(installed.name)) continue;
    seenOllama.add(installed.name);
    const id = stripLatest(installed.name);
    const key = `ollama:${id}`;
    const details = detailsOf(installed.name);
    const features = details?.features ?? [];
    const chatCapable = details ? details.capabilities.includes('completion') : !/embed/i.test(installed.name);
    if (!chatCapable) {
      embeddingModels.push({ name: installed.name, sizeBytes: installed.sizeBytes });
      continue;
    }
    const hosted = installed.cloud || details?.cloud === true;
    const parametersB = details?.parametersB ?? installed.parametersB;
    const tier = inferTier(parametersB, installed.sizeBytes, hosted);
    const row = input.stats.get(key);
    const disabled = settings.modelOverrides[key]?.disabled === true;
    const health = healthOf(row, input.now);
    const measured = measuredOf(row);
    const coder = /coder|code|devstral/i.test(id);
    const base: ModelInfo = {
      id,
      provider: 'ollama',
      tier,
      contextWindow: details?.contextLength ?? 4096,
      capabilities: capabilitiesFor(tier, features),
      local: !hosted,
      costPerMTokIn: 0,
      costPerMTokOut: 0,
      features,
      ...(parametersB !== undefined ? { parametersB } : {}),
      ...(details?.quantization ?? installed.quantization ? { quantization: (details?.quantization ?? installed.quantization) as string } : {}),
      ...(installed.sizeBytes ? { sizeBytes: installed.sizeBytes } : {}),
      ...(details?.family ?? installed.family ? { family: (details?.family ?? installed.family) as string } : {}),
      ...(details?.license ? { license: details.license } : {}),
      ...(coder ? { suitability: { coding: 0.7 } } : {}),
      origin: 'discovered',
      note: 'Found in Ollama; not in the catalog, so its abilities are inferred from its size and what the runtime reports.',
    };

    if (hosted) {
      const reason = input.localOnly
        ? 'hosted model; local-only mode is on'
        : !runtime.ollama.reachable
          ? 'Ollama is not running'
          : settings.modelOverrides[key]?.allowCloud !== true
            ? CLOUD_OPT_IN
            : undefined;
      entries.push({
        key,
        model: base,
        installed: true,
        available: !reason && !disabled,
        ...(reason ? { unavailableReason: reason } : {}),
        hosted: true,
        disabled,
        health,
        ...(measured ? { measured } : {}),
      });
      continue;
    }

    const { normal, usable } = sizeLocal(base, key, installed, details);
    const loaded = loadedByName.get(installed.name);
    const reason = !runtime.ollama.reachable ? 'Ollama is not running' : normal.verdict.fit === 'no' ? 'does not fit the memory budget' : undefined;
    entries.push({
      key,
      model: { ...base, contextWindow: normal.contextTokens, usableContextWindow: usable, ...(details?.contextLength ? { maxContextWindow: details.contextLength } : {}) },
      installed: true,
      available: !reason && !disabled,
      ...(reason ? { unavailableReason: reason } : disabled ? { unavailableReason: 'disabled in settings' } : {}),
      hosted: false,
      disabled,
      fit: normal.verdict,
      footprint: normal.footprint,
      contextReason: normal.reason,
      health,
      ...(measured ? { measured } : {}),
      ...(loaded
        ? {
            loaded: {
              memoryMb: Math.round(loaded.sizeBytes / MB),
              vramMb: Math.round(loaded.sizeVramBytes / MB),
              ...(loaded.contextLength ? { contextWindow: loaded.contextLength } : {}),
            },
          }
        : {}),
    });
  }

  // llama.cpp (or another OpenAI-compatible local server): it serves what it was started with.
  for (const id of runtime.llamacpp?.models ?? []) {
    const key = `llamacpp:${id}`;
    const row = input.stats.get(key);
    const disabled = settings.modelOverrides[key]?.disabled === true;
    const contextWindow = settings.modelOverrides[key]?.contextWindow ?? runtime.llamacpp?.contextWindow ?? 4096;
    const reachable = runtime.llamacpp?.reachable === true;
    entries.push({
      key,
      model: {
        id,
        provider: 'llamacpp',
        tier: 'medium_local',
        contextWindow,
        capabilities: [...TEXT_CATEGORIES],
        local: true,
        costPerMTokIn: 0,
        costPerMTokOut: 0,
        origin: 'discovered',
        note: 'Served by a local llama.cpp-compatible server, which owns its memory and context size.',
      },
      installed: true,
      available: reachable && !disabled,
      ...(!reachable ? { unavailableReason: 'the local server is not running' } : disabled ? { unavailableReason: 'disabled in settings' } : {}),
      hosted: false,
      disabled,
      health: healthOf(row, input.now),
      ...(measuredOf(row) ? { measured: measuredOf(row) as NonNullable<RegistryEntry['measured']> } : {}),
    });
  }

  return { entries, embeddingModels };
}

/** The router's two questions about a model, answered from the registry. */
export function routerViews(registry: DynamicRegistry): {
  models: ModelInfo[];
  isAvailable: (model: ModelInfo) => boolean;
  assess: (model: ModelInfo) => ModelAssessment;
} {
  const byKey = new Map(registry.entries.map((e) => [e.key, e]));
  const entryOf = (m: ModelInfo) => byKey.get(`${m.provider}:${m.id}`);
  return {
    models: registry.entries.map((e) => e.model),
    isAvailable: (m) => {
      const e = entryOf(m);
      // Memory is the router's `assess` question, so that it can explain itself; everything else is availability.
      return Boolean(e) && (e!.available || (e!.unavailableReason === 'does not fit the memory budget' && !e!.disabled));
    },
    assess: (m) => {
      const e = entryOf(m);
      return {
        fit: e?.fit?.fit ?? 'ok',
        healthy: e?.health.healthy ?? true,
        ...(e?.measured?.tokensPerSecond ? { tokensPerSecond: e.measured.tokensPerSecond } : {}),
      };
    },
  };
}

export interface Recommendation {
  id: string;
  key: string;
  reason: string;
  sizeBytes?: number;
  fit: FitVerdict['fit'];
  placement: FitVerdict['placement'];
  estimatedMemoryMb: number;
}

/**
 * Catalog models worth installing on this machine: not installed, local,
 * and fitting the memory budget. The strongest fitting model first, then
 * one lighter alternative. Sizes and memory figures are catalog estimates.
 */
export function recommendModels(registry: DynamicRegistry, max = 3): Recommendation[] {
  const candidates = registry.entries
    .filter((e) => e.model.provider === 'ollama' && !e.hosted && !e.installed && e.fit && e.fit.fit !== 'no' && e.model.sizeBytes)
    .sort(
      (a, b) =>
        Number(a.fit!.fit === 'tight') - Number(b.fit!.fit === 'tight') ||
        (b.model.suitability?.general ?? 0) - (a.model.suitability?.general ?? 0) ||
        (b.model.parametersB ?? 0) - (a.model.parametersB ?? 0),
    );
  const picked: RegistryEntry[] = [];
  const strongest = candidates[0];
  if (strongest) picked.push(strongest);
  const coder = candidates.find((e) => !picked.includes(e) && (e.model.suitability?.coding ?? 0) >= 0.7);
  const lighter = [...candidates].reverse().find((e) => !picked.includes(e) && e.fit!.fit === 'ok');
  if (lighter) picked.push(lighter);
  if (coder && picked.length < max) picked.push(coder);
  return picked.slice(0, max).map((e) => ({
    id: e.model.id,
    key: e.key,
    reason:
      e === strongest
        ? 'the most capable catalog model that fits this computer'
        : e === coder
          ? 'a programming model that fits this computer'
          : 'a lighter, faster alternative',
    ...(e.model.sizeBytes ? { sizeBytes: e.model.sizeBytes } : {}),
    fit: e.fit!.fit,
    placement: e.fit!.placement,
    estimatedMemoryMb: e.footprint?.totalMb ?? 0,
  }));
}

/** Embedding models in order of preference when several are installed: multilingual and current first. */
const EMBEDDING_PREFERENCE = ['embeddinggemma', 'qwen3-embedding', 'bge-m3', 'snowflake-arctic-embed2', 'nomic-embed-text', 'mxbai-embed-large', 'all-minilm'];

/**
 * Which installed embedding model memory search should use. An explicit
 * OLLAMA_EMBEDDING_MODEL always wins; otherwise the best known installed
 * one, otherwise any installed embedding model. Undefined: none installed.
 */
export function pickEmbeddingModel(installed: Array<{ name: string }>, configured?: string): string | undefined {
  if (configured?.trim()) return configured.trim();
  const names = installed.map((m) => m.name);
  for (const preferred of EMBEDDING_PREFERENCE) {
    const hit = names.find((n) => n === preferred || n.startsWith(`${preferred}:`));
    if (hit) return hit;
  }
  return names[0];
}
