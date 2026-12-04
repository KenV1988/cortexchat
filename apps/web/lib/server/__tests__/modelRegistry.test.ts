import { NoCapableModelError, Router, type Message, type ModelInfo } from '@cortexchat/core';
import type { ModelStatsRow } from '@cortexchat/db';
import type { OllamaInstalledModel, OllamaModelDetails } from '@cortexchat/providers';
import { describe, expect, it } from 'vitest';
import { PullProgress, checkPull, checkRemove } from '../modelActions';
import { CLOUD_OPT_IN, COOLDOWN_MS, buildDynamicRegistry, pickEmbeddingModel, recommendModels, routerViews, type RegistryInput, type RuntimeSnapshot } from '../modelRegistry';
import { DEFAULT_SETTINGS } from '../settingsSchema';

const user = (content: string): Message[] => [{ role: 'user', content }];
const GB = 1e9;

const catalog: ModelInfo[] = [
  { id: 'small:1b', provider: 'ollama', tier: 'tiny_local', contextWindow: 131072, capabilities: ['greeting', 'small_talk', 'simple_question'], local: true, costPerMTokIn: 0, costPerMTokOut: 0, parametersB: 1, sizeBytes: 1.3 * GB, suitability: { general: 0.2 } },
  { id: 'mid:8b', provider: 'ollama', tier: 'medium_local', contextWindow: 131072, capabilities: ['simple_question', 'programming', 'writing', 'complex_reasoning'], local: true, costPerMTokIn: 0, costPerMTokOut: 0, parametersB: 8, sizeBytes: 4.9 * GB, suitability: { general: 0.5 } },
  { id: 'big:27b', provider: 'ollama', tier: 'medium_local', contextWindow: 262144, capabilities: ['programming', 'writing', 'complex_reasoning'], local: true, costPerMTokIn: 0, costPerMTokOut: 0, parametersB: 27, sizeBytes: 18 * GB, suitability: { general: 0.8 } },
  { id: 'hosted/free', provider: 'openrouter', tier: 'open_cloud', contextWindow: 128000, capabilities: ['greeting', 'programming', 'writing', 'complex_reasoning'], local: false, costPerMTokIn: 0, costPerMTokOut: 0, requiresEnv: 'OPENROUTER_API_KEY' },
];

const installed = (name: string, sizeGb: number, extra: Partial<OllamaInstalledModel> = {}): OllamaInstalledModel => ({ name, sizeBytes: sizeGb * GB, cloud: false, ...extra });
const chat: OllamaModelDetails = { capabilities: ['completion', 'tools'], features: ['tools', 'structured_output'], cloud: false, contextLength: 131072 };

function snapshot(models: OllamaInstalledModel[], over: Partial<RuntimeSnapshot['ollama']> = {}): RuntimeSnapshot {
  return { ollama: { reachable: true, installed: models, details: Object.fromEntries(models.map((m) => [m.name, chat])), loaded: [], ...over } };
}

function input(over: Partial<RegistryInput> = {}): RegistryInput {
  return {
    catalog,
    runtime: snapshot([installed('small:1b', 1.3), installed('mid:8b', 4.9)]),
    hostedConfigured: () => false,
    localOnly: false,
    budget: { ramBudgetMb: 10_000, vramBudgetMb: 0 },
    settings: DEFAULT_SETTINGS,
    stats: new Map(),
    now: 1_000_000,
    ...over,
  };
}

const entry = (i: RegistryInput, key: string) => buildDynamicRegistry(i).entries.find((e) => e.key === key);
const routerFor = (i: RegistryInput) => {
  const v = routerViews(buildDynamicRegistry(i));
  return new Router(v.models, { isAvailable: v.isAvailable, assess: v.assess });
};

