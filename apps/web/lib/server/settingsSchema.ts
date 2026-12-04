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
    modelOverrides: z.record(z.string().min(1).max(200), overrideSchema).default({}),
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
    modelOverrides: z.record(z.string().min(1).max(200), overrideSchema.nullable()).optional(),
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
    ...Object.fromEntries(Object.entries(patch).filter(([key, value]) => value !== undefined && key !== 'limits' && key !== 'modelOverrides')),
    limits: { ...current.limits, ...Object.fromEntries(Object.entries(patch.limits ?? {}).filter(([, v]) => v !== undefined)) },
    modelOverrides: overrides,
  });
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
