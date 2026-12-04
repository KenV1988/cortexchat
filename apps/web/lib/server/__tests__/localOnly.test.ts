import path from 'node:path';
import { NoCapableModelError, Router } from '@cortexchat/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

// A machine that has cloud keys configured but is switched to local-only.
const saved = { ...process.env };
beforeAll(() => {
  process.env.MODEL_REGISTRY_PATH = path.resolve(__dirname, '../../../../../config/models.yaml');
  process.env.OPENROUTER_API_KEY = 'sk-or-test';
  process.env.OPENAI_API_KEY = 'sk-test';
  process.env.ANTHROPIC_API_KEY = 'sk-ant-test';
  process.env.CORTEXCHAT_LOCAL_ONLY = 'true';
  delete process.env.OLLAMA_NUM_CTX;
});
afterAll(() => {
  process.env = saved;
});

describe('local-only mode', () => {
  it('makes every hosted model unavailable even though API keys are configured', async () => {
    const { getModels, isAvailableWith, isLocalOnly } = await import('../providers');
    expect(isLocalOnly()).toBe(true);
    const available = getModels().filter(isAvailableWith({ reachable: true, pulled: new Set(['qwen2.5:0.5b']) }));
    expect(available.map((m) => m.id)).toEqual(['qwen2.5:0.5b']);
  });

  it('fails loudly instead of falling back to the cloud when Ollama is down', async () => {
    const { getModels, isAvailableWith } = await import('../providers');
    const router = new Router(getModels(), { isAvailable: isAvailableWith({ reachable: false, pulled: new Set() }) });
    expect(() => router.route([{ role: 'user', content: 'hello!' }])).toThrow(NoCapableModelError);
  });
});

describe('hardware-aware local context window', () => {
  const GB = 1024 ** 3;

  it('scales with installed memory and can be overridden', async () => {
    const { localContextCap: cap } = await import('../providers');
    const localContextCap = (bytes: number, env: Record<string, string>) => cap(bytes, env as NodeJS.ProcessEnv);
    expect(localContextCap(8 * GB, {})).toBe(4096);
    expect(localContextCap(16 * GB, {})).toBe(8192);
    expect(localContextCap(32 * GB, {})).toBe(16384);
    expect(localContextCap(64 * GB, {})).toBe(32768);
    expect(localContextCap(8 * GB, { OLLAMA_NUM_CTX: '12000' })).toBe(12000);
    expect(localContextCap(8 * GB, { OLLAMA_NUM_CTX: 'banana' })).toBe(4096);
    expect(localContextCap(8 * GB, { OLLAMA_NUM_CTX: '100' })).toBe(4096); // too small to be usable: ignored
  });

  it('caps local models only, never above what the model supports', async () => {
    const { getModels, withEffectiveContext } = await import('../providers');
    const capped = withEffectiveContext(getModels(), 4096);
    for (const model of capped) {
      if (model.local) expect(model.contextWindow).toBeLessThanOrEqual(4096);
    }
    const original = new Map(withEffectiveContext(getModels(), Number.MAX_SAFE_INTEGER).map((m) => [m.id, m.contextWindow]));
    for (const model of capped.filter((m) => !m.local)) expect(model.contextWindow).toBe(original.get(model.id));
  });
});
