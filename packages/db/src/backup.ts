import { createHash, randomBytes } from 'node:crypto';
import {
  closeSync,
  createReadStream,
  createWriteStream,
  existsSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  readdirSync,
  renameSync,
  rmSync,
  statfsSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';

/**
 * Backup and restore of the application's data.
 *
 * A backup is a folder: `manifest.json`, `database.sqlite` and the stored
 * files (`files/documents/…`, `artifacts/…`). The database copy is made with
 * SQLite's online backup API, never by copying a database file that is in
 * use. Only those two file trees are ever read — nothing else in the data
 * folder (and nothing outside it) can end up in a backup, so `.env`, keys
 * and caches are not in it.
 *
 * A restore is prepared while the application runs (copied into a staging
 * folder and checked) and applied at the next start, before the database is
 * opened. The data being replaced is moved into a `pre-restore` backup, not
 * deleted. A journal file makes an interrupted backup or restore detectable:
 * a half-written backup is removed, a half-applied restore is rolled back.
 */

export const BACKUP_FORMAT = 'cortexchat-backup';
export const BACKUP_FORMAT_VERSION = 1;
const DIR_PREFIX = 'cortexchat-backup-';
const PARTIAL_SUFFIX = '.partial';
const DB_FILE = 'database.sqlite';
const MANIFEST_FILE = 'manifest.json';
const RESTORE_JOURNAL = 'restore-journal.json';
const RESTORE_STAGING = 'restore-staging';
const RESTORE_RESULT = 'last-restore.json';
/** The only file trees of the data folder that belong to a backup, as paths relative to it. */
const FILE_TREES = ['files/documents', 'artifacts'] as const;
const ID_PATTERN = /^\d{8}-\d{6}-[0-9a-f]{4}$/;
const MAX_MANIFEST_FILES = 1_000_000;

/** The underlying SQLite connection of the application database. */
export type SqliteHandle = Database.Database;

export type BackupKind = 'manual' | 'scheduled' | 'pre-restore';

export interface BackupCounts {
  conversations: number;
  messages: number;
  memories: number;
  projects: number;
  documents: number;
  artifacts: number;
}

export interface BackupFileEntry {
  /** Relative to the backup folder, forward slashes. */
  path: string;
  size: number;
  sha256: string;
}

export interface BackupManifest {
  format: typeof BACKUP_FORMAT;
  formatVersion: number;
  id: string;
  kind: BackupKind;
  createdAt: number;
  appVersion: string;
  /** How many schema migrations the database copy has had applied, and when the newest one was written. */
  schema: { level: number; newest: number | null };
  counts: BackupCounts;
  database: BackupFileEntry;
  files: BackupFileEntry[];
  totalBytes: number;
}

export interface BackupSummary {
  id: string;
  /** False when the manifest is missing or unreadable; such a backup can only be deleted. */
  readable: boolean;
  kind?: BackupKind;
  createdAt?: number;
  appVersion?: string;
  schemaLevel?: number;
  counts?: BackupCounts;
  fileCount?: number;
  totalBytes?: number;
}

export interface VerifyResult {
  id: string;
  ok: boolean;
  problems: string[];
  filesChecked: number;
  bytesChecked: number;
}

export type RestoreOutcome = 'restored' | 'rolled_back' | 'cancelled';

export interface RestoreResult {
  outcome: RestoreOutcome;
  backupId: string;
  /** The backup that holds the data that was replaced (only for `restored`). */
  safetyBackupId?: string;
  at: number;
  detail?: string;
}

export interface PendingRestore {
  backupId: string;
  stagedAt: number;
  counts: BackupCounts;
}

export class BackupError extends Error {
  constructor(
    readonly code:
      | 'not_found'
      | 'invalid_id'
      | 'invalid_manifest'
      | 'unsafe_path'
      | 'corrupt'
      | 'newer_schema'
      | 'confirmation'
      | 'destination'
      | 'disk_space'
      | 'busy'
      | 'migration',
    message: string,
  ) {
    super(message);
    this.name = 'BackupError';
  }
}

// ---------------------------------------------------------------------------
// Paths
// ---------------------------------------------------------------------------

function inside(parent: string, child: string): boolean {
  const p = path.resolve(parent);
  const c = path.resolve(child);
  return c === p || c.startsWith(p + path.sep);
}

/**
 * Accepts only a plain relative path below one of the backed-up file trees.
 * Refuses absolute paths, drive letters, backslashes, `..`, empty segments
 * and control characters — the checks that keep a tampered manifest from
 * writing outside the folder it is restored into.
 */
export function assertSafeEntryPath(entry: unknown): string {
  if (typeof entry !== 'string' || entry.length === 0 || entry.length > 1024) throw new BackupError('unsafe_path', 'a backup entry has no usable path');
  if (/[\\\u0000-\u001f:]/.test(entry) || entry.startsWith('/')) throw new BackupError('unsafe_path', `backup entry "${entry.slice(0, 80)}" is not a plain relative path`);
  const segments = entry.split('/');
  if (segments.some((s) => s === '' || s === '.' || s === '..')) throw new BackupError('unsafe_path', `backup entry "${entry.slice(0, 80)}" leaves the backup folder`);
  if (!FILE_TREES.some((tree) => entry.startsWith(`${tree}/`))) throw new BackupError('unsafe_path', `backup entry "${entry.slice(0, 80)}" is outside the stored-files folders`);
  return entry;
}

export function defaultBackupRoot(dataDir: string): string {
  return path.join(path.resolve(dataDir), 'backups');
}

/**
 * A folder the user chose for backups. It must be absolute and must not be
 * the data folder itself or lie inside the folders the application manages
 * (stored documents, generated files, caches, restore staging).
 */
export function assertBackupDestination(dataDir: string, destination: string): string {
  if (typeof destination !== 'string' || destination.includes('\u0000') || !path.isAbsolute(destination)) {
    throw new BackupError('destination', 'the backup folder must be given as a full path');
  }
  const data = path.resolve(dataDir);
  const dest = path.resolve(destination);
  if (dest === data) throw new BackupError('destination', 'the backup folder cannot be the data folder itself; choose a folder inside it or elsewhere');
  for (const managed of ['files', 'artifacts', 'cache', RESTORE_STAGING]) {
    if (inside(path.join(data, managed), dest)) throw new BackupError('destination', 'the backup folder cannot be inside a folder the application manages');
  }
  if (inside(dest, data)) throw new BackupError('destination', 'the backup folder cannot contain the data folder');
  return dest;
}

function assertId(id: string): string {
  if (typeof id !== 'string' || !ID_PATTERN.test(id)) throw new BackupError('invalid_id', 'not a backup identifier');
  return id;
}

function backupDir(root: string, id: string): string {
  return path.join(path.resolve(root), DIR_PREFIX + assertId(id));
}

function newId(now: number): string {
  const d = new Date(now);
  const p = (n: number, w = 2) => String(n).padStart(w, '0');
  return `${d.getUTCFullYear()}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}-${p(d.getUTCHours())}${p(d.getUTCMinutes())}${p(d.getUTCSeconds())}-${randomBytes(2).toString('hex')}`;
}

// ---------------------------------------------------------------------------
// Database helpers
// ---------------------------------------------------------------------------

function tableExists(sqlite: Database.Database, name: string): boolean {
  return sqlite.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name) !== undefined;
}

