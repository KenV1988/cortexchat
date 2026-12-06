import { INTELLIGENCE_MODES, type IntelligenceMode } from '@cortexchat/core';
import { defaultResourceLimits, type HardwareInfo, type ResourceLimits } from '@cortexchat/system';
import { z } from 'zod';

/**
 * Settings the user changes while the app runs. Stored as one JSON value in
 * the `settings` table. Secrets are not settings: API keys stay in `.env`.
 *
 * `null` means "decide automatically from the hardware".
 */
const limitsSchema = z
  .object({
    reserveRamMb: z.number().int().min(512).max(262_144).nullable().default(null),
    gpuReserveMb: z.number().int().min(0).max(65_536).nullable().default(null),
    maxThreads: z.number().int().min(1).max(256).nullable().default(null),
    maxConcurrentInference: z.number().int().min(1).max(4).nullable().default(null),
    /** 0 unloads a model right after each reply. */
    idleUnloadMinutes: z.number().int().min(0).max(1440).nullable().default(null),
    maxContextTokens: z.number().int().min(2048).max(131_072).nullable().default(null),
  })
  .strict();

const overrideSchema = z
  .object({
    /** Context window to use for this model instead of the automatic choice. */
    contextWindow: z.number().int().min(1024).max(1_048_576).optional(),
    /** Never route to this model. */
    disabled: z.boolean().optional(),
    /**
     * A cloud-backed model listed by the local runtime (an Ollama "cloud"
     * model) may be used. Off unless the user switches it on: such a model
     * sends the conversation to someone else's servers.
     */
    allowCloud: z.boolean().optional(),
  })
  .strict();

/**
 * How long-term memory behaves. `mode` is the app-wide default; a
 * conversation can be stricter (temporary, "do not remember", its own mode).
 */
const memorySchema = z
  .object({
    /** normal: recall and learn. read_only: recall, store nothing new. disabled: neither. */
    mode: z.enum(['normal', 'read_only', 'disabled']).default('normal'),
    /** Learn from conversations in the background. Off: only what the user saves explicitly is stored. */
    autoExtract: z.boolean().default(true),
    /** Most tokens of a prompt that stored memory may use. */
    tokenBudget: z.number().int().min(100).max(8000).default(1200),
    /** Sensitive personal details found automatically: ask first, never store, or store. */
    sensitive: z.enum(['ask', 'never', 'store']).default('ask'),
    /** Archive short-lived, unconfirmed, unused memories after this many days. 0: never. Archiving is reversible. */
    archiveUnusedAfterDays: z.number().int().min(0).max(3650).default(0),
    /** Quote matching original messages from earlier conversations when a request refers back to them. */
    recallMessages: z.boolean().default(true),
  })
  .strict();

export type MemorySettings = z.infer<typeof memorySchema>;

/**
 * When a program an agent starts must run isolated.
 * auto: when the task read outside content or offline mode is on.
 * always: every program. approval_only: never required — the approval is the only control.
 */
const agentsSchema = z
  .object({
    isolationPolicy: z.enum(['auto', 'always', 'approval_only']).default('auto'),
  })
  .strict();

/**
 * A relay address this version may use: plain ws:// on a loopback address only. Phase 8A is
 * developed and tested on this computer; a hosted relay (wss://) is not enabled yet.
 */
export const LOOPBACK_RELAY_URL = /^ws:\/\/(127\.0\.0\.1|\[::1\]):([1-9][0-9]{0,4})$/;

/**
 * Remote access (Phase 8A). Off by default; switched only through /api/remote, never by the
 * general settings patch. Private Offline mode and CORTEXCHAT_LOCAL_ONLY switch it off whatever
 * is stored here.
 */
const remoteAccessSchema = z
  .object({
    enabled: z.boolean().default(false),
    relayUrl: z.string().regex(LOOPBACK_RELAY_URL).default('ws://127.0.0.1:8790'),
  })
  .strict();

export type RemoteAccessSettings = z.infer<typeof remoteAccessSchema>;

