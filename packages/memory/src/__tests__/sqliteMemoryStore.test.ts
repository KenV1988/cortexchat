import { fileURLToPath } from 'node:url';
import { existsSync, rmSync } from 'node:fs';
import { createDb } from '@cortexchat/db';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SqliteMemoryStore } from '../sqliteMemoryStore.js';

const TEST_DB_PATH = './data/__memory_test__.sqlite';

describe('SqliteMemoryStore', () => {
  let ctx: ReturnType<typeof createDb>;
  let store: SqliteMemoryStore;

  beforeEach(() => {
    ctx = createDb(TEST_DB_PATH);
    migrate(ctx.db, { migrationsFolder: fileURLToPath(new URL('../../../db/drizzle', import.meta.url)) });
    store = new SqliteMemoryStore(ctx.db);
  });

  afterEach(() => {
    ctx.sqlite.close();
    for (const suffix of ['', '-wal', '-shm']) {
      const p = TEST_DB_PATH + suffix;
      if (existsSync(p)) rmSync(p);
    }
  });

  it('round-trips an item without an embedding (degraded mode)', async () => {
    const now = Date.now();
    await store.upsert({ id: 'm1', kind: 'fact', content: 'user lives in Tallinn', createdAt: now, lastAccessedAt: now, score: 0.7 });
    const all = await store.all();
    expect(all).toHaveLength(1);
    expect(all[0]?.embedding).toBeUndefined();
  });

  it('finds items by keyword when no embedding is present', async () => {
    const now = Date.now();
    await store.upsert({ id: 'm1', kind: 'fact', content: 'user prefers dark mode', createdAt: now, lastAccessedAt: now, score: 0.7 });
    await store.upsert({ id: 'm2', kind: 'fact', content: 'user drinks coffee', createdAt: now, lastAccessedAt: now, score: 0.7 });

    const results = await store.searchByKeyword('dark mode', 10);
    expect(results[0]?.id).toBe('m1');
  });

  it('matches keywords inside a full natural-language question, ranked by hit count', async () => {
    const now = Date.now();
    await store.upsert({ id: 'editor', kind: 'preference', content: 'prefers the neovim editor with dark theme', createdAt: now, lastAccessedAt: now, score: 0.9 });
    await store.upsert({ id: 'coffee', kind: 'fact', content: 'drinks coffee every morning', createdAt: now, lastAccessedAt: now, score: 0.7 });

    const results = await store.searchByKeyword('do you remember which editor I prefer for coding?', 10);
    expect(results[0]?.id).toBe('editor');
    expect(results.map((r) => r.id)).not.toContain('coffee');
  });

  it('returns empty (not everything) for a query with only stopwords', async () => {
    const now = Date.now();
    await store.upsert({ id: 'm1', kind: 'fact', content: 'anything at all', createdAt: now, lastAccessedAt: now, score: 0.7 });
    const results = await store.searchByKeyword('what do you know', 10);
    expect(results).toHaveLength(0);
  });

  it('ranks semantic search results by cosine similarity', async () => {
    const now = Date.now();
    await store.upsert({ id: 'close', kind: 'fact', content: 'a', embedding: [1, 0, 0], createdAt: now, lastAccessedAt: now, score: 0.7 });
    await store.upsert({ id: 'far', kind: 'fact', content: 'b', embedding: [0, 1, 0], createdAt: now, lastAccessedAt: now, score: 0.7 });

    const results = await store.search([1, 0, 0], 2);
    expect(results[0]?.id).toBe('close');
    expect(results[1]?.id).toBe('far');
  });

  it('prunes items whose decayed score falls below the threshold', async () => {
    const longAgo = Date.now() - 400 * 24 * 60 * 60 * 1000; // well past several half-lives
    const now = Date.now();
    await store.upsert({ id: 'stale', kind: 'summary', content: 'old chat', createdAt: longAgo, lastAccessedAt: longAgo, score: 0.5 });
    await store.upsert({ id: 'fresh', kind: 'preference', content: 'likes dark mode', createdAt: now, lastAccessedAt: now, score: 0.9 });

    const removed = await store.prune(0.1);
    expect(removed).toBe(1);
    // Phase 3: unused information is archived, never deleted. It stops being
    // retrieved, stays inspectable and can be restored.
    expect(store.list({ statuses: ['current'] }).items.map((i) => i.id)).toEqual(['fresh']);
    expect(store.getRecord('stale')?.status).toBe('archived');
    expect((await store.retrieve({ text: 'old chat', limit: 5 })).map((i) => i.id)).not.toContain('stale');
    expect(store.restore('stale', 'user')?.status).toBe('current');
    expect(store.versions('stale').length).toBeGreaterThan(0);
  });

  it('never archives pinned, explicit or confirmed memories when pruning', async () => {
    const longAgo = Date.now() - 400 * 24 * 60 * 60 * 1000;
    await store.upsert({ id: 'explicit', kind: 'fact', content: 'the staging server is on port 8443', createdAt: longAgo, lastAccessedAt: longAgo, score: 0.2 });
    const inferred = store.create({ kind: 'fact', content: 'seems to like green', provenance: 'inferred', confirmation: 'unconfirmed', importance: 0.2, pinned: true, createdAt: longAgo });
    expect(await store.prune(0.1)).toBe(0);
    expect(store.getRecord('explicit')?.status).toBe('current');
    expect(store.getRecord(inferred.id)?.status).toBe('current');
  });

  it('upsert overwrites content and score for an existing id', async () => {
    const now = Date.now();
    await store.upsert({ id: 'm1', kind: 'fact', content: 'v1', createdAt: now, lastAccessedAt: now, score: 0.5 });
    await store.upsert({ id: 'm1', kind: 'fact', content: 'v2', createdAt: now, lastAccessedAt: now, score: 0.9 });

    const all = await store.all();
    expect(all).toHaveLength(1);
    expect(all[0]?.content).toBe('v2');
    expect(all[0]?.score).toBe(0.9);
  });
});