function count(sqlite: Database.Database, table: string, where = ''): number {
  if (!tableExists(sqlite, table)) return 0;
  const row = sqlite.prepare(`SELECT count(*) AS n FROM "${table}" ${where}`).get() as { n: number };
  return row.n;
}

export function countData(sqlite: Database.Database): BackupCounts {
  return {
    conversations: count(sqlite, 'conversations'),
    messages: count(sqlite, 'messages'),
    memories: count(sqlite, 'memory_items'),
    projects: count(sqlite, 'projects'),
    documents: count(sqlite, 'documents'),
    artifacts: count(sqlite, 'artifacts'),
  };
}

/** Number of applied schema migrations in a database, and the timestamp of the newest. */
export function schemaLevelOf(sqlite: Database.Database): { level: number; newest: number | null } {
  if (!tableExists(sqlite, '__drizzle_migrations')) return { level: 0, newest: null };
  const row = sqlite.prepare('SELECT count(*) AS n, max(created_at) AS newest FROM __drizzle_migrations').get() as { n: number; newest: number | null };
  return { level: row.n, newest: row.newest === null ? null : Number(row.newest) };
}

/** Number of migrations this version of the application knows. */
export function appSchemaLevel(migrationsFolder: string): { level: number; newest: number | null } {
  const journal = JSON.parse(readFileSync(path.join(migrationsFolder, 'meta', '_journal.json'), 'utf-8')) as { entries: Array<{ when: number }> };
  const whens = journal.entries.map((e) => e.when);
  return { level: whens.length, newest: whens.length ? Math.max(...whens) : null };
}

function columnExists(sqlite: Database.Database, table: string, column: string): boolean {
  if (!tableExists(sqlite, table)) return false;
  return (sqlite.prepare(`PRAGMA table_info("${table}")`).all() as Array<{ name: string }>).some((c) => c.name === column);
}

/**
 * Removes temporary conversations — and the tasks, attachments and generated
 * files that belong to them — from a database COPY, then rebuilds the file so
 * the removed text is not left in unused pages. Returns the stored-file
 * folders (relative to the data folder) that must not be copied.
 */
function purgeTemporary(copy: Database.Database): Set<string> {
  const skip = new Set<string>();
  copy.pragma('foreign_keys = ON');
  const tempConversations = columnExists(copy, 'conversations', 'temporary')
    ? (copy.prepare('SELECT id FROM conversations WHERE temporary = 1').all() as Array<{ id: string }>).map((r) => r.id)
    : [];
  const docWhere = (extra: string) => `WHERE temporary = 1 ${extra}`;
  const inTemp = tempConversations.length ? `OR conversation_id IN (SELECT id FROM conversations WHERE temporary = 1)` : '';
  if (columnExists(copy, 'documents', 'temporary')) {
    for (const r of copy.prepare(`SELECT id FROM documents ${docWhere(inTemp)}`).all() as Array<{ id: string }>) skip.add(`files/documents/${r.id}`);
  }
  if (columnExists(copy, 'artifacts', 'temporary')) {
    for (const r of copy.prepare(`SELECT id FROM artifacts ${docWhere(inTemp)}`).all() as Array<{ id: string }>) skip.add(`artifacts/${r.id}`);
  }
  copy.transaction(() => {
    if (columnExists(copy, 'documents', 'temporary')) copy.prepare(`DELETE FROM documents ${docWhere(inTemp)}`).run();
    if (columnExists(copy, 'artifacts', 'temporary')) copy.prepare(`DELETE FROM artifacts ${docWhere(inTemp)}`).run();
    if (columnExists(copy, 'agent_tasks', 'temporary')) copy.prepare(`DELETE FROM agent_tasks ${docWhere(inTemp)}`).run();
    if (tableExists(copy, 'jobs') && tempConversations.length) {
      const drop = copy.prepare('DELETE FROM jobs WHERE dedupe_key = ? OR dedupe_key = ?');
      for (const id of tempConversations) drop.run(`summarize:${id}`, `extract:${id}`);
    }
    if (tempConversations.length) copy.prepare('DELETE FROM conversations WHERE temporary = 1').run();
  })();
  // A single plain file: no write-ahead log beside it, no deleted text in free pages.
  copy.pragma('journal_mode = DELETE');
  copy.exec('VACUUM');
  return skip;
}