describe('model discovery', () => {
  it('marks catalog models as installed or not, and available only when installed and Ollama runs', () => {
    expect(entry(input(), 'ollama:mid:8b')).toMatchObject({ installed: true, available: true, hosted: false });
    expect(entry(input(), 'ollama:big:27b')).toMatchObject({ installed: false, available: false, unavailableReason: 'not installed' });
    const down = input({ runtime: snapshot([], { reachable: false }) });
    expect(entry(down, 'ollama:mid:8b')).toMatchObject({ available: false, unavailableReason: 'Ollama is not running' });
  });

  it('matches ":latest" names to catalog ids', () => {
    const cat: ModelInfo[] = [{ ...catalog[1]!, id: 'mid' }];
    const reg = buildDynamicRegistry(input({ catalog: cat, runtime: snapshot([installed('mid:latest', 4.9)]) }));
    expect(reg.entries).toHaveLength(1);
    expect(reg.entries[0]).toMatchObject({ key: 'ollama:mid', installed: true });
  });

  it('makes an installed model the catalog has never heard of usable, with inferred abilities', () => {
    const i = input({ runtime: snapshot([installed('brand-new:12b', 8, { parametersB: 12, quantization: 'Q4_K_M' }), installed('tiny-new:1b', 0.9, { parametersB: 1 })]) });
    const fresh = entry(i, 'ollama:brand-new:12b');
    expect(fresh).toMatchObject({ installed: true, available: true });
    expect(fresh?.model).toMatchObject({ tier: 'medium_local', local: true, origin: 'discovered', quantization: 'Q4_K_M' });
    expect(fresh?.model.capabilities).toContain('programming');
    expect(entry(i, 'ollama:tiny-new:1b')?.model.tier).toBe('tiny_local');
    expect(routerFor(i).route(user('Kirjuta funktsioon, mis sorteerib massiivi')).model.id).toBe('brand-new:12b');
  });

  it('takes features and the real maximum context from the runtime, not from the name', () => {
    const vision: OllamaModelDetails = { capabilities: ['completion', 'vision', 'thinking'], features: ['vision', 'thinking', 'structured_output'], cloud: false, contextLength: 32768 };
    const i = input({ runtime: { ollama: { reachable: true, installed: [installed('see:4b', 3.3, { parametersB: 4 })], details: { 'see:4b': vision }, loaded: [] } } });
    const e = entry(i, 'ollama:see:4b');
    expect(e?.model.features).toEqual(['vision', 'thinking', 'structured_output']);
    expect(e?.model.capabilities).toContain('image_understanding');
    expect(e?.model.maxContextWindow).toBe(32768);
  });

  it('keeps embedding-only models out of chat routing', () => {
    const embed: OllamaModelDetails = { capabilities: ['embedding'], features: ['embedding'], cloud: false };
    const reg = buildDynamicRegistry(input({ runtime: { ollama: { reachable: true, installed: [installed('embeddinggemma:latest', 0.6)], details: { 'embeddinggemma:latest': embed }, loaded: [] } } }));
    expect(reg.embeddingModels).toEqual([{ name: 'embeddinggemma:latest', sizeBytes: 0.6 * GB }]);
    expect(reg.entries.some((e) => e.model.id.startsWith('embeddinggemma'))).toBe(false);
  });

  it('lists llama.cpp models as local with the context their server was started with', () => {
    const i = input({ runtime: { ...snapshot([]), llamacpp: { reachable: true, models: ['my-model.gguf'], contextWindow: 16384 } } });
    expect(entry(i, 'llamacpp:my-model.gguf')).toMatchObject({ available: true, hosted: false });
    expect(entry(i, 'llamacpp:my-model.gguf')?.model.contextWindow).toBe(16384);
  });
});

