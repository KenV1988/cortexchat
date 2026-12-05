import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { closeProcessDatabase, resetProcessState } from '../processState';

vi.mock('server-only', () => ({}));

// The switch behind the tray's "Pause background processing".
describe('background processing switch', () => {
  let dir: string;
  const saved = { ...process.env };

  beforeAll(() => {
    dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'cortexchat-background-')));
    mkdirSync(path.join(dir, 'data'));
    process.env.DATABASE_PATH = path.join(dir, 'data', 'a.sqlite');
    process.env.DB_MIGRATIONS_DIR = path.resolve(__dirname, '../../../../../packages/db/drizzle');
    process.env.OLLAMA_BASE_URL = 'http://127.0.0.1:9';
    resetProcessState();
    vi.stubGlobal('fetch', async () => {
      throw new TypeError('fetch failed');
    });
  });
  afterAll(() => {
    vi.unstubAllGlobals();
    closeProcessDatabase();
    resetProcessState();
    process.env = saved;
    if (existsSync(dir)) rmSync(dir, { recursive: true, force: true });
  });

  const post = async (body: unknown) => {
    const { POST } = await import('../../../app/api/system/background/route');
    return POST(new Request('http://localhost/api/system/background', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }));
  };

  it('is off by default, can be paused and resumed, and is the same setting the app uses', async () => {
    const { GET } = await import('../../../app/api/system/background/route');
    const { getSettings } = await import('../runtime');
    expect((await (await GET()).json()).paused).toBe(false);
    const paused = await post({ paused: true });
    expect(paused.status).toBe(200);
    expect((await paused.json()).paused).toBe(true);
    expect(getSettings().backgroundPaused).toBe(true);
    expect((await (await post({ paused: false })).json()).paused).toBe(false);
    expect(getSettings().backgroundPaused).toBe(false);
  });

  it('rejects anything but a boolean', async () => {
    expect((await post({ paused: 'yes' })).status).toBe(400);
    expect((await post({ paused: true, extra: 1 })).status).toBe(400);
  });
});
