import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import { afterEach, describe, expect, it } from 'vitest';
import { createDb } from '../client.js';
import { conversations, memoryItems, messages } from '../schema.js';

const MIGRATIONS = new URL('../../drizzle', import.meta.url).pathname;

/** A copy of the migrations folder containing only the first `count` migrations. */
function migrationsUpTo(count: number): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'cortexchat-migrations-'));
  cpSync(MIGRATIONS, dir, { recursive: true });
  const journalPath = path.join(dir, 'meta', '_journal.json');
  const journal = JSON.parse(readFileSync(journalPath, 'utf-8')) as { entries: unknown[] };
  journal.entries = journal.entries.slice(0, count);
  writeFileSync(journalPath, JSON.stringify(journal));
  return dir;
}

describe('schema migrations', () => {
  const dbDir = mkdtempSync(path.join(tmpdir(), 'cortexchat-db-'));
  const dbPath = path.join(dbDir, 'upgrade.sqlite');
  const cleanup: string[] = [dbDir];

  afterEach(() => {
    for (const dir of cleanup) if (existsSync(dir)) rmSync(dir, { recursive: true, force: true });
  });

  it('upgrades a database created by the previous version without losing any existing data', async () => {
    // 1. A database exactly as the previous release left it, with real rows.
    const v1Migrations = migrationsUpTo(1);
    cleanup.push(v1Migrations);
    const old = createDb(dbPath);
    migrate(old.db, { migrationsFolder: v1Migrations });
    old.sqlite.exec(`
      INSERT INTO conversations (id, title, pinned, created_at, updated_at) VALUES ('c1', 'Old chat', 1, 100, 200);
      INSERT INTO messages (id, conversation_id, role, content, model, provider, category, tier, escalated, created_at)
        VALUES ('m1', 'c1', 'user', 'tere', NULL, NULL, NULL, NULL, NULL, 100),
               ('m2', 'c1', 'assistant', 'Tere! Kuidas saan aidata?', 'qwen2.5:0.5b', 'ollama', 'greeting', 'tiny_local', 0, 101);
      INSERT INTO memory_items (id, kind, content, embedding, created_at, last_accessed_at, score, conversation_id)
        VALUES ('mem1', 'preference', 'prefers Estonian', '[0.1,0.2,0.3]', 100, 100, 0.9, NULL),
               ('summary:c1', 'summary', 'An old summary', NULL, 100, 100, 0.5, 'c1');
    `);
    old.sqlite.close();

    // 2. The current version opens it.
    const current = createDb(dbPath);
    migrate(current.db, { migrationsFolder: MIGRATIONS });

    expect(await current.db.select().from(conversations)).toEqual([
      { id: 'c1', title: 'Old chat', folderId: null, pinned: true, createdAt: 100, updatedAt: 200 },
    ]);

    const msgs = await current.db.select().from(messages);
    expect(msgs.map((m) => [m.id, m.content, m.model, m.status])).toEqual([
      ['m1', 'tere', null, null],
      ['m2', 'Tere! Kuidas saan aidata?', 'qwen2.5:0.5b', null],
    ]);

    const mems = await current.db.select().from(memoryItems);
    expect(mems).toHaveLength(2);
    const mem1 = mems.find((m) => m.id === 'mem1');
    expect(mem1).toMatchObject({ content: 'prefers Estonian', embedding: '[0.1,0.2,0.3]', embeddingModel: null, embeddingAttempts: 0, score: 0.9 });

    // 3. New tables exist and are empty.
    const tables = current.sqlite.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as Array<{ name: string }>;
    expect(tables.map((t) => t.name)).toEqual(expect.arrayContaining(['conversation_summaries', 'jobs']));
    current.sqlite.close();
  });
});