export const settingsSchema = z
  .object({
    mode: z.enum(INTELLIGENCE_MODES as unknown as [IntelligenceMode, ...IntelligenceMode[]]).default('auto'),
    /** Model (`provider:id`) used for every reply instead of automatic routing. */
    defaultModel: z.string().min(1).max(200).nullable().default(null),
    /** Context window local models aim for. */
    contextTarget: z.number().int().min(2048).max(131_072).nullable().default(null),
    limits: limitsSchema.prefault({}),
    backgroundPaused: z.boolean().default(false),
    setupCompleted: z.boolean().default(false),
    /**
     * Language of the assistant's replies, independent of the interface language.
     * auto: the user's language (an established conversation keeps its language
     * over short or unclear messages). et/en: always that language unless the
     * user asks for another one in the conversation.
     */
    replyLanguage: z.enum(['auto', 'et', 'en']).default('auto'),
    modelOverrides: z.record(z.string().min(1).max(200), overrideSchema).default({}),
    memory: memorySchema.prefault({}),
    agents: agentsSchema.prefault({}),
    remoteAccess: remoteAccessSchema.prefault({}),
  })
  .strict();

export type AppSettings = z.infer<typeof settingsSchema>;

/** A partial update: any subset of the settings; `limits` is merged field by field. */
export const settingsPatchSchema = z
  .object({
    mode: settingsSchema.shape.mode.unwrap().optional(),
    defaultModel: z.string().min(1).max(200).nullable().optional(),
    contextTarget: z.number().int().min(2048).max(131_072).nullable().optional(),
    limits: limitsSchema.partial().optional(),
    backgroundPaused: z.boolean().optional(),
    setupCompleted: z.boolean().optional(),
    replyLanguage: z.enum(['auto', 'et', 'en']).optional(),
    modelOverrides: z.record(z.string().min(1).max(200), overrideSchema.nullable()).optional(),
    memory: memorySchema.partial().optional(),
    agents: agentsSchema.partial().optional(),
  })
  .strict();

export type SettingsPatch = z.infer<typeof settingsPatchSchema>;

export const DEFAULT_SETTINGS: AppSettings = settingsSchema.parse({});

/** Stored settings, or the defaults when nothing valid is stored. A corrupt value never stops the app. */
export function parseSettings(raw: unknown): AppSettings {
  const result = settingsSchema.safeParse(raw ?? {});
  return result.success ? result.data : DEFAULT_SETTINGS;
}

export function applySettingsPatch(current: AppSettings, patch: SettingsPatch): AppSettings {
  const overrides = { ...current.modelOverrides };
  for (const [key, value] of Object.entries(patch.modelOverrides ?? {})) {
    if (value === null || Object.keys(value).length === 0) delete overrides[key];
    else overrides[key] = value;
  }
  return settingsSchema.parse({
    ...current,
    ...Object.fromEntries(Object.entries(patch).filter(([key, value]) => value !== undefined && key !== 'limits' && key !== 'modelOverrides' && key !== 'memory' && key !== 'agents' && key !== 'remoteAccess')),
    limits: { ...current.limits, ...Object.fromEntries(Object.entries(patch.limits ?? {}).filter(([, v]) => v !== undefined)) },
    modelOverrides: overrides,
    memory: { ...current.memory, ...Object.fromEntries(Object.entries(patch.memory ?? {}).filter(([, v]) => v !== undefined)) },
    agents: { ...current.agents, ...Object.fromEntries(Object.entries(patch.agents ?? {}).filter(([, v]) => v !== undefined)) },
    // Changed only by /api/remote (applyRemoteAccessPatch); the general settings patch cannot reach it.
    remoteAccess: current.remoteAccess,
  });
}

/** The one way remote-access settings change. */
export function applyRemoteAccessPatch(current: AppSettings, patch: Partial<RemoteAccessSettings>): AppSettings {
  return settingsSchema.parse({ ...current, remoteAccess: { ...current.remoteAccess, ...Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined)) } });
}

/** The limits in force: the user's values where set, otherwise defaults derived from this machine. */
export function effectiveLimits(settings: AppSettings, hw: Pick<HardwareInfo, 'memory' | 'cpu'>): ResourceLimits {
  const defaults = defaultResourceLimits(hw);
  const l = settings.limits;
  return {
    // The reserve can never exceed 80% of RAM: a typo must not make every model "too large".
    reserveRamMb: Math.min(l.reserveRamMb ?? defaults.reserveRamMb, Math.round(hw.memory.totalMb * 0.8)),
    gpuReserveMb: l.gpuReserveMb ?? defaults.gpuReserveMb,
    maxThreads: l.maxThreads !== null ? Math.min(l.maxThreads, hw.cpu.logicalCores) : defaults.maxThreads,
    maxConcurrentInference: l.maxConcurrentInference ?? defaults.maxConcurrentInference,
    idleUnloadMinutes: l.idleUnloadMinutes ?? defaults.idleUnloadMinutes,
    maxContextTokens: l.maxContextTokens,
  };
}
