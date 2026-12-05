import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { closeProcessDatabase, resetProcessState } from '../processState';

// Private Offline mode is a promise that nothing leaves the computer. It
// must hold in every part of the server, from the first moment after a
// restart, not only in the code path that happened to load the settings.
describe('Private Offline mode is process-wide', () => {
  let dir: string;
  const saved = { ...process.env };

  beforeAll(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'cortexchat-privacy-'));
    process.env.DATABASE_PATH = path.join(dir, 'p.sqlite');
    process.env.DB_MIGRATIONS_DIR = path.resolve(__dirname, '../../../../../packages/db/drizzle');
    delete process.env.CORTEXCHAT_LOCAL_ONLY;
  });
  afterAll(() => {
    closeProcessDatabase();
    resetProcessState();
    process.env = saved;
    if (existsSync(dir)) rmSync(dir, { recursive: true, force: true });
  });
  beforeEach(() => {
    vi.resetModules();
  });

  it('is off by default and on as soon as the mode is saved', async () => {
    const { isLocalOnly } = await import('../providers');
    const { updateSettings } = await import('../runtime');
    expect(isLocalOnly()).toBe(false);
    updateSettings({ mode: 'private' });
    expect(isLocalOnly()).toBe(true);
  });

  it('is seen by a second copy of the modules in the same process', async () => {
    // vi.resetModules() above gave this test fresh module instances, as a separately compiled route gets.
    const { isLocalOnly } = await import('../providers');
    expect(isLocalOnly()).toBe(true);
  });

  it('is still on after a restart, before anything else has read the settings', async () => {
    resetProcessState(); // a new process: nothing cached, only the database remains
    const { isLocalOnly } = await import('../providers');
    expect(isLocalOnly()).toBe(true);
  });

  it('shares one inference queue between copies of the modules', async () => {
    const first = (await import('../runtime')).getScheduler();
    vi.resetModules();
    const second = (await import('../runtime')).getScheduler();
    expect(second).toBe(first);
  });

  it('switching back to another mode lifts it; the environment switch cannot be lifted from the app', async () => {
    const { isLocalOnly } = await import('../providers');
    const { updateSettings } = await import('../runtime');
    updateSettings({ mode: 'auto' });
    expect(isLocalOnly()).toBe(false);
    process.env.CORTEXCHAT_LOCAL_ONLY = 'true';
    expect(isLocalOnly()).toBe(true);
    delete process.env.CORTEXCHAT_LOCAL_ONLY;
  });

  it('fails closed: if the stored mode cannot be read, hosted models stay off', async () => {
    const { isLocalOnly, registerPrivateModeSource } = await import('../providers');
    registerPrivateModeSource(() => {
      throw new Error('database is locked');
    });
    expect(isLocalOnly()).toBe(true);
  });
});
