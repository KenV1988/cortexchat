import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { conversations, createDb, messages } from '@cortexchat/db';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';

// fileURLToPath (not URL.pathname) so the path is valid on Windows too.
const MIGRATIONS = fileURLToPath(new URL('../../../db/drizzle', import.meta.url));

export interface TestDb {
  db: ReturnType<typeof createDb>['db'];
  close(): void;
}

/** A migrated SQLite database in its own temp directory. */
export function createTestDb(): TestDb {
  const dir = mkdtempSync(path.join(tmpdir(), 'cortexchat-memory-test-'));
  const ctx = createDb(path.join(dir, 'test.sqlite'));
  migrate(ctx.db, { migrationsFolder: MIGRATIONS });
  return {
    db: ctx.db,
    close() {
      ctx.sqlite.close();
      if (existsSync(dir)) rmSync(dir, { recursive: true, force: true });
    },
  };
}

/**
 * Inserts a conversation of alternating user/assistant messages totalling
 * roughly `tokens` (ASCII, ~4 chars per token). Each message carries its
 * index so tests can tell exactly which ones reached a prompt.
 */
export function seedConversation(
  db: ReturnType<typeof createDb>['db'],
  conversationId: string,
  tokens: number,
  tokensPerMessage = 250,
): Array<{ id: string; role: 'user' | 'assistant'; content: string; createdAt: number }> {
  db.insert(conversations).values({ id: conversationId, title: 'fixture', createdAt: 1, updatedAt: 1 }).run();
  const rows: Array<{ id: string; role: 'user' | 'assistant'; content: string; createdAt: number }> = [];
  const count = Math.ceil(tokens / tokensPerMessage);
  for (let i = 0; i < count; i++) {
    const tag = `[msg-${i}] `;
    rows.push({
      id: `${conversationId}-m${i}`,
      role: i % 2 === 0 ? 'user' : 'assistant',
      content: tag + 'lorem ipsum '.repeat(Math.ceil((tokensPerMessage * 4 - tag.length) / 12)).slice(0, tokensPerMessage * 4 - tag.length),
      createdAt: 1000 + i,
    });
  }
  // Insert in batches: SQLite limits the number of bound parameters per statement.
  for (let i = 0; i < rows.length; i += 100) {
    db.insert(messages)
      .values(rows.slice(i, i + 100).map((r) => ({ ...r, conversationId })))
      .run();
  }
  return rows;
}
