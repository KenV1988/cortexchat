import { fileURLToPath } from 'node:url';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import { afterEach, describe, expect, it } from 'vitest';
import {
  BackupError,
  applyPendingRestore,
  assertBackupDestination,
  assertSafeEntryPath,
  cancelPendingRestore,
  createBackup,
  defaultBackupRoot,
  lastRestore,
  listBackups,
  pendingRestore,
  previewRestore,
  pruneBackups,
  removeInterruptedBackups,
  stageRestore,
  verifyBackup,
} from '../backup.js';
import { createDb } from '../client.js';
import { SettingsStore } from '../stores.js';

const MIGRATIONS = fileURLToPath(new URL('../../drizzle', import.meta.url));
const cleanup: string[] = [];

// Creating a symbolic link to a file needs Developer Mode or administrator rights on Windows;
// a folder junction does not, so the junction test below runs everywhere.
const canLinkFiles = (() => {
  const dir = mkdtempSync(path.join(tmpdir(), 'cortexchat-linkprobe-'));
  try {
    writeFileSync(path.join(dir, 'a'), 'a');
    symlinkSync(path.join(dir, 'a'), path.join(dir, 'b'));
    return true;
  } catch {
    return false;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
})();

afterEach(() => {
  for (const dir of cleanup.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function migrationsUpTo(count: number): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'cortexchat-migrations-'));
  cleanup.push(dir);
  cpSync(MIGRATIONS, dir, { recursive: true });
  const journalPath = path.join(dir, 'meta', '_journal.json');
  const journal = JSON.parse(readFileSync(journalPath, 'utf-8')) as { entries: unknown[] };
  journal.entries = journal.entries.slice(0, count);
  writeFileSync(journalPath, JSON.stringify(journal));
  return dir;
}

interface Fixture {
  dataDir: string;
  dbPath: string;
  root: string;
  sqlite: Database.Database;
}

/** A data folder as the application leaves it: database, one stored document, one generated file, one temporary chat, and files that must never be backed up. */
function fixture(migrations = MIGRATIONS): Fixture {
  const dataDir = mkdtempSync(path.join(tmpdir(), 'cortexchat-backup-'));
  cleanup.push(dataDir);
  const dbPath = path.join(dataDir, 'cortexchat.sqlite');
  const { db, sqlite } = createDb(dbPath);
  migrate(db, { migrationsFolder: migrations });
  sqlite.exec(`
    INSERT INTO conversations (id, title, pinned, created_at, updated_at) VALUES ('c1', 'Kept chat', 0, 100, 200);
    INSERT INTO messages (id, conversation_id, role, content, created_at) VALUES ('m1', 'c1', 'user', 'tere, õun ja šokolaad', 100), ('m2', 'c1', 'assistant', 'hello', 101);
  `);
  if (migrations === MIGRATIONS) {
    sqlite.exec(`
      INSERT INTO conversations (id, title, pinned, temporary, created_at, updated_at) VALUES ('ctemp', 'Temporary chat', 0, 1, 100, 200);
      INSERT INTO messages (id, conversation_id, role, content, created_at) VALUES ('mt', 'ctemp', 'user', 'zebra-secret-phrase', 100);
    `);
    new SettingsStore(db).set('app', { mode: 'private', theme: 'dark' });
  }
  mkdirSync(path.join(dataDir, 'files', 'documents', 'd1'), { recursive: true });
  writeFileSync(path.join(dataDir, 'files', 'documents', 'd1', 'original'), Buffer.from([0, 1, 2, 3, 255, 254]));
  mkdirSync(path.join(dataDir, 'artifacts', 'a1'), { recursive: true });
  writeFileSync(path.join(dataDir, 'artifacts', 'a1', 'report.txt'), 'aruanne\n');
  // Never part of a backup:
  writeFileSync(path.join(dataDir, '.env'), 'OPENAI_API_KEY=sk-should-never-be-copied');
  writeFileSync(path.join(dataDir, 'credentials.json'), '{"key":"sk-should-never-be-copied"}');
  mkdirSync(path.join(dataDir, 'cache', 'ocr'), { recursive: true });
  writeFileSync(path.join(dataDir, 'cache', 'ocr', 'x'), 'cache');
  return { dataDir, dbPath, root: defaultBackupRoot(dataDir), sqlite };
}

const make = (f: Fixture, kind: 'manual' | 'scheduled' = 'manual', now?: number) =>
  createBackup({ sqlite: f.sqlite, dataDir: f.dataDir, root: f.root, kind, appVersion: '0.1.0', ...(now ? { now: () => now } : {}) });

function allFiles(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, name.name);
    if (name.isDirectory()) allFiles(full, out);
    else out.push(full);
  }
  return out;
}

