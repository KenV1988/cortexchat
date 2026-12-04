import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));

const TOKEN = 'a'.repeat(48);
const desktopEnv = (extra: Record<string, string> = {}) => ({ CORTEXCHAT_SECRET_STORE: 'os-keystore', CORTEXCHAT_DESKTOP_TOKEN: TOKEN, ...extra }) as unknown as NodeJS.ProcessEnv;

describe('secrets: only whether a key is set, never the key', () => {
  afterEach(() => vi.resetModules());

  it('reports names as set or not and never includes a value', async () => {
    const { secretStatus } = await import('../secrets');
    const status = secretStatus({ OPENAI_API_KEY: 'sk-live-value-123456', BRAVE_SEARCH_API_KEY: '  ' } as unknown as NodeJS.ProcessEnv);
    expect(status.storage).toBe('env-file');
    expect(status.canChange).toBe(false);
    expect(status.set.OPENAI_API_KEY).toBe(true);
    expect(status.set.BRAVE_SEARCH_API_KEY).toBe(false);
    expect(JSON.stringify(status)).not.toContain('sk-live-value');
  });

  it('refuses to set a key in a plain server installation', async () => {
    const { applySecret } = await import('../secrets');
    const env = {} as NodeJS.ProcessEnv;
    expect(() => applySecret('OPENAI_API_KEY', 'sk-x', TOKEN, env)).toThrow(/\.env/);
    expect(env.OPENAI_API_KEY).toBeUndefined();
  });

  it('refuses a caller without the desktop token, a wrong one, or a short configured one', async () => {
    const { applySecret, secretStorage } = await import('../secrets');
    const env = desktopEnv();
    expect(() => applySecret('OPENAI_API_KEY', 'sk-x', null, env)).toThrow(/desktop application/);
    expect(() => applySecret('OPENAI_API_KEY', 'sk-x', 'b'.repeat(48), env)).toThrow(/desktop application/);
    expect(env.OPENAI_API_KEY).toBeUndefined();
    expect(secretStorage({ CORTEXCHAT_SECRET_STORE: 'os-keystore', CORTEXCHAT_DESKTOP_TOKEN: 'short' } as unknown as NodeJS.ProcessEnv)).toBe('env-file');
  });

  it('applies and removes a provider key at once with the token; the password waits for a restart', async () => {
    const { applySecret, secretStatus } = await import('../secrets');
    const env = desktopEnv();
    expect(applySecret('OPENAI_API_KEY', 'sk-new', TOKEN, env)).toEqual({ applied: 'now' });
    expect(env.OPENAI_API_KEY).toBe('sk-new');
    expect(secretStatus(env).set.OPENAI_API_KEY).toBe(true);
    expect(applySecret('OPENAI_API_KEY', null, TOKEN, env)).toEqual({ applied: 'now' });
    expect(env.OPENAI_API_KEY).toBeUndefined();
    expect(applySecret('CORTEXCHAT_ACCESS_PASSWORD', 'a-long-password-here', TOKEN, env)).toEqual({ applied: 'next-start' });
    expect(env.CORTEXCHAT_ACCESS_PASSWORD).toBeUndefined();
  });

  it('the route validates the name and the value and never echoes the value', async () => {
    const saved = { ...process.env };
    Object.assign(process.env, desktopEnv());
    try {
      const { POST, GET } = await import('../../../app/api/secrets/route');
      const call = (body: unknown, token?: string) =>
        POST(new Request('http://localhost/api/secrets', { method: 'POST', headers: { 'content-type': 'application/json', ...(token ? { 'x-cortexchat-desktop': token } : {}) }, body: JSON.stringify(body) }));
      expect((await call({ name: 'PATH', value: 'x' }, TOKEN)).status).toBe(400);
      expect((await call({ name: 'OPENAI_API_KEY', value: 'two\nlines' }, TOKEN)).status).toBe(400);
      expect((await call({ name: 'OPENAI_API_KEY', value: 'sk-secret-route-value' })).status).toBe(403);
      const ok = await call({ name: 'OPENAI_API_KEY', value: 'sk-secret-route-value' }, TOKEN);
      expect(ok.status).toBe(200);
      const text = await ok.text();
      expect(text).not.toContain('sk-secret-route-value');
      expect(JSON.parse(text).status.set.OPENAI_API_KEY).toBe(true);
      expect(await (await GET()).text()).not.toContain('sk-secret-route-value');
    } finally {
      process.env = saved;
    }
  });
});