// ---------------------------------------------------------------------------
// Files
// ---------------------------------------------------------------------------

function sha256FileSync(file: string): { size: number; sha256: string } {
  const hash = createHash('sha256');
  const fd = openSync(file, 'r');
  const buffer = Buffer.allocUnsafe(1024 * 1024);
  let size = 0;
  try {
    for (;;) {
      const n = readSync(fd, buffer, 0, buffer.length, null);
      if (n === 0) break;
      hash.update(buffer.subarray(0, n));
      size += n;
    }
  } finally {
    closeSync(fd);
  }
  return { size, sha256: hash.digest('hex') };
}

async function copyWithHash(from: string, to: string): Promise<{ size: number; sha256: string }> {
  const hash = createHash('sha256');
  let size = 0;
  const tap = new Transform({
    transform(chunk: Buffer, _enc, done) {
      hash.update(chunk);
      size += chunk.length;
      done(null, chunk);
    },
  });
  mkdirSync(path.dirname(to), { recursive: true });
  await pipeline(createReadStream(from), tap, createWriteStream(to, { flags: 'wx' }));
  return { size, sha256: hash.digest('hex') };
}

/** Regular files below `dir`, as forward-slash paths relative to `base`. Links are never followed or included. */
function walk(base: string, dir: string, skip: ReadonlySet<string>, out: string[] = []): string[] {
  let entries: string[];
  try {
    entries = readdirSync(dir).sort();
  } catch {
    return out;
  }
  for (const name of entries) {
    const full = path.join(dir, name);
    const relative = path.relative(base, full).split(path.sep).join('/');
    if (skip.has(relative)) continue;
    const stat = lstatSync(full);
    if (stat.isSymbolicLink()) continue;
    if (stat.isDirectory()) walk(base, full, skip, out);
    else if (stat.isFile()) out.push(relative);
  }
  return out;
}

function freeBytes(dir: string): number | undefined {
  try {
    const s = statfsSync(dir);
    return Number(s.bavail) * Number(s.bsize);
  } catch {
    return undefined;
  }
}

function writeJsonAtomic(file: string, value: unknown): void {
  const tmp = `${file}.${randomBytes(4).toString('hex')}.tmp`;
  writeFileSync(tmp, JSON.stringify(value, null, 2));
  renameSync(tmp, file);
}

function readJsonFile(file: string): unknown {
  try {
    return JSON.parse(readFileSync(file, 'utf-8')) as unknown;
  } catch {
    return undefined;
  }
}

// ---------------------------------------------------------------------------
// Manifest
// ---------------------------------------------------------------------------

function isCount(v: unknown): v is number {
  return typeof v === 'number' && Number.isInteger(v) && v >= 0;
}

function parseEntry(raw: unknown, databaseEntry: boolean): BackupFileEntry {
  const e = raw as Partial<BackupFileEntry> | null;
  if (!e || typeof e !== 'object' || !isCount(e.size) || typeof e.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(e.sha256)) {
    throw new BackupError('invalid_manifest', 'the backup description lists a file without a size or checksum');
  }
  if (databaseEntry) {
    if (e.path !== DB_FILE) throw new BackupError('invalid_manifest', 'the backup description names an unexpected database file');
    return { path: DB_FILE, size: e.size, sha256: e.sha256 };
  }
  return { path: assertSafeEntryPath(e.path), size: e.size, sha256: e.sha256 };
}

