import { fileURLToPath } from 'node:url';
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import { eq } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { createDb, type Db } from '../client.js';
import { activateMessageVersion, deactivateFromMessage, lastActiveMessageId, listAllConversationMessages, listConversationMessages, listMessageVersions } from '../queries.js';
import { conversationSummaries, conversations, messages } from '../schema.js';

const MIGRATIONS = fileURLToPath(new URL('../../drizzle', import.meta.url));
const dirs: string[] = [];
const opened: ReturnType<typeof createDb>['sqlite'][] = [];
afterAll(() => {
  // Windows cannot delete a folder while the database file in it is open.
  for (const sqlite of opened) if (sqlite.open) sqlite.close();
  for (const d of dirs) if (existsSync(d)) rmSync(d, { recursive: true, force: true });
});

function fresh(): { db: Db; sqlite: ReturnType<typeof createDb>['sqlite'] } {
  const dir = mkdtempSync(path.join(tmpdir(), 'cortexchat-versions-'));
  dirs.push(dir);
  const result = createDb(path.join(dir, 'v.sqlite'));
  opened.push(result.sqlite);
  migrate(result.db, { migrationsFolder: MIGRATIONS });
  return result;
}

describe('message versions and the active path', () => {
  let db: Db;
  let at = 1000;
  const add = (id: string, role: 'user' | 'assistant', parentId: string | null, content = id) => {
    db.insert(messages).values({ id, conversationId: 'c', role, content, createdAt: at++, parentId }).run();
  };
  const path_ = () => listConversationMessages(db, 'c').map((m) => m.id);

  beforeEach(() => {
    db = fresh().db;
    at = 1000;
    db.insert(conversations).values({ id: 'c', title: 't', createdAt: 1, updatedAt: 1 }).run();
    add('u1', 'user', null);
    add('a1', 'assistant', 'u1');
    add('u2', 'user', 'a1');
    add('a2', 'assistant', 'u2');
  });

  it('replacing a reply keeps it stored and takes it off the shown path', () => {
    expect(deactivateFromMessage(db, 'c', 'a2')).toBe(1);
    expect(path_()).toEqual(['u1', 'a1', 'u2']);
    expect(lastActiveMessageId(db, 'c')).toBe('u2');
    add('a2b', 'assistant', 'u2');
    expect(path_()).toEqual(['u1', 'a1', 'u2', 'a2b']);
    // Nothing was deleted or rewritten.
    expect(listAllConversationMessages(db, 'c').map((m) => [m.id, m.content])).toContainEqual(['a2', 'a2']);
    const versions = listMessageVersions(db, db.select().from(messages).where(eq(messages.id, 'a2b')).get()!);
    expect(versions.map((v) => [v.id, v.active])).toEqual([['a2', false], ['a2b', true]]);
  });

  it('editing an earlier message starts a new path; the old one comes back whole when shown again', () => {
    expect(deactivateFromMessage(db, 'c', 'u2')).toBe(2);
    add('u2b', 'user', 'a1');
    add('a2b', 'assistant', 'u2b');
    expect(path_()).toEqual(['u1', 'a1', 'u2b', 'a2b']);
    expect(activateMessageVersion(db, 'c', 'u2')).toBe(true);
    expect(path_()).toEqual(['u1', 'a1', 'u2', 'a2']);
    expect(activateMessageVersion(db, 'c', 'u2b')).toBe(true);
    expect(path_()).toEqual(['u1', 'a1', 'u2b', 'a2b']);
    // The shown path is always one unbroken chain: each message follows the one before it.
    const shown = listConversationMessages(db, 'c');
    shown.forEach((m, i) => expect(m.parentId ?? null).toBe(i === 0 ? null : shown[i - 1]!.id));
    expect(activateMessageVersion(db, 'c', 'nope')).toBe(false);
  });

  it('showing a version follows its most recent continuation', () => {
    deactivateFromMessage(db, 'c', 'a2');
    add('a2b', 'assistant', 'u2');
    add('u3', 'user', 'a2b');
    deactivateFromMessage(db, 'c', 'u2');
    add('u2x', 'user', 'a1');
    activateMessageVersion(db, 'c', 'u2');
    expect(path_()).toEqual(['u1', 'a1', 'u2', 'a2b', 'u3']);
  });

  it('removes summaries that covered a part of the path that changed, and keeps the others', () => {
    const summary = (lastAt: number) =>
      db.insert(conversationSummaries).values({ id: `s${lastAt}`, conversationId: 'c', level: 0, seq: 0, content: 'x', firstMessageId: 'u1', lastMessageId: 'a1', lastMessageCreatedAt: lastAt, messageCount: 2, createdAt: 1 }).run();
    summary(1001); // covers u1..a1
    deactivateFromMessage(db, 'c', 'a2'); // created at 1003: after what the summary covers
    expect(db.select().from(conversationSummaries).all()).toHaveLength(1);
    deactivateFromMessage(db, 'c', 'a1'); // created at 1001: inside it
    expect(db.select().from(conversationSummaries).all()).toHaveLength(0);
  });
});

describe('migration 0006', () => {
  it('links existing messages into a chain and leaves their content untouched', () => {
    const partial = mkdtempSync(path.join(tmpdir(), 'cortexchat-migrations-'));
    dirs.push(partial);
    cpSync(MIGRATIONS, partial, { recursive: true });
    const journalPath = path.join(partial, 'meta', '_journal.json');
    const journal = JSON.parse(readFileSync(journalPath, 'utf-8')) as { entries: unknown[] };
    journal.entries = journal.entries.slice(0, 6);
    writeFileSync(journalPath, JSON.stringify(journal));

    const dir = mkdtempSync(path.join(tmpdir(), 'cortexchat-upgrade-'));
    dirs.push(dir);
    const file = path.join(dir, 'u.sqlite');
    const old = createDb(file);
    migrate(old.db, { migrationsFolder: partial });
    old.sqlite.exec(`
      INSERT INTO conversations (id, title, created_at, updated_at) VALUES ('c1', 'One', 1, 1), ('c2', 'Two', 1, 1);
      INSERT INTO folders (id, name, created_at) VALUES ('f1', 'Work', 1);
      INSERT INTO messages (id, conversation_id, role, content, created_at) VALUES
        ('a', 'c1', 'user', 'first', 10), ('b', 'c1', 'assistant', 'second', 10), ('c', 'c1', 'user', 'third', 12),
        ('x', 'c2', 'user', 'other', 5);
    `);
    old.sqlite.close();

    const current = createDb(file);
    migrate(current.db, { migrationsFolder: MIGRATIONS });
    const rows = current.db.select().from(messages).all();
    expect(Object.fromEntries(rows.map((m) => [m.id, [m.parentId, m.active, m.content]]))).toEqual({
      a: [null, true, 'first'],
      b: ['a', true, 'second'],
      c: ['b', true, 'third'],
      x: [null, true, 'other'],
    });
    expect(current.db.select().from(conversations).all().map((c) => [c.archivedAt, c.deletedAt, c.titleManual, c.purgeMemories])).toEqual([
      [null, null, false, false],
      [null, null, false, false],
    ]);
    current.sqlite.close();
  });
});