async function restoreInto(f: Fixture, id: string): Promise<void> {
  const preview = previewRestore({ root: f.root, id, current: f.sqlite, migrationsFolder: MIGRATIONS });
  await stageRestore({ root: f.root, id, dataDir: f.dataDir, migrationsFolder: MIGRATIONS, confirm: preview.confirm! });
}

describe('backup', () => {
  it('writes a complete, verifiable backup without secrets, caches or temporary chats', async () => {
    const f = fixture();
    const manifest = await make(f);
    expect(manifest.counts).toMatchObject({ conversations: 1, messages: 2 });
    expect(manifest.files.map((x) => x.path).sort()).toEqual(['artifacts/a1/report.txt', 'files/documents/d1/original']);
    expect(verifyBackup(f.root, manifest.id)).toMatchObject({ ok: true, filesChecked: 3 });

    const dir = path.join(f.root, `cortexchat-backup-${manifest.id}`);
    const everything = allFiles(dir);
    expect(everything.some((p) => /\.env|credentials|cache/.test(path.relative(dir, p)))).toBe(false);
    for (const file of everything) {
      const bytes = readFileSync(file);
      expect(bytes.includes('sk-should-never-be-copied')).toBe(false);
      // The temporary chat's text is not in the database copy, not even in unused pages.
      expect(bytes.includes('zebra-secret-phrase')).toBe(false);
    }
    // The description carries no absolute path.
    expect(readFileSync(path.join(dir, 'manifest.json'), 'utf-8')).not.toContain(f.dataDir);
    // The live database still has the temporary chat: the purge ran on the copy only.
    expect((f.sqlite.prepare('SELECT count(*) AS n FROM conversations').get() as { n: number }).n).toBe(2);
    f.sqlite.close();
  });

  it.skipIf(!canLinkFiles)('does not follow or copy links in the stored-file folders', async () => {
    const f = fixture();
    symlinkSync(path.join(f.dataDir, '.env'), path.join(f.dataDir, 'artifacts', 'a1', 'link'));
    const manifest = await make(f);
    expect(manifest.files.some((x) => x.path.endsWith('link'))).toBe(false);
    f.sqlite.close();
  });

  it('does not follow a folder link (a junction on Windows) in the stored-file folders', async () => {
    const f = fixture();
    const outside = path.join(f.dataDir, 'outside');
    mkdirSync(outside);
    writeFileSync(path.join(outside, 'secret.txt'), 'outside the stored files');
    symlinkSync(outside, path.join(f.dataDir, 'artifacts', 'a1', 'joined'), 'junction');
    const manifest = await make(f);
    expect(manifest.files.some((x) => x.path.includes('joined') || x.path.includes('secret.txt'))).toBe(false);
    f.sqlite.close();
  });

  it('detects a changed file, a missing file and a damaged description', async () => {
    const f = fixture();
    const a = await make(f, 'manual', 1_700_000_000_000);
    const dir = path.join(f.root, `cortexchat-backup-${a.id}`);
    writeFileSync(path.join(dir, 'artifacts', 'a1', 'report.txt'), 'muudetud\n');
    rmSync(path.join(dir, 'files', 'documents', 'd1', 'original'));
    const result = verifyBackup(f.root, a.id);
    expect(result.ok).toBe(false);
    expect(result.problems.join('\n')).toMatch(/report\.txt: content differs/);
    expect(result.problems.join('\n')).toMatch(/original: missing/);
    expect(previewRestore({ root: f.root, id: a.id, current: f.sqlite, migrationsFolder: MIGRATIONS })).toMatchObject({ restorable: false });

    const b = await make(f, 'manual', 1_700_000_100_000);
    const dbFile = path.join(f.root, `cortexchat-backup-${b.id}`, 'database.sqlite');
    const bytes = readFileSync(dbFile);
    bytes[bytes.length - 10] = (bytes[bytes.length - 10] ?? 0) ^ 0xff;
    writeFileSync(dbFile, bytes);
    expect(verifyBackup(f.root, b.id).ok).toBe(false);

    const c = await make(f, 'manual', 1_700_000_200_000);
    writeFileSync(path.join(f.root, `cortexchat-backup-${c.id}`, 'manifest.json'), '{ not json');
    expect(verifyBackup(f.root, c.id).ok).toBe(false);
    expect(listBackups(f.root).find((x) => x.id === c.id)).toMatchObject({ readable: false });
    f.sqlite.close();
  });

  it('removes a backup that was interrupted and never lists it', async () => {
    const f = fixture();
    await expect(
      createBackup({ sqlite: f.sqlite, dataDir: f.dataDir, root: f.root, kind: 'manual', appVersion: '0.1.0', afterDatabase: () => { throw new Error('stopped'); } }),
    ).rejects.toThrow('stopped');
    expect(readdirSync(f.root)).toEqual([]);
    // As left by a process that died: a partial folder with its journal.
    const partial = path.join(f.root, 'cortexchat-backup-20260101-000000-abcd.partial');
    mkdirSync(partial, { recursive: true });
    writeFileSync(path.join(partial, 'journal.json'), '{"startedAt":1}');
    writeFileSync(path.join(partial, 'database.sqlite'), 'half');
    expect(listBackups(f.root)).toEqual([]);
    expect(removeInterruptedBackups(f.root)).toBe(1);
    expect(existsSync(partial)).toBe(false);
    f.sqlite.close();
  });

  it('prunes scheduled backups only and never the newest readable one', async () => {
    const f = fixture();
    const day = 86_400_000;
    const t0 = 1_700_000_000_000;
    const manual = await make(f, 'manual', t0);
    const s1 = await make(f, 'scheduled', t0 + day);
    const s2 = await make(f, 'scheduled', t0 + 2 * day);
    const s3 = await make(f, 'scheduled', t0 + 3 * day);
    expect(pruneBackups(f.root, { keepCount: 2, keepDays: 0 }, t0 + 4 * day)).toEqual([s1.id]);
    // Everything is "too old", but the newest backup stays; the manual one is not touched.
    expect(pruneBackups(f.root, { keepCount: 0, keepDays: 1 }, t0 + 100 * day)).toEqual([s2.id]);
    expect(listBackups(f.root).map((b) => b.id)).toEqual([s3.id, manual.id]);
    f.sqlite.close();
  });

  it('refuses unsafe entry paths and destinations', () => {
    for (const bad of ['../x', 'artifacts/../../x', '/etc/passwd', 'C:/x', 'artifacts\\..\\x', 'artifacts//x', 'other/x', 'artifacts/a\u0000b', '']) {
      expect(() => assertSafeEntryPath(bad), bad).toThrow(BackupError);
    }
    expect(assertSafeEntryPath('files/documents/d1/original')).toBe('files/documents/d1/original');
    const data = path.join(tmpdir(), 'cc-data');
    for (const bad of ['relative/dir', data, path.join(data, 'files', 'b'), path.join(data, 'artifacts'), path.dirname(data)]) {
      expect(() => assertBackupDestination(data, bad), bad).toThrow(BackupError);
    }
    expect(assertBackupDestination(data, path.join(data, 'backups'))).toBe(path.join(data, 'backups'));
  });
});