/** Validates a manifest read from disk. Anything unexpected is refused; nothing is repaired. */
export function parseManifest(raw: unknown): BackupManifest {
  const m = raw as Partial<BackupManifest> | null;
  if (!m || typeof m !== 'object' || m.format !== BACKUP_FORMAT) throw new BackupError('invalid_manifest', 'this folder is not a CortexChat backup');
  if (m.formatVersion !== BACKUP_FORMAT_VERSION) throw new BackupError('invalid_manifest', `backup format ${String(m.formatVersion)} is not supported by this version`);
  if (typeof m.id !== 'string' || !ID_PATTERN.test(m.id)) throw new BackupError('invalid_manifest', 'the backup description has no valid identifier');
  if (m.kind !== 'manual' && m.kind !== 'scheduled' && m.kind !== 'pre-restore') throw new BackupError('invalid_manifest', 'the backup description has an unknown kind');
  if (!isCount(m.createdAt) || typeof m.appVersion !== 'string' || m.appVersion.length > 40) throw new BackupError('invalid_manifest', 'the backup description is incomplete');
  const schema = m.schema as BackupManifest['schema'] | undefined;
  if (!schema || !isCount(schema.level) || !(schema.newest === null || isCount(schema.newest))) throw new BackupError('invalid_manifest', 'the backup description has no schema level');
  const c = m.counts as BackupCounts | undefined;
  if (!c || !(['conversations', 'messages', 'memories', 'projects', 'documents', 'artifacts'] as const).every((k) => isCount(c[k]))) {
    throw new BackupError('invalid_manifest', 'the backup description has no content counts');
  }
  if (!Array.isArray(m.files) || m.files.length > MAX_MANIFEST_FILES) throw new BackupError('invalid_manifest', 'the backup description has no file list');
  const files = m.files.map((f) => parseEntry(f, false));
  if (new Set(files.map((f) => f.path)).size !== files.length) throw new BackupError('invalid_manifest', 'the backup description lists a file twice');
  const database = parseEntry(m.database, true);
  return {
    format: BACKUP_FORMAT,
    formatVersion: BACKUP_FORMAT_VERSION,
    id: m.id,
    kind: m.kind,
    createdAt: m.createdAt,
    appVersion: m.appVersion,
    schema: { level: schema.level, newest: schema.newest },
    counts: { conversations: c.conversations, messages: c.messages, memories: c.memories, projects: c.projects, documents: c.documents, artifacts: c.artifacts },
    database,
    files,
    totalBytes: database.size + files.reduce((sum, f) => sum + f.size, 0),
  };
}

export function readManifest(root: string, id: string): BackupManifest {
  const dir = backupDir(root, id);
  if (!existsSync(dir)) throw new BackupError('not_found', 'backup not found');
  const raw = readJsonFile(path.join(dir, MANIFEST_FILE));
  if (raw === undefined) throw new BackupError('invalid_manifest', 'the backup has no readable description (manifest.json)');
  const manifest = parseManifest(raw);
  if (manifest.id !== id) throw new BackupError('invalid_manifest', 'the backup description belongs to a different backup');
  return manifest;
}

// ---------------------------------------------------------------------------
// Create
// ---------------------------------------------------------------------------

export interface CreateBackupOptions {
  /** The open application database. */
  sqlite: Database.Database;
  dataDir: string;
  /** Folder that holds the backups; created when missing. */
  root: string;
  kind: BackupKind;
  appVersion: string;
  now?: () => number;
  /** Tests only: called after the database was copied and before the files are, to simulate an interruption. */
  afterDatabase?: () => void;
}

/**
 * Writes a new backup. Work happens in `<name>.partial`; the folder gets its
 * final name only after the manifest was written, so a backup that exists
 * under its final name is complete.
 */
export async function createBackup(options: CreateBackupOptions): Promise<BackupManifest> {
  const now = (options.now ?? Date.now)();
  const dataDir = path.resolve(options.dataDir);
  const root = path.resolve(options.root);
  mkdirSync(root, { recursive: true });

  const filesOnDisk = FILE_TREES.flatMap((tree) => walk(dataDir, path.join(dataDir, tree), new Set()));
  const dbBytes = (options.sqlite.pragma('page_count', { simple: true }) as number) * (options.sqlite.pragma('page_size', { simple: true }) as number);
  const needed = dbBytes * 2 + filesOnDisk.reduce((sum, f) => sum + lstatSync(path.join(dataDir, f)).size, 0);
  const free = freeBytes(root);
  if (free !== undefined && free < needed * 1.05 + 16 * 1024 * 1024) {
    throw new BackupError('disk_space', `not enough free space for a backup: about ${Math.ceil(needed / 1024 ** 2)} MB needed, ${Math.floor(free / 1024 ** 2)} MB free`);
  }

  const id = newId(now);
  const finalDir = backupDir(root, id);
  const workDir = finalDir + PARTIAL_SUFFIX;
  mkdirSync(workDir);
  try {
    writeFileSync(path.join(workDir, 'journal.json'), JSON.stringify({ startedAt: now }));
    const dbCopy = path.join(workDir, DB_FILE);
    // SQLite's online backup: a consistent copy while the application keeps reading and writing.
    await options.sqlite.backup(dbCopy);

    const copy = new Database(dbCopy);
    let skip: Set<string>;
    let counts: BackupCounts;
    let schema: { level: number; newest: number | null };
    try {
      skip = purgeTemporary(copy);
      const check = copy.pragma('integrity_check', { simple: true });
      if (check !== 'ok') throw new BackupError('corrupt', 'the database copy failed its integrity check; no backup was written');
      counts = countData(copy);
      schema = schemaLevelOf(copy);
    } finally {
      copy.close();
    }
    options.afterDatabase?.();

    const files: BackupFileEntry[] = [];
    for (const tree of FILE_TREES) {
      for (const relative of walk(dataDir, path.join(dataDir, tree), skip)) {
        try {
          const copied = await copyWithHash(path.join(dataDir, relative), path.join(workDir, ...relative.split('/')));
          files.push({ path: relative, ...copied });
        } catch (error) {
          // A file deleted between listing and copying is simply not part of this backup.
          if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
        }
      }
    }

    const database: BackupFileEntry = { path: DB_FILE, ...sha256FileSync(dbCopy) };
    const manifest: BackupManifest = {
      format: BACKUP_FORMAT,
      formatVersion: BACKUP_FORMAT_VERSION,
      id,
      kind: options.kind,
      createdAt: now,
      appVersion: options.appVersion,
      schema,
      counts,
      database,
      files,
      totalBytes: database.size + files.reduce((sum, f) => sum + f.size, 0),
    };
    writeJsonAtomic(path.join(workDir, MANIFEST_FILE), manifest);
    rmSync(path.join(workDir, 'journal.json'), { force: true });
    renameSync(workDir, finalDir);
    return manifest;
  } catch (error) {
    rmSync(workDir, { recursive: true, force: true });
    throw error;
  }
}

