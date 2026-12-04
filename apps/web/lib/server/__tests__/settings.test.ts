import { describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS, applySettingsPatch, effectiveLimits, parseSettings, settingsPatchSchema } from '../settingsSchema';

const hw = { memory: { totalMb: 16384, availableMb: 9000 }, cpu: { vendor: 'x', model: 'x', logicalCores: 12, physicalCores: 6 } };

describe('settings', () => {
  it('has safe defaults: automatic mode, automatic limits, nothing disabled', () => {
    expect(parseSettings(undefined)).toEqual(DEFAULT_SETTINGS);
    expect(DEFAULT_SETTINGS).toMatchObject({ mode: 'auto', defaultModel: null, backgroundPaused: false, setupCompleted: false, modelOverrides: {} });
    expect(Object.values(DEFAULT_SETTINGS.limits).every((v) => v === null)).toBe(true);
  });

  it('falls back to defaults for a corrupt stored value instead of failing', () => {
    expect(parseSettings({ mode: 'turbo' })).toEqual(DEFAULT_SETTINGS);
    expect(parseSettings('garbage')).toEqual(DEFAULT_SETTINGS);
    expect(parseSettings({ limits: { reserveRamMb: -5 } })).toEqual(DEFAULT_SETTINGS);
  });

  it('merges a partial update field by field', () => {
    let s = applySettingsPatch(DEFAULT_SETTINGS, { mode: 'deep', limits: { reserveRamMb: 6000 } });
    s = applySettingsPatch(s, { limits: { maxThreads: 4 }, modelOverrides: { 'ollama:a': { contextWindow: 4096 } } });
    expect(s.mode).toBe('deep');
    expect(s.limits).toMatchObject({ reserveRamMb: 6000, maxThreads: 4, idleUnloadMinutes: null });
    s = applySettingsPatch(s, { limits: { reserveRamMb: null }, modelOverrides: { 'ollama:a': null, 'ollama:b': { disabled: true } } });
    expect(s.limits.reserveRamMb).toBeNull();
    expect(s.modelOverrides).toEqual({ 'ollama:b': { disabled: true } });
  });

  it('rejects unknown fields, out-of-range values and anything that looks like a secret store', () => {
    expect(settingsPatchSchema.safeParse({ apiKey: 'sk-123' }).success).toBe(false);
    expect(settingsPatchSchema.safeParse({ limits: { maxConcurrentInference: 50 } }).success).toBe(false);
    expect(settingsPatchSchema.safeParse({ limits: { reserveRamMb: 100 } }).success).toBe(false);
    expect(settingsPatchSchema.safeParse({ contextTarget: 500 }).success).toBe(false);
    expect(settingsPatchSchema.safeParse({ mode: 'private' }).success).toBe(true);
  });

  it('uses hardware-derived limits until the user sets their own, and keeps them sane', () => {
    expect(effectiveLimits(DEFAULT_SETTINGS, hw)).toMatchObject({ reserveRamMb: 3277, maxThreads: 4, maxConcurrentInference: 1, idleUnloadMinutes: 5, maxContextTokens: null });
    const custom = applySettingsPatch(DEFAULT_SETTINGS, { limits: { reserveRamMb: 200_000, maxThreads: 64, idleUnloadMinutes: 0, maxContextTokens: 4096 } });
    const limits = effectiveLimits(custom, hw);
    // A reserve larger than the machine is capped, so a typo cannot disable every model.
    expect(limits.reserveRamMb).toBe(Math.round(16384 * 0.8));
    expect(limits.maxThreads).toBe(12);
    expect(limits.idleUnloadMinutes).toBe(0);
    expect(limits.maxContextTokens).toBe(4096);
  });
});

describe('agent isolation policy setting', () => {
  it('defaults to automatic and is changed by a partial update without touching the rest', () => {
    expect(DEFAULT_SETTINGS.agents.isolationPolicy).toBe('auto');
    const patch = settingsPatchSchema.parse({ agents: { isolationPolicy: 'always' } });
    const next = applySettingsPatch({ ...DEFAULT_SETTINGS, mode: 'coding' }, patch);
    expect(next.agents.isolationPolicy).toBe('always');
    expect(next.mode).toBe('coding');
    expect(next.memory).toEqual(DEFAULT_SETTINGS.memory);
  });

  it('refuses an unknown policy and settings stored before the field existed still load', () => {
    expect(settingsPatchSchema.safeParse({ agents: { isolationPolicy: 'never' } }).success).toBe(false);
    const { agents: _agents, ...older } = DEFAULT_SETTINGS;
    expect(parseSettings(older).agents.isolationPolicy).toBe('auto');
  });
});
