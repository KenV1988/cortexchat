import 'server-only';
import os from 'node:os';
import path from 'node:path';
import { createDefaultProviders, buildIsAvailable } from '@cortexchat/providers';
import { loadModelRegistry, Router, type ModelInfo } from '@cortexchat/core';
import type { ProviderAdapter } from '@cortexchat/core';

let cached:
  | {
      providers: Map<string, ProviderAdapter>;
      models: ModelInfo[];
    }
  | undefined;

// See db.ts for why this avoids `new URL(literal, import.meta.url)`.
function modelRegistryPath(): string {
  return process.env.MODEL_REGISTRY_PATH ?? path.resolve(process.cwd(), '../../config/models.yaml');
}

/** Local-only mode: nothing is ever sent to a hosted model, whatever keys are configured. */
export function isLocalOnly(): boolean {
  return /^(1|true|yes|on)$/i.test((process.env.CORTEXCHAT_LOCAL_ONLY ?? '').trim());
}

/**
 * Largest context window (in tokens) local models are run with.
 *
 * A model's advertised window is what it supports, not what this machine
 * can afford: Ollama allocates memory for the whole window when it loads a
 * model, so a 128k window on a laptop either fails or swaps. Unless
 * OLLAMA_NUM_CTX sets it explicitly, the cap is chosen from installed RAM.
 * The same value is sent as `num_ctx` on every call to a model (changing it
 * between calls would force Ollama to reload the model each time).
 */
export function localContextCap(totalMemoryBytes: number = os.totalmem(), env: NodeJS.ProcessEnv = process.env): number {
  const configured = Number(env.OLLAMA_NUM_CTX);
  if (Number.isFinite(configured) && configured >= 1024) return Math.floor(configured);

  const gb = totalMemoryBytes / 1024 ** 3;
  if (gb < 12) return 4096;
  if (gb < 24) return 8192;
  if (gb < 48) return 16384;
  return 32768;
}

/** The registry with each local model's window reduced to what will actually be allocated for it. */
export function withEffectiveContext(models: ModelInfo[], cap: number): ModelInfo[] {
  return models.map((m) => (m.local ? { ...m, contextWindow: Math.min(m.contextWindow, cap) } : m));
}

function context() {
  if (cached) return cached;

  const providers = createDefaultProviders(process.env);
  const models = withEffectiveContext(loadModelRegistry(modelRegistryPath()), localContextCap());

  cached = { providers, models };
  return cached;
}

export function getProviders(): Map<string, ProviderAdapter> {
  return context().providers;
}

export function getModels(): ModelInfo[] {
  return context().models;
}

export function getProviderFor(model: ModelInfo): ProviderAdapter {
  const adapter = getProviders().get(model.provider);
  if (!adapter) throw new Error(`No adapter registered for provider "${model.provider}"`);
  return adapter;
}

// ---------------------------------------------------------------------------
// Live Ollama availability
//
// "Configured" (a key exists / an endpoint is set) is not the same as
// "actually able to answer": Ollama may not be installed, not running, or
// running without the specific model pulled. Routing a request to a model
// that cannot run just produces an opaque fetch error, so availability for
// local models is probed live (with a short TTL cache — installing Ollama
// or pulling a model becomes visible without restarting the app).
// ---------------------------------------------------------------------------

export interface OllamaStatus {
  reachable: boolean;
  /** Model tags reported by the local Ollama daemon, both raw and with ':latest' stripped. */
  pulled: Set<string>;
}

let ollamaCache: { status: OllamaStatus; checkedAt: number } | undefined;
const OLLAMA_STATUS_TTL_MS = 30_000;

export async function getOllamaStatus(): Promise<OllamaStatus> {
  if (ollamaCache && Date.now() - ollamaCache.checkedAt < OLLAMA_STATUS_TTL_MS) {
    return ollamaCache.status;
  }

  const base = (process.env.OLLAMA_BASE_URL ?? 'http://localhost:11434').replace(/\/$/, '');
  let status: OllamaStatus = { reachable: false, pulled: new Set() };
  try {
    const res = await fetch(`${base}/api/tags`, { signal: AbortSignal.timeout(2000) });
    if (res.ok) {
      const body = (await res.json()) as { models?: Array<{ name: string }> };
      const names = (body.models ?? []).flatMap((m) =>
        m.name.endsWith(':latest') ? [m.name, m.name.slice(0, -':latest'.length)] : [m.name],
      );
      status = { reachable: true, pulled: new Set(names) };
    }
  } catch {
    // Unreachable — a completely normal state (Ollama not installed / not running).
  }

  ollamaCache = { status, checkedAt: Date.now() };
  return status;
}

/** Availability predicate combining static key configuration (cloud) with the live Ollama probe (local). */
export function isAvailableWith(status: OllamaStatus): (model: ModelInfo) => boolean {
  const configured = buildIsAvailable(getProviders());
  const localOnly = isLocalOnly();
  return (model) => {
    if (model.provider === 'ollama') return status.reachable && status.pulled.has(model.id);
    if (localOnly && !model.local) return false;
    return configured(model);
  };
}

/** Router built against what can actually answer right now. */
export async function getRouter(): Promise<Router> {
  const status = await getOllamaStatus();
  return new Router(getModels(), { isAvailable: isAvailableWith(status) });
}

/**
 * The cheapest genuinely-available model, used for low-stakes internal work
 * like summarization. Local models are always preferred. A hosted model is
 * only considered when `allowCloud` is true — i.e. when the conversation
 * being processed was itself answered by a hosted model — so background
 * work never sends locally-answered conversations to the cloud.
 */
export async function cheapestAvailableModel(options: { allowCloud?: boolean } = {}): Promise<ModelInfo | undefined> {
  const isAvailable = isAvailableWith(await getOllamaStatus());
  const byCost = (a: ModelInfo, b: ModelInfo) => a.costPerMTokIn + a.costPerMTokOut - (b.costPerMTokIn + b.costPerMTokOut);
  const available = getModels().filter(isAvailable);
  const local = available.filter((m) => m.local).sort(byCost)[0];
  if (local) return local;
  return options.allowCloud ? available.filter((m) => !m.local).sort(byCost)[0] : undefined;
}