/** Removes backups that were being written when the application stopped. Returns how many. */
export function removeInterruptedBackups(root: string): number {
  let removed = 0;
  let names: string[];
  try {
    names = readdirSync(root);
  } catch {
    return 0;
  }
  for (const name of names) {
    if (name.startsWith(DIR_PREFIX) && name.endsWith(PARTIAL_SUFFIX)) {
      rmSync(path.join(root, name), { recursive: true, force: true });
      removed += 1;
    }
  }
  return removed;
}

// ---------------------------------------------------------------------------
// List, verify, delete, retention
// ---------------------------------------------------------------------------

/** Backups in a folder, newest first. The list is derived from the folder itself; there is no separate index to go stale. */
export function listBackups(root: string): BackupSummary[] {
  let names: string[];
  try {
    names = readdirSync(root);
  } catch {
    return [];
  }
  const out: BackupSummary[] = [];
  for (const name of names) {
    if (!name.startsWith(DIR_PREFIX) || name.endsWith(PARTIAL_SUFFIX)) continue;
    const id = name.slice(DIR_PREFIX.length);
    if (!ID_PATTERN.test(id)) continue;
    try {
      const m = readManifest(root, id);
      out.push({ id, readable: true, kind: m.kind, createdAt: m.createdAt, appVersion: m.appVersion, schemaLevel: m.schema.level, counts: m.counts, fileCount: m.files.length, totalBytes: m.totalBytes });
    } catch {
      out.push({ id, readable: false });
    }
  }
  return out.sort((a, b) => (a.id < b.id ? 1 : -1));
}

/**
 * Checks a backup completely: the description, every file's size and
 * checksum, that nothing is a link, and the database copy's own integrity
 * check and content counts.
 */
export function verifyBackup(root: string, id: string): VerifyResult {
  const result: VerifyResult = { id, ok: false, problems: [], filesChecked: 0, bytesChecked: 0 };
  let manifest: BackupManifest;
  try {
    manifest = readManifest(root, id);
  } catch (error) {
    if (error instanceof BackupError && (error.code === 'not_found' || error.code === 'invalid_id')) throw error;
    result.problems.push(error instanceof Error ? error.message : 'the backup description is unreadable');
    return result;
  }
  const dir = backupDir(root, id);
  for (const entry of [manifest.database, ...manifest.files]) {
    const full = path.join(dir, ...entry.path.split('/'));
    if (!inside(dir, full)) {
      result.problems.push(`${entry.path}: outside the backup folder`);
      continue;
    }
    let stat;
    try {
      stat = lstatSync(full);
    } catch {
      result.problems.push(`${entry.path}: missing`);
      continue;
    }
    if (!stat.isFile()) {
      result.problems.push(`${entry.path}: not a regular file`);
      continue;
    }
    const actual = sha256FileSync(full);
    result.filesChecked += 1;
    result.bytesChecked += actual.size;
    if (actual.size !== entry.size || actual.sha256 !== entry.sha256) result.problems.push(`${entry.path}: content differs from what was backed up`);
    if (result.problems.length >= 50) break;
  }
  if (!result.problems.some((p) => p.startsWith(DB_FILE))) {
    try {
      const copy = new Database(path.join(dir, DB_FILE), { readonly: true, fileMustExist: true });
      try {
        if (copy.pragma('integrity_check', { simple: true }) !== 'ok') result.problems.push('database: integrity check failed');
        const counts = countData(copy);
        for (const key of Object.keys(counts) as Array<keyof BackupCounts>) {
          if (counts[key] !== manifest.counts[key]) result.problems.push(`database: ${key} count differs from the description`);
        }
        if (schemaLevelOf(copy).level !== manifest.schema.level) result.problems.push('database: schema level differs from the description');
      } finally {
        copy.close();
      }
    } catch {
      result.problems.push('database: cannot be opened');
    }
  }
  result.ok = result.problems.length === 0;
  return result;
}

export function deleteBackup(root: string, id: string): void {
  const dir = backupDir(root, id);
  if (!existsSync(dir)) throw new BackupError('not_found', 'backup not found');
  rmSync(dir, { recursive: true, force: true });
}

export interface RetentionPolicy {
  /** Keep at most this many scheduled backups. 0: no limit. */
  keepCount: number;
  /** Remove scheduled backups older than this many days. 0: no limit. */
  keepDays: number;
}

/**
 * Removes old SCHEDULED backups. Manual and pre-restore backups are only
 * ever removed by the user. The newest readable backup of any kind is never
 * removed, whatever the policy says.
 */
export function pruneBackups(root: string, policy: RetentionPolicy, now: number = Date.now()): string[] {
  const all = listBackups(root);
  const newestReadable = all.find((b) => b.readable)?.id;
  const scheduled = all.filter((b) => b.readable && b.kind === 'scheduled');
  const removed: string[] = [];
  scheduled.forEach((b, index) => {
    const tooMany = policy.keepCount > 0 && index >= policy.keepCount;
    const tooOld = policy.keepDays > 0 && (b.createdAt ?? now) < now - policy.keepDays * 86_400_000;
    if ((tooMany || tooOld) && b.id !== newestReadable) {
      deleteBackup(root, b.id);
      removed.push(b.id);
    }
  });
  return removed;
}