describe('local versus hosted', () => {
  const cloudy = snapshot([
    installed('small:1b', 1.3),
    installed('huge:cloud', 0.0004, { cloud: true }),
    installed('sneaky:latest', 0.0004, { cloud: true, remoteHost: 'https://ollama.com' }),
  ]);

  it('a cloud-backed Ollama model is hosted, not local, although it is reached through the local endpoint', () => {
    const i = input({ runtime: cloudy });
    for (const key of ['ollama:huge:cloud', 'ollama:sneaky']) {
      const e = entry(i, key);
      expect(e?.hosted).toBe(true);
      expect(e?.model.local).toBe(false);
      expect(e?.fit).toBeUndefined();
    }
  });

  // Regression: a cloud model that merely appears in `ollama list` was routed to automatically.
  it('a cloud-backed Ollama model is never used unless the user allowed that exact model', () => {
    const i = input({ runtime: cloudy });
    expect(entry(i, 'ollama:huge:cloud')).toMatchObject({ available: false, unavailableReason: CLOUD_OPT_IN });
    const d = routerFor(i).route(user('Prove that the square root of two is irrational, step by step, and explain each step in detail please'), { mode: 'deep' });
    expect(d.model.local).toBe(true);

    const allowed = input({ runtime: cloudy, settings: { ...DEFAULT_SETTINGS, modelOverrides: { 'ollama:huge:cloud': { allowCloud: true } } } });
    expect(entry(allowed, 'ollama:huge:cloud')).toMatchObject({ available: true, hosted: true });
    expect(entry(allowed, 'ollama:sneaky')?.available).toBe(false);
    // Allowed, but local-only still wins.
    expect(entry({ ...allowed, localOnly: true }, 'ollama:huge:cloud')?.available).toBe(false);
  });

  it('local-only mode makes every hosted model unavailable: cloud-backed Ollama and API providers alike', () => {
    const i = input({ runtime: cloudy, localOnly: true, hostedConfigured: () => true });
    const reg = buildDynamicRegistry(i);
    for (const e of reg.entries.filter((x) => x.hosted)) {
      expect(e.available).toBe(false);
      expect(e.unavailableReason).toMatch(/local-only/);
    }
    // Complex request, only tiny local model + hosted ones: answered locally (best effort), never by a hosted model.
    const d = routerFor(i).route(user('Write me a short poem about autumn and the rain'), { localOnly: true });
    expect(d.model.local).toBe(true);
    expect(d.model.id).toBe('small:1b');
  });

  it('local-only with nothing local fails instead of using a hosted model', () => {
    const i = input({ runtime: snapshot([installed('huge:cloud', 0.0004, { cloud: true })]), localOnly: true, hostedConfigured: () => true });
    expect(() => routerFor(i).route(user('Tere'), { localOnly: true })).toThrowError(NoCapableModelError);
  });

  it('a catalog entry that is local becomes hosted when the runtime says the installed copy is remote', () => {
    const i = input({ runtime: snapshot([installed('mid:8b', 0.0004, { cloud: true })]) });
    expect(entry(i, 'ollama:mid:8b')?.model.local).toBe(false);
  });

  it('hosted API models need a key and are never sized against local memory', () => {
    expect(entry(input(), 'openrouter:hosted/free')).toMatchObject({ available: false, unavailableReason: 'no API key configured' });
    const withKey = entry(input({ hostedConfigured: () => true, budget: { ramBudgetMb: 0, vramBudgetMb: 0 } }), 'openrouter:hosted/free');
    expect(withKey).toMatchObject({ available: true });
    expect(withKey?.fit).toBeUndefined();
  });
});

describe('hardware compatibility', () => {
  it('sizes the context window to the memory budget and reports why', () => {
    const roomy = entry(input({ budget: { ramBudgetMb: 32_000, vramBudgetMb: 0 } }), 'ollama:mid:8b');
    expect(roomy?.model.contextWindow).toBe(8192);
    expect(roomy?.model.usableContextWindow).toBe(32768);
    expect(roomy?.contextReason).toBe('target');
    const tight = entry(input({ budget: { ramBudgetMb: 6_500, vramBudgetMb: 0 } }), 'ollama:mid:8b');
    expect(tight?.model.contextWindow).toBeLessThan(8192);
    expect(tight?.contextReason).toBe('memory');
    expect(tight?.footprint?.basis).toBe('estimated');
  });

  it('low RAM: a model that does not fit is not offered, and the router explains or falls back', () => {
    const low = input({ budget: { ramBudgetMb: 2_500, vramBudgetMb: 0 } });
    expect(entry(low, 'ollama:mid:8b')).toMatchObject({ available: false, unavailableReason: 'does not fit the memory budget' });
    expect(entry(low, 'ollama:mid:8b')?.fit?.fit).toBe('no');
    expect(entry(low, 'ollama:small:1b')?.available).toBe(true);
    const d = routerFor(low).route(user('Kirjuta funktsioon, mis sorteerib massiivi'));
    expect(d.model.id).toBe('small:1b');
    expect(d.notice).toMatch(/less reliable/);
    expect(d.reasoning.join(' ')).toMatch(/skipped for memory: mid:8b/);

    const none = input({ budget: { ramBudgetMb: 300, vramBudgetMb: 0 } });
    try {
      routerFor(none).route(user('Tere'));
      expect.unreachable();
    } catch (error) {
      expect((error as NoCapableModelError).reason).toBe('resources');
    }
  });

  it('a GPU budget lets a model fit that system RAM alone could not hold', () => {
    const cpuOnly = input({ runtime: snapshot([installed('big:27b', 18)]), budget: { ramBudgetMb: 9_000, vramBudgetMb: 0 } });
    expect(entry(cpuOnly, 'ollama:big:27b')?.fit?.fit).toBe('no');
    const gpu = input({ runtime: snapshot([installed('big:27b', 18)]), budget: { ramBudgetMb: 9_000, vramBudgetMb: 23_000 } });
    expect(entry(gpu, 'ollama:big:27b')?.fit).toMatchObject({ fit: 'ok', placement: 'gpu' });
  });

  it('respects the user context limit, OLLAMA_NUM_CTX and a per-model override', () => {
    const limited = input({ budget: { ramBudgetMb: 32_000, vramBudgetMb: 0 }, settings: { ...DEFAULT_SETTINGS, limits: { ...DEFAULT_SETTINGS.limits, maxContextTokens: 4096 } } });
    expect(entry(limited, 'ollama:mid:8b')?.model).toMatchObject({ contextWindow: 4096, usableContextWindow: 4096 });
    const env = input({ budget: { ramBudgetMb: 32_000, vramBudgetMb: 0 }, envContextCap: 16384 });
    expect(entry(env, 'ollama:mid:8b')?.model.contextWindow).toBe(16384);
    const override = input({ budget: { ramBudgetMb: 32_000, vramBudgetMb: 0 }, settings: { ...DEFAULT_SETTINGS, modelOverrides: { 'ollama:mid:8b': { contextWindow: 2048 } } } });
    expect(entry(override, 'ollama:mid:8b')?.model.contextWindow).toBe(2048);
    expect(entry(override, 'ollama:small:1b')?.model.contextWindow).toBe(8192);
  });

  it('uses the measured footprint once the model has really been loaded', () => {
    const stats = new Map<string, ModelStatsRow>([['ollama:mid:8b', statsRow({ memoryMb: 9000, memoryContextTokens: 8192 })]]);
    const e = entry(input({ stats, budget: { ramBudgetMb: 12_000, vramBudgetMb: 0 } }), 'ollama:mid:8b');
    expect(e?.footprint).toMatchObject({ totalMb: 9000, basis: 'measured' });
    expect(e?.measured?.memoryMb).toBe(9000);
  });

  it('a disabled model is never routed to', () => {
    const i = input({ settings: { ...DEFAULT_SETTINGS, modelOverrides: { 'ollama:mid:8b': { disabled: true } } } });
    expect(entry(i, 'ollama:mid:8b')).toMatchObject({ available: false, disabled: true });
    expect(routerFor(i).route(user('Kirjuta funktsioon, mis sorteerib massiivi')).model.id).toBe('small:1b');
  });
});

