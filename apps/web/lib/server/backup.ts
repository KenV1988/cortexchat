import 'server-only';
import {
  BackupError,
  SettingsStore,
  assertBackupDestination,
  cancelPendingRestore,
  createBackup,
  defaultBackupRoot,
  deleteBackup,
  lastRestore,
  listBackups,
  pendingRestore,
  previewRestore,
  pruneBackups,
  removeInterruptedBackups,
  stageRestore,
  verifyBackup,
  type BackupKind,
  type BackupManifest,
  type BackupSummary,
  type PendingRestore,
  type RestorePreview,
  type RestoreResult,
  type SqliteHandle,
  type VerifyResult,
} from '@cortexchat/db';
import { z } from 'zod';
import { APP_VERSION, getDb, migrationsFolder } from './db';
import { PublicError } from './http';
import { dataDir } from './knowledge';
import { processState } from './processState';

/**
 * Backup and restore, wired into this process. The work itself is in
 * `@cortexchat/db` (backup.ts); this file adds the settings, the lock that
 * keeps two backups from running at once and the user-facing errors.
 *
 * Secrets are never part of a backup: only the database and the stored
 * document and generated-file folders are read.
 */

const SETTINGS_KEY = 'backup';

export const backupSettingsSchema = z
  .object({
    /** Make backups by themselves. Off unless the user switches it on. */
    scheduleEnabled: z.boolean().default(false),
    intervalHours: z.number().int().min(1).max(24 * 90).default(24),
    /** Keep at most this many automatic backups. 0: no limit. */
    keepCount: z.number().int().min(0).max(365).default(10),
    /** Remove automatic backups older than this many days. 0: no limit. */
    keepDays: z.number().int().min(0).max(3650).default(0),
    /** A folder chosen by the user; null: `backups` inside the data folder. */
    directory: z.string().max(1024).nullable().default(null),
  })
  .strict();

export type BackupSettings = z.infer<typeof backupSettingsSchema>;
export const backupSettingsPatchSchema = backupSettingsSchema.partial().strict();

const state = processState<{ running: boolean; lastScheduledAt: number | undefined; lastError: string | undefined }>('backup', () => ({
  running: false,
  lastScheduledAt: undefined,
  lastError: undefined,
}));

function sqlite(): SqliteHandle {
  return (getDb() as unknown as { $client: SqliteHandle }).$client;
}

export function getBackupSettings(): BackupSettings {
  const parsed = backupSettingsSchema.safeParse(new SettingsStore(getDb()).get(SETTINGS_KEY) ?? {});
  return parsed.success ? parsed.data : backupSettingsSchema.parse({});
}

export function updateBackupSettings(patch: z.infer<typeof backupSettingsPatchSchema>): BackupSettings {
  const next = backupSettingsSchema.parse({ ...getBackupSettings(), ...Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined)) });
  if (next.directory !== null) next.directory = guard(() => assertBackupDestination(dataDir(), next.directory!));
  new SettingsStore(getDb()).set(SETTINGS_KEY, next);
  return next;
}

/** The folder backups are written to and listed from. */
export function backupRoot(): string {
  const chosen = getBackupSettings().directory;
  return chosen ?? defaultBackupRoot(dataDir());
}

const STATUS: Record<BackupError['code'], number> = {
  not_found: 404,
  invalid_id: 400,
  invalid_manifest: 422,
  unsafe_path: 422,
  corrupt: 422,
  newer_schema: 409,
  confirmation: 409,
  destination: 400,
  disk_space: 507,
  busy: 409,
  migration: 422,
};

function toPublic(error: unknown): unknown {
  return error instanceof BackupError ? new PublicError(error.message, STATUS[error.code]) : error;
}

function guard<T>(fn: () => T): T {
  try {
    return fn();
  } catch (error) {
    throw toPublic(error);
  }
}

async function guardAsync<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (error) {
    throw toPublic(error);
  }
}

async function exclusive<T>(fn: () => Promise<T>): Promise<T> {
  if (state.running) throw new PublicError('A backup or restore is already in progress.', 409);
  state.running = true;
  try {
    return await fn();
  } finally {
    state.running = false;
  }
}

export interface BackupOverview {
  /** Where backups are kept. Shown to the user of this computer only; never part of a diagnostics report. */
  directory: string;
  usingDefaultDirectory: boolean;
  backups: BackupSummary[];
  running: boolean;
  settings: BackupSettings;
  /** A restore that was prepared and takes effect when the application is started again. */
  pendingRestore: PendingRestore | null;
  lastRestore: RestoreResult | null;
  lastScheduledError: string | null;
}

export function backupOverview(): BackupOverview {
  const settings = getBackupSettings();
  return {
    directory: backupRoot(),
    usingDefaultDirectory: settings.directory === null,
    backups: listBackups(backupRoot()),
    running: state.running,
    settings,
    pendingRestore: pendingRestore(dataDir()) ?? null,
    lastRestore: lastRestore(dataDir()) ?? null,
    lastScheduledError: state.lastError ?? null,
  };
}

export function runBackup(kind: BackupKind): Promise<BackupManifest> {
  return exclusive(() => guardAsync(() => createBackup({ sqlite: sqlite(), dataDir: dataDir(), root: backupRoot(), kind, appVersion: APP_VERSION })));
}

export function verify(id: string): VerifyResult {
  return guard(() => verifyBackup(backupRoot(), id));
}

export function preview(id: string): RestorePreview {
  return guard(() => previewRestore({ root: backupRoot(), id, current: sqlite(), migrationsFolder: migrationsFolder() }));
}

export function remove(id: string): void {
  if (pendingRestore(dataDir())?.backupId === id) cancelPendingRestore(dataDir());
  guard(() => deleteBackup(backupRoot(), id));
}

export function prepareRestore(id: string, confirm: string): Promise<PendingRestore> {
  return exclusive(() => guardAsync(() => stageRestore({ root: backupRoot(), id, dataDir: dataDir(), migrationsFolder: migrationsFolder(), confirm })));
}

export function cancelRestore(): boolean {
  return cancelPendingRestore(dataDir());
}

/**
 * The scheduled backup, run by the job queue. Returns when the next one is
 * due, or undefined when the schedule is off.
 */
export async function runScheduledBackup(now: number = Date.now()): Promise<number | undefined> {
  const settings = getBackupSettings();
  if (!settings.scheduleEnabled) return undefined;
  const interval = settings.intervalHours * 3_600_000;
  const newest = listBackups(backupRoot()).find((b) => b.readable && b.kind === 'scheduled');
  const due = (newest?.createdAt ?? 0) + interval;
  if (due > now) return due;
  removeInterruptedBackups(backupRoot());
  try {
    await runBackup('scheduled');
    state.lastError = undefined;
  } catch (error) {
    state.lastError = error instanceof Error ? error.message.slice(0, 300) : 'the scheduled backup failed';
    throw error;
  }
  state.lastScheduledAt = now;
  pruneBackups(backupRoot(), { keepCount: settings.keepCount, keepDays: settings.keepDays }, now);
  return now + interval;
}