// ---------------------------------------------------------------------------
// Restore: preview and staging (while the application runs)
// ---------------------------------------------------------------------------

export interface RestorePreview {
  id: string;
  createdAt: number;
  kind: BackupKind;
  appVersion: string;
  backup: BackupCounts;
  current: BackupCounts;
  schema: { backup: number; application: number; compatibility: 'same' | 'older_will_be_upgraded' | 'newer_refused' };
  verification: VerifyResult;
  /** Whether this backup may be restored. */
  restorable: boolean;
  /** Must be sent back to restore exactly this backup. Present only when restorable. */
  confirm?: string;
}

function confirmToken(root: string, id: string): string {
  return createHash('sha256').update(readFileSync(path.join(backupDir(root, id), MANIFEST_FILE))).update(id).digest('hex').slice(0, 16);
}

export function previewRestore(options: { root: string; id: string; current: Database.Database; migrationsFolder: string }): RestorePreview {
  const manifest = readManifest(options.root, options.id);
  const verification = verifyBackup(options.root, options.id);
  const application = appSchemaLevel(options.migrationsFolder).level;
  const compatibility = manifest.schema.level === application ? 'same' : manifest.schema.level < application ? 'older_will_be_upgraded' : 'newer_refused';
  const restorable = verification.ok && compatibility !== 'newer_refused';
  return {
    id: manifest.id,
    createdAt: manifest.createdAt,
    kind: manifest.kind,
    appVersion: manifest.appVersion,
    backup: manifest.counts,
    current: countData(options.current),
    schema: { backup: manifest.schema.level, application, compatibility },
    verification,
    restorable,
    ...(restorable ? { confirm: confirmToken(options.root, options.id) } : {}),
  };
}

interface RestoreJournal {
  phase: 'staging' | 'staged' | 'swapping' | 'swapped';
  backupId: string;
  stagedAt: number;
  counts?: BackupCounts;
  /** Folder name (inside `<dataDir>/backups`) that receives the replaced data. */
  safetyDir?: string;
  safetyId?: string;
}

function journalPath(dataDir: string): string {
  return path.join(path.resolve(dataDir), RESTORE_JOURNAL);
}

function readJournal(dataDir: string): RestoreJournal | undefined {
  const raw = readJsonFile(journalPath(dataDir)) as RestoreJournal | undefined;
  if (!raw || typeof raw !== 'object' || typeof raw.backupId !== 'string' || !['staging', 'staged', 'swapping', 'swapped'].includes(raw.phase)) return undefined;
  return raw;
}

export interface StageRestoreOptions {
  root: string;
  id: string;
  dataDir: string;
  migrationsFolder: string;
  /** The token `previewRestore` returned for this backup. */
  confirm: string;
  now?: () => number;
}

/**
 * Prepares a restore: copies the backup into a staging folder inside the
 * data folder, checks every file again while copying, upgrades an older
 * database copy to the current schema and checks it. The data in use is not
 * touched; the swap happens in `applyPendingRestore` at the next start.
 */
export async function stageRestore(options: StageRestoreOptions): Promise<PendingRestore> {
  const now = (options.now ?? Date.now)();
  const dataDir = path.resolve(options.dataDir);
  const manifest = readManifest(options.root, options.id);
  const application = appSchemaLevel(options.migrationsFolder).level;
  if (manifest.schema.level > application) {
    throw new BackupError('newer_schema', 'this backup was made by a newer version of CortexChat and cannot be restored by this one; update the application first');
  }
  const verification = verifyBackup(options.root, options.id);
  if (!verification.ok) throw new BackupError('corrupt', `the backup failed verification and was not restored: ${verification.problems.slice(0, 3).join('; ')}`);
  if (typeof options.confirm !== 'string' || options.confirm !== confirmToken(options.root, options.id)) {
    throw new BackupError('confirmation', 'the restore was not confirmed for this backup; preview it again and confirm');
  }
  const existing = readJournal(dataDir);
  if (existing && existing.phase !== 'staging' && existing.phase !== 'staged') throw new BackupError('busy', 'a restore is being applied');

  const free = freeBytes(dataDir);
  if (free !== undefined && free < manifest.totalBytes * 1.05 + 16 * 1024 * 1024) {
    throw new BackupError('disk_space', `not enough free space to restore: about ${Math.ceil(manifest.totalBytes / 1024 ** 2)} MB needed, ${Math.floor(free / 1024 ** 2)} MB free`);
  }

  const staging = path.join(dataDir, RESTORE_STAGING);
  rmSync(staging, { recursive: true, force: true });
  writeJsonAtomic(journalPath(dataDir), { phase: 'staging', backupId: manifest.id, stagedAt: now } satisfies RestoreJournal);
  try {
    mkdirSync(staging, { recursive: true });
    const source = backupDir(options.root, options.id);
    for (const entry of [manifest.database, ...manifest.files]) {
      const to = path.join(staging, ...entry.path.split('/'));
      if (!inside(staging, to)) throw new BackupError('unsafe_path', 'a backup entry leaves the restore folder');
      const from = path.join(source, ...entry.path.split('/'));
      if (!lstatSync(from).isFile()) throw new BackupError('corrupt', `${entry.path}: not a regular file`);
      const copied = await copyWithHash(from, to);
      if (copied.size !== entry.size || copied.sha256 !== entry.sha256) throw new BackupError('corrupt', `${entry.path}: content changed while it was being restored`);
    }
    for (const tree of FILE_TREES) mkdirSync(path.join(staging, ...tree.split('/')), { recursive: true });

    const stagedDb = path.join(staging, DB_FILE);
    const copy = new Database(stagedDb);
    let counts: BackupCounts;
    try {
      copy.pragma('foreign_keys = ON');
      try {
        migrate(drizzle(copy), { migrationsFolder: options.migrationsFolder });
      } catch (error) {
        throw new BackupError('migration', `the backup's database could not be upgraded to this version: ${error instanceof Error ? error.message.slice(0, 200) : 'unknown error'}`);
      }
      if (copy.pragma('integrity_check', { simple: true }) !== 'ok') throw new BackupError('corrupt', 'the restored database failed its integrity check');
      if (schemaLevelOf(copy).level !== application) throw new BackupError('migration', 'the restored database is not at the current schema level');
      counts = countData(copy);
      copy.pragma('journal_mode = DELETE');
    } finally {
      copy.close();
    }
    writeJsonAtomic(journalPath(dataDir), { phase: 'staged', backupId: manifest.id, stagedAt: now, counts } satisfies RestoreJournal);
    return { backupId: manifest.id, stagedAt: now, counts };
  } catch (error) {
    rmSync(staging, { recursive: true, force: true });
    rmSync(journalPath(dataDir), { force: true });
    throw error;
  }
}

