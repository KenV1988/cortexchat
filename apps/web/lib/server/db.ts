import 'server-only';
import path from 'node:path';
import { applyPendingRestore, createDb, defaultBackupRoot, removeInterruptedBackups, type Db } from '@cortexchat/db';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import { processState, recordOpenedDatabase } from './processState';

/** Written into backup descriptions. */
export const APP_VERSION = process.env.CORTEXCHAT_VERSION ?? '0.1.0';

const state = processState<{ db: Db | undefined }>('db', () => ({ db: undefined }));

// Deliberately NOT `new URL('...', import.meta.url)` — webpack (which bundles
// Next's server routes) treats that exact pattern as a static asset
// reference and tries to resolve it at build time, which breaks here since
// this points at a directory of .sql files, not a bundlable module. Node's
// process.cwd() is stable and correct for both `next dev`/`next start`
// (invoked from apps/web) and Docker (which sets DB_MIGRATIONS_DIR explicitly).
export function migrationsFolder(): string {
  return process.env.DB_MIGRATIONS_DIR ?? path.resolve(process.cwd(), '../../packages/db/drizzle');
}

/**
 * Process-wide singleton DB connection. Migrations run once at first
 * access so `next dev` / a fresh container start always boots against an
 * up-to-date schema with zero manual steps.
 */
export function getDb(): Db {
  if (state.db) return state.db;

  const dbPath = process.env.DATABASE_PATH ?? './data/cortexchat.sqlite';
  // --- backup/restore: before the database is opened ---
  // A restore prepared in Settings is applied here; an interrupted one is rolled back; half-written backups are removed.
  try {
    const dataDir = path.dirname(path.resolve(dbPath));
    const applied = applyPendingRestore({ dataDir, dbPath, appVersion: APP_VERSION });
    if (applied) console.log(`[backup] restore of ${applied.backupId}: ${applied.outcome}`);
    removeInterruptedBackups(defaultBackupRoot(dataDir));
  } catch (error) {
    console.error('[backup] could not apply or clean up a restore:', error instanceof Error ? error.message : error);
  }
  // --- end backup/restore ---
  const { db } = createDb(dbPath);
  recordOpenedDatabase(db.$client);
  migrate(db, { migrationsFolder: migrationsFolder() });

  state.db = db;
  return db;
}
