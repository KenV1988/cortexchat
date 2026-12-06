import { fileURLToPath } from 'node:url';
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createDb } from '../client.js';
import { DeviceStore } from '../deviceStore.js';
import { projects } from '../schema.js';

const MIGRATIONS = fileURLToPath(new URL('../../drizzle', import.meta.url));

describe('DeviceStore (Phase 8A-0: schema only; nothing in the app creates devices yet)', () => {
  let dir: string;
  let ctx: ReturnType<typeof createDb>;
  let clock = 1_000;

  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'cortexchat-devices-'));
    ctx = createDb(path.join(dir, 'test.sqlite'));
    migrate(ctx.db, { migrationsFolder: MIGRATIONS });
    ctx.db.insert(projects).values({ id: 'p1', name: 'One', normalizedName: 'one', createdAt: 1, updatedAt: 1 }).run();
  });
  afterEach(() => {
    ctx.sqlite.close();
    if (existsSync(dir)) rmSync(dir, { recursive: true, force: true });
  });

  it('a new device has no grants and every agent permission off', () => {
    const store = new DeviceStore(ctx.db, 'local', () => clock);
    const d = store.create({ name: 'Phone' });
    expect(d.grants).toEqual([]);
    expect(Object.values(d.agent).every((v) => v === false)).toBe(true);
    expect(d.revokedAt).toBeNull();
  });

  it('an unreadable or partial agent value grants nothing', () => {
    const store = new DeviceStore(ctx.db, 'local', () => clock);
    const d = store.create({ name: 'Phone', agent: { readFiles: true } });
    expect(d.agent).toMatchObject({ readFiles: true, executeCommands: false });
    ctx.sqlite.prepare("UPDATE devices SET agent = '{not json' WHERE id = ?").run(d.id);
    expect(Object.values(store.get(d.id)!.agent).every((v) => v === false)).toBe(true);
    ctx.sqlite.prepare(`UPDATE devices SET agent = '{"executeCommands":"yes"}' WHERE id = ?`).run(d.id);
    expect(store.get(d.id)!.agent.executeCommands).toBe(false);
  });

  it('grants are set per project (or "no project") and replaced, not duplicated', () => {
    const store = new DeviceStore(ctx.db, 'local', () => clock);
    const d = store.create({ name: 'Phone' });
    store.setGrant(d.id, { projectId: 'p1', read: true, write: false, memory: true, documents: false, uploads: false });
    store.setGrant(d.id, { projectId: 'p1', read: true, write: true, memory: true, documents: false, uploads: false });
    store.setGrant(d.id, { projectId: null, read: true, write: false, memory: false, documents: false, uploads: false });
    const grants = store.get(d.id)!.grants;
    expect(grants).toHaveLength(2);
    expect(grants.find((g) => g.projectId === 'p1')).toMatchObject({ write: true });
    store.removeGrant(d.id, null);
    expect(store.get(d.id)!.grants.map((g) => g.projectId)).toEqual(['p1']);
  });

  it('revocation is recorded once and audited; the audit holds ids, not text', () => {
    const store = new DeviceStore(ctx.db, 'local', () => clock);
    const d = store.create({ name: 'Ken’s phone' });
    clock = 2_000;
    store.revoke(d.id, 'lost');
    clock = 3_000;
    store.revoke(d.id, 'again');
    expect(store.get(d.id)).toMatchObject({ revokedAt: 2_000, revokedReason: 'lost' });
    const log = store.auditLog();
    expect(log.map((e) => e.event)).toEqual(['device_revoked', 'device_revoked', 'device_added']);
    expect(JSON.stringify(log)).not.toContain('Ken’s phone');
  });

  it('another owner\'s devices are invisible', () => {
    const mine = new DeviceStore(ctx.db, 'local', () => clock);
    const theirs = new DeviceStore(ctx.db, 'someone-else', () => clock);
    const d = theirs.create({ name: 'Other' });
    expect(mine.get(d.id)).toBeUndefined();
    expect(mine.list()).toEqual([]);
    expect(() => mine.setGrant(d.id, { projectId: null, read: true, write: true, memory: true, documents: true, uploads: true })).toThrow();
  });

  it('Phase 8A: a device is found only by its own key; a key cannot be enrolled twice; unknown kinds read as pwa', () => {
    const store = new DeviceStore(ctx.db, 'local', () => clock);
    const d = store.create({ name: 'Phone', agreementKey: 'key-a', clientKind: 'native' });
    expect(store.findByAgreementKey('key-a')?.id).toBe(d.id);
    expect(store.findByAgreementKey('key-b')).toBeUndefined();
    expect(new DeviceStore(ctx.db, 'someone-else').findByAgreementKey('key-a')).toBeUndefined();
    expect(() => store.create({ name: 'Copy', agreementKey: 'key-a' })).toThrow();
    expect(store.create({ name: 'Default' }).clientKind).toBe('pwa');
    ctx.sqlite.prepare('UPDATE devices SET client_kind = ? WHERE id = ?').run('superuser', d.id);
    expect(store.get(d.id)!.clientKind).toBe('pwa');
    store.setAgent(d.id, { readFiles: true, executeCommands: 'yes' as unknown as boolean });
    expect(store.get(d.id)!.agent).toEqual({ readFiles: true, createFiles: false, editFiles: false, executeCommands: false, git: false, network: false });
    clock = 5_000;
    store.touch(d.id);
    expect(store.get(d.id)!.lastSeenAt).toBe(5_000);
  });

  it('removing a project removes the grants for it', () => {
    const store = new DeviceStore(ctx.db, 'local', () => clock);
    const d = store.create({ name: 'Phone' });
    store.setGrant(d.id, { projectId: 'p1', read: true, write: true, memory: true, documents: true, uploads: true });
    ctx.sqlite.prepare("DELETE FROM projects WHERE id = 'p1'").run();
    expect(store.get(d.id)!.grants).toEqual([]);
  });
});