export function pendingRestore(dataDir: string): PendingRestore | undefined {
  const journal = readJournal(dataDir);
  if (!journal || journal.phase !== 'staged' || !journal.counts) return undefined;
  return { backupId: journal.backupId, stagedAt: journal.stagedAt, counts: journal.counts };
}

/** Withdraws a prepared restore before it was applied. */
export function cancelPendingRestore(dataDir: string, now: number = Date.now()): boolean {
  const journal = readJournal(dataDir);
  if (!journal || (journal.phase !== 'staged' && journal.phase !== 'staging')) return false;
  rmSync(path.join(path.resolve(dataDir), RESTORE_STAGING), { recursive: true, force: true });
  rmSync(journalPath(dataDir), { force: true });
  writeJsonAtomic(path.join(path.resolve(dataDir), RESTORE_RESULT), { outcome: 'cancelled', backupId: journal.backupId, at: now } satisfies RestoreResult);
  return true;
}

export function lastRestore(dataDir: string): RestoreResult | undefined {
  const raw = readJsonFile(path.join(path.resolve(dataDir), RESTORE_RESULT)) as RestoreResult | undefined;
  return raw && typeof raw === 'object' && typeof raw.backupId === 'string' ? raw : undefined;
}

// ---------------------------------------------------------------------------
// Restore: apply (at start, before the database is opened)
// ---------------------------------------------------------------------------

/** What is swapped, as [path relative to the data folder / staging folder / safety backup]. The database comes last. */
function swapItems(dataDir: string, dbPath: string): Array<{ live: string; name: string }> {
  return [...FILE_TREES.map((tree) => ({ live: path.join(dataDir, ...tree.split('/')), name: tree })), { live: dbPath, name: DB_FILE }];
}

function move(from: string, to: string): void {
  mkdirSync(path.dirname(to), { recursive: true });
  renameSync(from, to);
}

function rollback(dataDir: string, dbPath: string, journal: RestoreJournal): void {
  if (!journal.safetyDir) return;
  const safety = path.join(defaultBackupRoot(dataDir), journal.safetyDir);
  for (const item of swapItems(dataDir, dbPath)) {
    const saved = path.join(safety, ...item.name.split('/'));
    if (!existsSync(saved)) continue; // this item was never moved away
    rmSync(item.live, { recursive: true, force: true });
    if (item.name === DB_FILE) for (const suffix of ['-wal', '-shm', '-journal']) rmSync(item.live + suffix, { force: true });
    move(saved, item.live);
  }
  rmSync(safety, { recursive: true, force: true });
}

function finalizeSafetyBackup(dataDir: string, journal: RestoreJournal, appVersion: string, now: number): void {
  if (!journal.safetyDir || !journal.safetyId) return;
  const root = defaultBackupRoot(dataDir);
  const work = path.join(root, journal.safetyDir);
  if (!existsSync(work)) return;
  const dbFile = path.join(work, DB_FILE);
  let counts: BackupCounts = { conversations: 0, messages: 0, memories: 0, projects: 0, documents: 0, artifacts: 0 };
  let schema: { level: number; newest: number | null } = { level: 0, newest: null };
  let skip = new Set<string>();
  if (existsSync(dbFile)) {
    const copy = new Database(dbFile);
    try {
      skip = purgeTemporary(copy);
      counts = countData(copy);
      schema = schemaLevelOf(copy);
    } finally {
      copy.close();
    }
  } else {
    // There was no database yet (a restore into a new installation): keep an empty one so the folder is a valid backup.
    new Database(dbFile).close();
  }
  for (const relative of skip) rmSync(path.join(work, ...relative.split('/')), { recursive: true, force: true });
  const files = FILE_TREES.flatMap((tree) => walk(work, path.join(work, ...tree.split('/')), new Set())).map((relative) => ({
    path: relative,
    ...sha256FileSync(path.join(work, ...relative.split('/'))),
  }));
  const database: BackupFileEntry = { path: DB_FILE, ...sha256FileSync(dbFile) };
  const manifest: BackupManifest = {
    format: BACKUP_FORMAT,
    formatVersion: BACKUP_FORMAT_VERSION,
    id: journal.safetyId,
    kind: 'pre-restore',
    createdAt: now,
    appVersion,
    schema,
    counts,
    database,
    files,
    totalBytes: database.size + files.reduce((sum, f) => sum + f.size, 0),
  };
  writeJsonAtomic(path.join(work, MANIFEST_FILE), manifest);
  renameSync(work, backupDir(root, journal.safetyId));
}