function statsRow(over: Partial<ModelStatsRow>): ModelStatsRow {
  return {
    key: 'k', calls: 0, failures: 0, consecutiveFailures: 0, lastErrorKind: null, lastError: null, lastFailureAt: null, lastSuccessAt: null,
    tokensPerSecond: null, ttftMs: null, loadMs: null, tokenRatio: null, memoryMb: null, vramMb: null, memoryContextTokens: null, updatedAt: 0,
    ...over,
  };
}

describe('model health', () => {
  it('pauses a model after two failures in a row, then lets it be tried again after the cool-down', () => {
    const failing = (at: number) => new Map<string, ModelStatsRow>([['ollama:mid:8b', statsRow({ consecutiveFailures: 2, failures: 2, lastErrorKind: 'out_of_memory', lastError: 'unable to load', lastFailureAt: at })]]);
    const now = 1_000_000;
    const paused = input({ stats: failing(now - 60_000), now });
    expect(entry(paused, 'ollama:mid:8b')?.health).toMatchObject({ healthy: false, consecutiveFailures: 2, lastErrorKind: 'out_of_memory', retryAt: now - 60_000 + COOLDOWN_MS });
    // Routed around while paused.
    expect(routerFor(paused).route(user('Kirjuta funktsioon, mis sorteerib massiivi')).model.id).toBe('small:1b');
    const later = input({ stats: failing(now - COOLDOWN_MS - 1), now });
    expect(entry(later, 'ollama:mid:8b')?.health.healthy).toBe(true);
    const once = input({ stats: new Map([['ollama:mid:8b', statsRow({ consecutiveFailures: 1, lastFailureAt: now })]]), now });
    expect(entry(once, 'ollama:mid:8b')?.health.healthy).toBe(true);
  });

  it('feeds measured speed to the router', () => {
    const stats = new Map<string, ModelStatsRow>([['ollama:mid:8b', statsRow({ calls: 5, tokensPerSecond: 21.5, ttftMs: 900 })]]);
    const views = routerViews(buildDynamicRegistry(input({ stats })));
    const mid = views.models.find((m) => m.id === 'mid:8b')!;
    expect(views.assess(mid)).toEqual({ fit: 'ok', healthy: true, tokensPerSecond: 21.5 });
  });
});