describe('migration 0008 (device client kind, one record per key)', () => {
  it('adds the column and index without touching existing rows', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'cortexchat-0008-'));
    const old = mkdtempSync(path.join(tmpdir(), 'cortexchat-migrations-'));
    try {
      cpSync(MIGRATIONS, old, { recursive: true });
      const journalPath = path.join(old, 'meta', '_journal.json');
      const journal = JSON.parse(readFileSync(journalPath, 'utf-8')) as { entries: Array<{ tag: string }> };
      journal.entries = journal.entries.slice(0, journal.entries.findIndex((e) => e.tag.startsWith('0008_')));
      writeFileSync(journalPath, JSON.stringify(journal));
      const file = path.join(dir, 'db.sqlite');
      const before = createDb(file);
      migrate(before.db, { migrationsFolder: old });
      before.sqlite.exec("INSERT INTO devices (id, owner_id, name, created_at, agent) VALUES ('d0', 'local', 'Earlier', 1, '{}')");
      before.sqlite.close();
      const after = createDb(file);
      migrate(after.db, { migrationsFolder: MIGRATIONS });
      expect(after.sqlite.prepare('SELECT id, name, client_kind FROM devices').all()).toEqual([{ id: 'd0', name: 'Earlier', client_kind: 'pwa' }]);
      after.sqlite.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
      rmSync(old, { recursive: true, force: true });
    }
  });
});

describe('migration 0007 (confidential projects, devices)', () => {
  it('upgrades a 0.6.4 database without changing any project or its data; every project starts not confidential', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'cortexchat-0007-'));
    const old = mkdtempSync(path.join(tmpdir(), 'cortexchat-migrations-'));
    try {
      cpSync(MIGRATIONS, old, { recursive: true });
      const journalPath = path.join(old, 'meta', '_journal.json');
      const journal = JSON.parse(readFileSync(journalPath, 'utf-8')) as { entries: Array<{ tag: string }> };
      const at = journal.entries.findIndex((e) => e.tag.startsWith('0007_'));
      expect(at).toBeGreaterThan(0);
      journal.entries = journal.entries.slice(0, at);
      writeFileSync(journalPath, JSON.stringify(journal));

      const file = path.join(dir, 'db.sqlite');
      const before = createDb(file);
      migrate(before.db, { migrationsFolder: old });
      before.sqlite.exec(`
        INSERT INTO projects (id, name, normalized_name, instructions, created_at, updated_at) VALUES ('px', 'Existing', 'existing', 'Answer in Estonian', 5, 6);
        INSERT INTO conversations (id, title, project_id, created_at, updated_at) VALUES ('cx', 'Old chat', 'px', 7, 8);
        INSERT INTO memory_items (id, kind, content, project_id, created_at, last_accessed_at) VALUES ('mx', 'fact', 'kept as it was', 'px', 9, 9);
      `);
      const snapshot = (db: ReturnType<typeof createDb>) => ({
        projects: db.sqlite.prepare('SELECT id, name, instructions, created_at, updated_at FROM projects').all(),
        conversations: db.sqlite.prepare('SELECT id, title, project_id FROM conversations').all(),
        memories: db.sqlite.prepare('SELECT id, content, project_id FROM memory_items').all(),
      });
      const was = snapshot(before);
      before.sqlite.close();

      const after = createDb(file);
      migrate(after.db, { migrationsFolder: MIGRATIONS });
      expect(snapshot(after)).toEqual(was);
      expect(after.sqlite.prepare('SELECT confidential FROM projects').all()).toEqual([{ confidential: 0 }]);
      const tables = (after.sqlite.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as Array<{ name: string }>).map((t) => t.name);
      expect(tables).toEqual(expect.arrayContaining(['devices', 'device_grants', 'access_audit']));
      expect(after.sqlite.prepare('SELECT count(*) AS n FROM devices').get()).toEqual({ n: 0 });
      after.sqlite.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
      rmSync(old, { recursive: true, force: true });
    }
  });
});