export interface ApplyRestoreOptions {
  dataDir: string;
  /** Path of the application's database file. */
  dbPath: string;
  appVersion: string;
  now?: () => number;
  /** Tests only: called after each item was swapped, to simulate an interruption. */
  afterItem?: (name: string) => void;
}

/**
 * Applies a prepared restore, or cleans up after an interrupted one. Must
 * run before the database is opened and while nothing else uses the data
 * folder. Synchronous on purpose: the caller opens the database right after.
 *
 * The data being replaced is MOVED into `backups/…pre-restore…` (same disk,
 * so no copy and no extra space) and becomes an ordinary backup. If the
 * process stops mid-swap, the next call moves it back.
 */
export function applyPendingRestore(options: ApplyRestoreOptions): RestoreResult | undefined {
  const now = (options.now ?? Date.now)();
  const dataDir = path.resolve(options.dataDir);
  const dbPath = path.resolve(options.dbPath);
  const journal = readJournal(dataDir);
  const staging = path.join(dataDir, RESTORE_STAGING);
  const record = (result: RestoreResult): RestoreResult => {
    writeJsonAtomic(path.join(dataDir, RESTORE_RESULT), result);
    return result;
  };

  if (!journal) {
    // No journal: a staging folder without one is debris.
    if (existsSync(staging)) rmSync(staging, { recursive: true, force: true });
    return undefined;
  }
  if (journal.phase === 'staging') {
    rmSync(staging, { recursive: true, force: true });
    rmSync(journalPath(dataDir), { force: true });
    return undefined;
  }
  if (journal.phase === 'swapping') {
    rollback(dataDir, dbPath, journal);
    rmSync(staging, { recursive: true, force: true });
    rmSync(journalPath(dataDir), { force: true });
    return record({ outcome: 'rolled_back', backupId: journal.backupId, at: now, detail: 'the restore was interrupted; the previous data was put back' });
  }
  if (journal.phase === 'swapped') {
    finalizeSafetyBackup(dataDir, journal, options.appVersion, now);
    rmSync(staging, { recursive: true, force: true });
    rmSync(journalPath(dataDir), { force: true });
    return record({ outcome: 'restored', backupId: journal.backupId, at: now, ...(journal.safetyId ? { safetyBackupId: journal.safetyId } : {}) });
  }

  // phase === 'staged'
  if (!existsSync(path.join(staging, DB_FILE))) {
    rmSync(staging, { recursive: true, force: true });
    rmSync(journalPath(dataDir), { force: true });
    return record({ outcome: 'rolled_back', backupId: journal.backupId, at: now, detail: 'the prepared restore was incomplete; nothing was changed' });
  }

  // Fold the write-ahead log into the database file so the file alone is the whole database.
  if (existsSync(dbPath)) {
    const current = new Database(dbPath);
    try {
      current.pragma('wal_checkpoint(TRUNCATE)');
      current.pragma('journal_mode = DELETE');
    } finally {
      current.close();
    }
    for (const suffix of ['-wal', '-shm']) rmSync(dbPath + suffix, { force: true });
  }

  const safetyId = newId(now);
  const swapping: RestoreJournal = { ...journal, phase: 'swapping', safetyId, safetyDir: `${DIR_PREFIX}${safetyId}${PARTIAL_SUFFIX}-restore` };
  const safety = path.join(defaultBackupRoot(dataDir), swapping.safetyDir!);
  mkdirSync(safety, { recursive: true });
  writeJsonAtomic(journalPath(dataDir), swapping);
  try {
    for (const item of swapItems(dataDir, dbPath)) {
      if (existsSync(item.live)) move(item.live, path.join(safety, ...item.name.split('/')));
      const staged = path.join(staging, ...item.name.split('/'));
      if (existsSync(staged)) move(staged, item.live);
      options.afterItem?.(item.name);
    }
  } catch (error) {
    // Tests only: behave as if the process had stopped here.
    if ((error as { simulatedCrash?: boolean } | null)?.simulatedCrash) throw error;
    rollback(dataDir, dbPath, swapping);
    rmSync(staging, { recursive: true, force: true });
    rmSync(journalPath(dataDir), { force: true });
    return record({ outcome: 'rolled_back', backupId: journal.backupId, at: now, detail: `the restore could not be applied; the previous data was put back (${(error as NodeJS.ErrnoException | null)?.code ?? 'error'})` });
  }
  writeJsonAtomic(journalPath(dataDir), { ...swapping, phase: 'swapped' } satisfies RestoreJournal);
  finalizeSafetyBackup(dataDir, swapping, options.appVersion, now);
  rmSync(staging, { recursive: true, force: true });
  rmSync(journalPath(dataDir), { force: true });
  return record({ outcome: 'restored', backupId: journal.backupId, safetyBackupId: safetyId, at: now });
}