describe('recommendations', () => {
  it('suggests catalog models that fit this machine and are not installed yet, strongest first', () => {
    const big = buildDynamicRegistry(input({ runtime: snapshot([]), budget: { ramBudgetMb: 12_000, vramBudgetMb: 23_000 } }));
    expect(recommendModels(big).map((r) => r.id)).toEqual(['big:27b', 'small:1b']);
    const small = buildDynamicRegistry(input({ runtime: snapshot([]), budget: { ramBudgetMb: 4_000, vramBudgetMb: 0 } }));
    expect(recommendModels(small).map((r) => r.id)).toEqual(['small:1b']);
    const nothing = buildDynamicRegistry(input({ runtime: snapshot([]), budget: { ramBudgetMb: 500, vramBudgetMb: 0 } }));
    expect(recommendModels(nothing)).toEqual([]);
  });
});

describe('model management validation', () => {
  const registry = buildDynamicRegistry(input({ budget: { ramBudgetMb: 9_000, vramBudgetMb: 0 } }));
  const ctx = { registry, ollamaReachable: true, freeDiskMb: 100_000 };

  it('never downloads without confirmation', () => {
    expect(checkPull({ model: 'big:27b', confirm: false }, ctx)).toMatchObject({ ok: false, status: 400 });
  });

  it('refuses invalid names, cloud models and anything already installed', () => {
    expect(checkPull({ model: 'http://evil.example/model', confirm: true }, ctx).ok).toBe(false);
    expect(checkPull({ model: '../../etc/passwd', confirm: true }, ctx).ok).toBe(false);
    expect(checkPull({ model: 'gemma4:cloud', confirm: true }, ctx)).toMatchObject({ ok: false, status: 400 });
    expect(checkPull({ model: 'mid:8b', confirm: true }, ctx)).toMatchObject({ ok: false, status: 409 });
  });

  it('checks disk space against the catalog size before downloading', () => {
    const v = checkPull({ model: 'big:27b', confirm: true, acknowledgeTooLarge: true }, { ...ctx, freeDiskMb: 10_000 });
    expect(v).toMatchObject({ ok: false, status: 507 });
    expect(v.reason).toMatch(/disk space/);
  });

  it('requires an explicit acknowledgement for a model that will not fit in memory', () => {
    expect(checkPull({ model: 'big:27b', confirm: true }, ctx)).toMatchObject({ ok: false, status: 409 });
    const accepted = checkPull({ model: 'big:27b', confirm: true, acknowledgeTooLarge: true }, ctx);
    expect(accepted.ok).toBe(true);
    expect(accepted.warnings.join(' ')).toMatch(/not expected to fit/i);
  });

  it('requires an explicit acknowledgement for a model the catalog does not describe', () => {
    expect(checkPull({ model: 'unknown-model:7b', confirm: true }, ctx)).toMatchObject({ ok: false, status: 409 });
    expect(checkPull({ model: 'unknown-model:7b', confirm: true, allowUncatalogued: true }, ctx).ok).toBe(true);
  });

  it('does not start a download when Ollama is not running', () => {
    expect(checkPull({ model: 'big:27b', confirm: true }, { ...ctx, ollamaReachable: false })).toMatchObject({ ok: false, status: 503 });
  });

  it('removes only installed models, and only with confirmation', () => {
    expect(checkRemove('mid:8b', false, registry)).toMatchObject({ ok: false, status: 400 });
    expect(checkRemove('big:27b', true, registry)).toMatchObject({ ok: false, status: 404 });
    expect(checkRemove('a b; rm', true, registry)).toMatchObject({ ok: false, status: 400 });
    expect(checkRemove('mid:8b', true, registry)).toEqual({ ok: true, name: 'mid:8b' });
  });

  it('adds up download progress across layers', () => {
    const p = new PullProgress();
    expect(p.update({})).toEqual({ completedBytes: 0, totalBytes: 0, percent: 0 });
    p.update({ digest: 'a', totalBytes: 1000, completedBytes: 500 });
    expect(p.update({ digest: 'b', totalBytes: 1000, completedBytes: 0 })).toEqual({ completedBytes: 500, totalBytes: 2000, percent: 25 });
    expect(p.update({ digest: 'b', totalBytes: 1000, completedBytes: 1000 }).percent).toBe(75);
  });
});

describe('embedding model choice', () => {
  const names = (...n: string[]) => n.map((name) => ({ name }));
  it('uses what is installed instead of assuming a fixed model name', () => {
    expect(pickEmbeddingModel(names('nomic-embed-text:latest', 'embeddinggemma:latest'))).toBe('embeddinggemma:latest');
    expect(pickEmbeddingModel(names('some-new-embedder:latest'))).toBe('some-new-embedder:latest');
    expect(pickEmbeddingModel([])).toBeUndefined();
  });
  it('an explicit OLLAMA_EMBEDDING_MODEL always wins', () => {
    expect(pickEmbeddingModel(names('embeddinggemma:latest'), 'bge-m3')).toBe('bge-m3');
  });
});