describe('restore', () => {
  it('restores database, settings, documents and generated files byte for byte, and keeps the replaced data as a backup', async () => {
    const f = fixture();
    const manifest = await make(f);
    const original = readFileSync(path.join(f.dataDir, 'files', 'documents', 'd1', 'original'));

    // Life goes on after the backup: data changes and files are lost.
    f.sqlite.exec(`DELETE FROM conversations WHERE id = 'c1'; INSERT INTO conversations (id, title, pinned, created_at, updated_at) VALUES ('c2', 'Later chat', 0, 300, 300);`);
    rmSync(path.join(f.dataDir, 'files', 'documents', 'd1'), { recursive: true });
    writeFileSync(path.join(f.dataDir, 'artifacts', 'a1', 'report.txt'), 'overwritten');

    const preview = previewRestore({ root: f.root, id: manifest.id, current: f.sqlite, migrationsFolder: MIGRATIONS });
    expect(preview).toMatchObject({ restorable: true, backup: { conversations: 1, messages: 2 }, schema: { compatibility: 'same' } });
    await expect(stageRestore({ root: f.root, id: manifest.id, dataDir: f.dataDir, migrationsFolder: MIGRATIONS, confirm: 'wrong' })).rejects.toMatchObject({ code: 'confirmation' });
    await stageRestore({ root: f.root, id: manifest.id, dataDir: f.dataDir, migrationsFolder: MIGRATIONS, confirm: preview.confirm! });
    expect(pendingRestore(f.dataDir)).toMatchObject({ backupId: manifest.id });
    // Nothing in use was touched by preparing.
    expect((f.sqlite.prepare("SELECT count(*) AS n FROM conversations WHERE id = 'c2'").get() as { n: number }).n).toBe(1);
    f.sqlite.close();

    const result = applyPendingRestore({ dataDir: f.dataDir, dbPath: f.dbPath, appVersion: '0.1.0' });
    expect(result).toMatchObject({ outcome: 'restored', backupId: manifest.id });
    expect(lastRestore(f.dataDir)).toMatchObject({ outcome: 'restored' });
    expect(pendingRestore(f.dataDir)).toBeUndefined();
    expect(existsSync(path.join(f.dataDir, 'restore-staging'))).toBe(false);

    const { db, sqlite } = createDb(f.dbPath);
    expect(sqlite.prepare('SELECT id, title FROM conversations').all()).toEqual([{ id: 'c1', title: 'Kept chat' }]);
    expect(sqlite.prepare("SELECT content FROM messages WHERE id = 'm1'").get()).toEqual({ content: 'tere, õun ja šokolaad' });
    expect(new SettingsStore(db).get('app')).toEqual({ mode: 'private', theme: 'dark' });
    expect(sqlite.pragma('integrity_check', { simple: true })).toBe('ok');
    sqlite.close();
    expect(readFileSync(path.join(f.dataDir, 'files', 'documents', 'd1', 'original')).equals(original)).toBe(true);
    expect(readFileSync(path.join(f.dataDir, 'artifacts', 'a1', 'report.txt'), 'utf-8')).toBe('aruanne\n');
    // Untouched: things that are not part of a backup.
    expect(existsSync(path.join(f.dataDir, '.env'))).toBe(true);

    // The data that was replaced is an ordinary, valid backup — without the temporary chat.
    const safety = listBackups(f.root).find((b) => b.kind === 'pre-restore');
    expect(safety?.id).toBe(result?.safetyBackupId);
    expect(verifyBackup(f.root, safety!.id).ok).toBe(true);
    const safetyDb = new Database(path.join(f.root, `cortexchat-backup-${safety!.id}`, 'database.sqlite'), { readonly: true });
    expect((safetyDb.prepare('SELECT id FROM conversations').all() as Array<{ id: string }>).map((r) => r.id)).toEqual(['c2']);
    safetyDb.close();
  });

  it('rolls an interrupted restore back to the data that was in use', async () => {
    const f = fixture();
    const manifest = await make(f);
    f.sqlite.exec(`INSERT INTO conversations (id, title, pinned, created_at, updated_at) VALUES ('c2', 'Later chat', 0, 300, 300);`);
    writeFileSync(path.join(f.dataDir, 'artifacts', 'a1', 'report.txt'), 'newer text');
    await restoreInto(f, manifest.id);
    f.sqlite.close();

    // The process "dies" after the first folder was swapped, before the database was.
    expect(() =>
      applyPendingRestore({ dataDir: f.dataDir, dbPath: f.dbPath, appVersion: '0.1.0', afterItem: () => { throw Object.assign(new Error('power cut'), { simulatedCrash: true }); } }),
    ).toThrow('power cut');
    expect(existsSync(path.join(f.dataDir, 'restore-journal.json'))).toBe(true);

    const result = applyPendingRestore({ dataDir: f.dataDir, dbPath: f.dbPath, appVersion: '0.1.0' });
    expect(result).toMatchObject({ outcome: 'rolled_back' });
    const { sqlite } = createDb(f.dbPath);
    expect((sqlite.prepare('SELECT id FROM conversations ORDER BY id').all() as Array<{ id: string }>).map((r) => r.id)).toEqual(['c1', 'c2', 'ctemp']);
    sqlite.close();
    expect(readFileSync(path.join(f.dataDir, 'artifacts', 'a1', 'report.txt'), 'utf-8')).toBe('newer text');
    expect(existsSync(path.join(f.dataDir, 'files', 'documents', 'd1', 'original'))).toBe(true);
    expect(existsSync(path.join(f.dataDir, 'restore-journal.json'))).toBe(false);
    expect(existsSync(path.join(f.dataDir, 'restore-staging'))).toBe(false);
    expect(listBackups(f.root).map((b) => b.kind)).toEqual(['manual']);
    // A second start changes nothing.
    expect(applyPendingRestore({ dataDir: f.dataDir, dbPath: f.dbPath, appVersion: '0.1.0' })).toBeUndefined();
  });

  it('puts the previous data back when a swap step fails', async () => {
    const f = fixture();
    const manifest = await make(f);
    f.sqlite.exec(`INSERT INTO conversations (id, title, pinned, created_at, updated_at) VALUES ('c2', 'Later chat', 0, 300, 300);`);
    await restoreInto(f, manifest.id);
    f.sqlite.close();
    const result = applyPendingRestore({ dataDir: f.dataDir, dbPath: f.dbPath, appVersion: '0.1.0', afterItem: (name) => { if (name === 'artifacts') throw new Error('disk error'); } });
    expect(result).toMatchObject({ outcome: 'rolled_back' });
    const { sqlite } = createDb(f.dbPath);
    expect((sqlite.prepare("SELECT count(*) AS n FROM conversations WHERE id = 'c2'").get() as { n: number }).n).toBe(1);
    sqlite.close();
  });

  it('cleans up a restore that was interrupted while it was being prepared, and one that was cancelled', async () => {
    const f = fixture();
    const manifest = await make(f);
    mkdirSync(path.join(f.dataDir, 'restore-staging'));
    writeFileSync(path.join(f.dataDir, 'restore-staging', 'database.sqlite'), 'half');
    writeFileSync(path.join(f.dataDir, 'restore-journal.json'), JSON.stringify({ phase: 'staging', backupId: manifest.id, stagedAt: 1 }));
    expect(applyPendingRestore({ dataDir: f.dataDir, dbPath: f.dbPath, appVersion: '0.1.0' })).toBeUndefined();
    expect(existsSync(path.join(f.dataDir, 'restore-staging'))).toBe(false);
    expect(existsSync(path.join(f.dataDir, 'restore-journal.json'))).toBe(false);

    await restoreInto(f, manifest.id);
    expect(cancelPendingRestore(f.dataDir)).toBe(true);
    expect(pendingRestore(f.dataDir)).toBeUndefined();
    expect(lastRestore(f.dataDir)).toMatchObject({ outcome: 'cancelled' });
    expect(applyPendingRestore({ dataDir: f.dataDir, dbPath: f.dbPath, appVersion: '0.1.0' })).toBeUndefined();
    expect((f.sqlite.prepare('SELECT count(*) AS n FROM conversations').get() as { n: number }).n).toBe(2);
    f.sqlite.close();
  });

  it('refuses a backup from a newer schema and upgrades one from an older schema', async () => {
    const f = fixture();
    const manifest = await make(f);
    const older = migrationsUpTo(3);
    expect(previewRestore({ root: f.root, id: manifest.id, current: f.sqlite, migrationsFolder: older })).toMatchObject({ restorable: false, schema: { compatibility: 'newer_refused' } });
    await expect(stageRestore({ root: f.root, id: manifest.id, dataDir: f.dataDir, migrationsFolder: older, confirm: 'x' })).rejects.toMatchObject({ code: 'newer_schema' });
    expect(existsSync(path.join(f.dataDir, 'restore-staging'))).toBe(false);
    f.sqlite.close();

    const old = fixture(migrationsUpTo(1));
    const oldManifest = await make(old);
    const preview = previewRestore({ root: old.root, id: oldManifest.id, current: old.sqlite, migrationsFolder: MIGRATIONS });
    expect(preview.schema.compatibility).toBe('older_will_be_upgraded');
    await stageRestore({ root: old.root, id: oldManifest.id, dataDir: old.dataDir, migrationsFolder: MIGRATIONS, confirm: preview.confirm! });
    old.sqlite.close();
    expect(applyPendingRestore({ dataDir: old.dataDir, dbPath: old.dbPath, appVersion: '0.1.0' })).toMatchObject({ outcome: 'restored' });
    const { sqlite } = createDb(old.dbPath);
    expect(sqlite.prepare("SELECT title, temporary FROM conversations WHERE id = 'c1'").get()).toEqual({ title: 'Kept chat', temporary: 0 });
    // The backup itself was not modified by the upgrade.
    expect(verifyBackup(old.root, oldManifest.id).ok).toBe(true);
    sqlite.close();
  });

  it('refuses a description whose entries point outside the backup (zip slip)', async () => {
    const f = fixture();
    const manifest = await make(f);
    const file = path.join(f.root, `cortexchat-backup-${manifest.id}`, 'manifest.json');
    for (const evil of ['../../../outside.txt', '/tmp/outside.txt', 'artifacts/../../../outside.txt']) {
      const tampered = JSON.parse(readFileSync(file, 'utf-8')) as { files: Array<{ path: string }> };
      tampered.files[0]!.path = evil;
      writeFileSync(file, JSON.stringify(tampered));
      expect(verifyBackup(f.root, manifest.id).ok).toBe(false);
      await expect(stageRestore({ root: f.root, id: manifest.id, dataDir: f.dataDir, migrationsFolder: MIGRATIONS, confirm: 'x' })).rejects.toBeInstanceOf(BackupError);
    }
    expect(existsSync(path.join(f.dataDir, 'restore-staging'))).toBe(false);
    expect(() => verifyBackup(f.root, '../../etc')).toThrow(BackupError);
    f.sqlite.close();
  });
});
