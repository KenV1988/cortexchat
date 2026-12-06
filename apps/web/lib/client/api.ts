import { readEvents } from './chatStream';

/** Shapes of the Phase 2 API responses, as the UI uses them. */

export type Mode = 'auto' | 'fast' | 'balanced' | 'deep' | 'coding' | 'private';

export const MODES: Array<{ id: Mode; label: string; hint: string }> = [
  { id: 'auto', label: 'Auto', hint: 'Picks a model for each message.' },
  { id: 'fast', label: 'Fast', hint: 'Smallest model that can do the job; shortest wait.' },
  { id: 'balanced', label: 'Balanced', hint: 'A mid-size model for everyday work.' },
  { id: 'deep', label: 'Deep Think', hint: 'Strongest model you have, more room to answer, and one check of the draft. Slower.' },
  { id: 'coding', label: 'Coding', hint: 'Prefers models that are good at code.' },
  { id: 'private', label: 'Private offline', hint: 'Only models running on this computer. Hosted models are switched off.' },
];

export interface Limits {
  reserveRamMb: number;
  gpuReserveMb: number;
  maxThreads: number;
  maxConcurrentInference: number;
  idleUnloadMinutes: number;
  maxContextTokens: number | null;
}

export interface GpuRow {
  vendor: string;
  name: string;
  integrated: boolean;
  dedicatedMemoryMb?: number;
  sharedMemoryMb?: number;
  sharedMemoryIsEstimate?: boolean;
  freeMemoryMb?: number;
  source: string;
}

export interface SystemInfo {
  hardware: {
    platform: string;
    osName: string;
    osVersion: string;
    arch: string;
    cpu: { vendor: string; model: string; physicalCores?: number; logicalCores: number };
    memory: { totalMb: number; availableMb: number };
    gpus: GpuRow[];
    acceleration: { kind: string; usableVramMb: number; certain: boolean; note: string };
    disk?: { freeMb: number; totalMb: number };
    ollamaBinaryVersion?: string;
    warnings: string[];
    detectedAt: string;
  };
  limits: Limits & { automatic: Record<string, boolean>; enforcement: Record<string, string> };
  resources: { availableMb: number; pressure: string; modelBudgetRamMb: number; modelBudgetVramMb: number; loadedRamMb: number; loadedVramMb: number; freeVramMb?: number };
  scheduler: { running: Array<{ priority: string; label?: string }>; queued: Record<string, number>; backgroundPaused: boolean; backgroundHeld: boolean; concurrency: number };
  runtimes: {
    ollama: { reachable: boolean; version?: string; installedModels: number; loadedModels: string[]; problem?: string };
    llamacpp: { configured: boolean; reachable?: boolean; models?: string[] };
  };
  privacy: { localOnly: boolean; source: 'environment' | 'private-mode' | null; hostedProvidersConfigured: string[] };
  mode: Mode;
  setupCompleted: boolean;
}

export interface ModelRow {
  key: string;
  id: string;
  provider: string;
  tier: string;
  local: boolean;
  hosted: boolean;
  installed: boolean;
  available: boolean;
  unavailableReason?: string;
  disabled: boolean;
  origin: string;
  capabilities: string[];
  features: string[];
  contextWindow: number;
  usableContextWindow?: number;
  maxContextWindow?: number;
  contextReason?: string;
  contextOverride?: number;
  parametersB?: number;
  quantization?: string;
  sizeBytes?: number;
  license?: string;
  source?: string;
  verifiedAt?: string;
  note?: string;
  fit?: { fit: 'ok' | 'tight' | 'no'; placement: string; requiredMb: number; headroomMb: number };
  footprint?: { totalMb: number; basis: 'measured' | 'estimated' };
  health: { healthy: boolean; consecutiveFailures: number; lastErrorKind?: string; lastError?: string; retryAt?: number };
  measured?: { tokensPerSecond?: number; ttftMs?: number; loadMs?: number; memoryMb?: number; vramMb?: number; calls: number };
  loaded?: { memoryMb: number; vramMb: number; contextWindow?: number };
}

export interface Recommendation {
  id: string;
  key: string;
  reason: string;
  sizeBytes?: number;
  fit: 'ok' | 'tight' | 'no';
  placement: string;
  /** A catalog estimate, not a measurement. */
  estimatedMemoryMb: number;
}

export interface ModelsInfo {
  models: ModelRow[];
  embeddingModels: Array<{ name: string; sizeBytes: number }>;
  embeddings: string;
  recommendations: Recommendation[];
  downloadSource: string;
  defaultModel: string | null;
}

