import { fileURLToPath } from 'node:url';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createDb } from '../client.js';
import { ModelStatsStore, SettingsStore } from '../stores.js';

const MIGRATIONS = fileURLToPath(new URL('../../drizzle', import.meta.url));

describe('settings and model statistics', () => {
  let dir: string;
  let ctx: ReturnType<typeof createDb>;
  let now: number;

  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'cortexchat-stores-'));
    ctx = createDb(path.join(dir, 'db.sqlite'));
    migrate(ctx.db, { migrationsFolder: MIGRATIONS });
    now = 1000;
  });

  afterEach(() => {
    ctx.sqlite.close();
    if (existsSync(dir)) rmSync(dir, { recursive: true, force: true });
  });

  it('stores settings as JSON and overwrites in place', () => {
    const store = new SettingsStore(ctx.db, () => now);
    expect(store.get('app')).toBeUndefined();
    store.set('app', { mode: 'fast', limits: { reserveRamMb: 4096 } });
    store.set('app', { mode: 'deep' });
    expect(store.get('app')).toEqual({ mode: 'deep' });
    expect(ctx.sqlite.prepare('SELECT count(*) AS n FROM settings').get()).toEqual({ n: 1 });
  });

  it('a corrupt settings value reads as undefined instead of crashing the app', () => {
    ctx.sqlite.prepare("INSERT INTO settings (key, value, updated_at) VALUES ('app', '{not json', 1)").run();
    expect(new SettingsStore(ctx.db).get('app')).toBeUndefined();
  });

  it('averages measurements and ignores a zero load time (model already loaded)', () => {
    const stats = new ModelStatsStore(ctx.db, () => now);
    stats.recordSuccess('ollama:m', { tokensPerSecond: 10, ttftMs: 800, loadMs: 4000, tokenRatio: 1.2 });
    stats.recordSuccess('ollama:m', { tokensPerSecond: 20, loadMs: 0 });
    const row = stats.get('ollama:m');
    expect(row?.calls).toBe(2);
    expect(row?.tokensPerSecond).toBeCloseTo(13, 5);
    expect(row?.ttftMs).toBe(800);
    expect(row?.loadMs).toBe(4000);
    expect(row?.tokenRatio).toBe(1.2);
  });

  it('counts consecutive failures, and a success or a reset clears the streak but keeps history', () => {
    const stats = new ModelStatsStore(ctx.db, () => now);
    stats.recordFailure('ollama:big', 'out_of_memory', 'unable to load full model on GPU');
    stats.recordFailure('ollama:big', 'out_of_memory', 'x'.repeat(2000));
    let row = stats.get('ollama:big');
    expect(row).toMatchObject({ failures: 2, consecutiveFailures: 2, lastErrorKind: 'out_of_memory', lastFailureAt: 1000 });
    expect(row?.lastError?.length).toBe(500);
    stats.resetHealth('ollama:big');
    expect(stats.get('ollama:big')).toMatchObject({ failures: 2, consecutiveFailures: 0 });
    stats.recordFailure('ollama:big', 'server', 'crash');
    stats.recordSuccess('ollama:big');
    row = stats.get('ollama:big');
    expect(row).toMatchObject({ failures: 3, consecutiveFailures: 0, calls: 4 });
  });

  it('records the measured footprint separately from call statistics', () => {
    const stats = new ModelStatsStore(ctx.db, () => now);
    stats.recordSuccess('ollama:m', { tokensPerSecond: 10 });
    stats.recordFootprint('ollama:m', { memoryMb: 6200, vramMb: 0, contextTokens: 8192 });
    expect(stats.get('ollama:m')).toMatchObject({ memoryMb: 6200, vramMb: 0, memoryContextTokens: 8192, tokensPerSecond: 10 });
    expect(stats.all()).toHaveLength(1);
  });
});