export interface SettingsInfo {
  settings: {
    mode: Mode;
    defaultModel: string | null;
    contextTarget: number | null;
    limits: { [K in keyof Limits]: number | null };
    backgroundPaused: boolean;
    setupCompleted: boolean;
    replyLanguage: 'auto' | 'et' | 'en';
    modelOverrides: Record<string, { contextWindow?: number; disabled?: boolean; allowCloud?: boolean }>;
    memory: { mode: 'normal' | 'read_only' | 'disabled'; autoExtract: boolean; tokenBudget: number; sensitive: 'ask' | 'never' | 'store'; archiveUnusedAfterDays: number; recallMessages: boolean };
    agents: { isolationPolicy: 'auto' | 'always' | 'approval_only' };
  };
  effectiveLimits: Limits;
  localOnly: boolean;
  localOnlyByEnvironment: boolean;
}

export interface TestResult {
  ok: boolean;
  model: string;
  reply?: string;
  totalMs: number;
  ttftMs?: number;
  loadMs?: number;
  tokensPerSecond?: number;
  contextWindow?: number;
  memoryMb?: number;
  vramMb?: number;
  placement?: string;
  kind?: string;
  error?: string;
}

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    /** A stable identifier from the server (`{ error, code }`), when it sent one. */
    readonly code?: string,
  ) {
    super(message);
  }
}

async function errorText(res: Response, out?: { code?: string }): Promise<string> {
  try {
    const text = await res.text();
    try {
      const body = JSON.parse(text) as { error?: string; code?: string };
      if (out && typeof body.code === 'string') out.code = body.code;
      return body.error ?? text.slice(0, 400);
    } catch {
      // A page of HTML (a crashed route in development, a proxy's error page) is not a message for a person.
      return /^\s*<(!doctype|html)/i.test(text) ? '' : text.slice(0, 400);
    }
  } catch {
    return '';
  }
}

export async function api<T>(path: string, init?: { method?: string; body?: unknown; fetchImpl?: typeof fetch; signal?: AbortSignal }): Promise<T> {
  const doFetch = init?.fetchImpl ?? fetch;
  const res = await doFetch(path, {
    method: init?.method ?? 'GET',
    ...(init?.body !== undefined ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(init.body) } : {}),
    ...(init?.signal ? { signal: init.signal } : {}),
  });
  if (!res.ok) {
    const extra: { code?: string } = {};
    const message = (await errorText(res, extra)) || `Request failed (${res.status})`;
    throw new ApiError(message, res.status, extra.code);
  }
  return (await res.json()) as T;
}

export type PullEvent =
  | { type: 'start'; model: string; source: string; warnings: string[] }
  | { type: 'progress'; status: string; completedBytes: number; totalBytes: number; percent: number }
  | { type: 'done'; model: string }
  | { type: 'stopped' }
  | { type: 'error'; message: string };

export type PullOutcome = { kind: 'done' } | { kind: 'stopped' } | { kind: 'error'; message: string; status?: number };

/**
 * Downloads a model the user approved. Never throws; every ending is one
 * outcome. `confirm: true` is sent only from here, after the person clicked.
 */
export async function pullModel(options: {
  model: string;
  allowUncatalogued?: boolean;
  acknowledgeTooLarge?: boolean;
  signal: AbortSignal;
  onEvent: (event: PullEvent) => void;
  fetchImpl?: typeof fetch;
}): Promise<PullOutcome> {
  const doFetch = options.fetchImpl ?? fetch;
  try {
    const res = await doFetch('/api/models/pull', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: options.model,
        confirm: true,
        ...(options.allowUncatalogued ? { allowUncatalogued: true } : {}),
        ...(options.acknowledgeTooLarge ? { acknowledgeTooLarge: true } : {}),
      }),
      signal: options.signal,
    });
    if (!res.ok || !res.body) return { kind: 'error', message: (await errorText(res)) || `Request failed (${res.status})`, status: res.status };
    for await (const event of readEvents<PullEvent>(res.body)) {
      options.onEvent(event);
      if (event.type === 'done') return { kind: 'done' };
      if (event.type === 'stopped') return { kind: 'stopped' };
      if (event.type === 'error') return { kind: 'error', message: event.message };
    }
    return options.signal.aborted ? { kind: 'stopped' } : { kind: 'error', message: 'The download stopped before it finished. Start it again to resume.' };
  } catch (err) {
    if (options.signal.aborted) return { kind: 'stopped' };
    return { kind: 'error', message: `The download was interrupted (${err instanceof Error ? err.message : 'network error'}). Start it again to resume.` };
  }
}

export function formatGb(mb: number): string {
  return `${(mb / 1024).toFixed(mb >= 10240 ? 0 : 1)} GB`;
}

export function formatBytes(bytes: number): string {
  return bytes >= 1e9 ? `${(bytes / 1e9).toFixed(1)} GB` : `${Math.max(1, Math.round(bytes / 1e6))} MB`;
}
