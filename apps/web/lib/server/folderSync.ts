import 'server-only';
import { SettingsStore, type Job } from '@cortexchat/db';
import {
  DocumentError,
  FOLDER_WATCH_LIMITS,
  FolderWatcher,
  loadFolderManifest,
  normalizeExclusions,
  removeFolderManifest,
  saveFolderManifest,
  type CollectionFolder,
  type FolderSyncResult,
} from '@cortexchat/documents';
import { getDb } from './db';
import { PublicError } from './http';
import { dataDir, documentLimits, enqueueDocument, getDocumentPipeline, getDocumentStore } from './knowledge';
import { processState } from './processState';
import { getScheduler, getSettings } from './runtime';

/**
 * Optional watching of approved folders.
 *
 * Off by default and switched on per folder. A watched folder is brought
 * up to date in the background: when the operating system reports a
 * change (after the changes settled), at a fixed interval, and once at
 * start. Every pass is a job in the durable queue, so it is retried with
 * backoff, survives a restart and never runs on the reply path.
 *
 * Only folders the user approved are ever watched or read; the pass itself
 * checks the folder again each time (see `DocumentPipeline.syncFolder`).
 *
 * The per-folder switch, the exclusion rules and the pause are kept in the
 * settings store. The file manifest (what the last pass saw) is a cache
 * file in the data directory.
 */

export const JOB_SYNC_FOLDER = 'sync_folder';
const SETTINGS_KEY = 'folderWatch';

export interface FolderWatchSettings {
  /** Watching is paused for every folder; nothing is forgotten. */
  paused: boolean;
  folders: Record<string, { watch: boolean; exclude: string[] }>;
}

interface WatchState {
  watcher: FolderWatcher | undefined;
  rescanTimer: ReturnType<typeof setInterval> | undefined;
  /** Injected by jobs.ts at start, so this module does not import the queue wiring. */
  enqueue: ((folderId: string, delayMs: number) => void) | undefined;
  removePending: ((folderIds: string[]) => void) | undefined;
  running: string | undefined;
}

const state = processState<WatchState>('folderWatch', () => ({ watcher: undefined, rescanTimer: undefined, enqueue: undefined, removePending: undefined, running: undefined }));

export function getFolderWatchSettings(): FolderWatchSettings {
  const raw = new SettingsStore(getDb()).get(SETTINGS_KEY) as Partial<FolderWatchSettings> | undefined;
  const folders: FolderWatchSettings['folders'] = {};
  if (raw?.folders && typeof raw.folders === 'object') {
    for (const [id, value] of Object.entries(raw.folders)) {
      if (!value || typeof value !== 'object') continue;
      folders[id] = { watch: value.watch === true, exclude: Array.isArray(value.exclude) ? normalizeExclusions(value.exclude.filter((p): p is string => typeof p === 'string')) : [] };
    }
  }
  return { paused: raw?.paused === true, folders };
}

function save(settings: FolderWatchSettings): void {
  new SettingsStore(getDb()).set(SETTINGS_KEY, settings);
}

export function folderOptions(folderId: string): { watch: boolean; exclude: string[] } {
  return getFolderWatchSettings().folders[folderId] ?? { watch: false, exclude: [] };
}

/** The folders that are approved, still registered and switched on. */
function watchedFolders(settings = getFolderWatchSettings()): CollectionFolder[] {
  return getDocumentStore()
    .listFolders()
    .filter((f) => settings.folders[f.id]?.watch === true)
    .slice(0, FOLDER_WATCH_LIMITS.maxWatchedFolders);
}

function active(settings = getFolderWatchSettings()): boolean {
  return !settings.paused && !getSettings().backgroundPaused;
}

function getWatcher(): FolderWatcher {
  return (state.watcher ??= new FolderWatcher({ onChange: (id) => requestFolderSync(id) }));
}

/** Brings the operating-system watchers in line with the settings. Safe to call at any time. */
export function reconcileFolderWatching(): void {
  const settings = getFolderWatchSettings();
  const registered = new Set(getDocumentStore().listFolders().map((f) => f.id));
  // Settings of folders that no longer exist (their collection was deleted) are dropped with their cache.
  const stale = Object.keys(settings.folders).filter((id) => !registered.has(id));
  if (stale.length) {
    for (const id of stale) {
      delete settings.folders[id];
      removeFolderManifest(dataDir(), id);
    }
    save(settings);
    state.removePending?.(stale);
  }
  const folders = active(settings) ? watchedFolders(settings) : [];
  getWatcher().set(folders.map((f) => ({ id: f.id, rootPath: f.rootPath })));
  if (folders.length && !state.rescanTimer) {
    state.rescanTimer = setInterval(() => {
      try {
        if (active()) for (const folder of watchedFolders()) requestFolderSync(folder.id);
      } catch (error) {
        console.warn('[folders] periodic re-scan could not be queued:', error instanceof Error ? error.message : error);
      }
    }, FOLDER_WATCH_LIMITS.rescanIntervalMs);
    state.rescanTimer.unref?.();
  } else if (!folders.length && state.rescanTimer) {
    clearInterval(state.rescanTimer);
    state.rescanTimer = undefined;
  }
}

/** Queues one background pass for a watched folder. A pass already waiting is not queued twice. */
export function requestFolderSync(folderId: string, delayMs = 0): void {
  state.enqueue?.(folderId, delayMs);
}

/** Called once at start by jobs.ts: connects the queue, starts watching and queues a catch-up pass for what changed while the application was closed. */
export function startFolderWatching(hooks: { enqueue: (folderId: string, delayMs: number) => void; removePending: (folderIds: string[]) => void }): void {
  state.enqueue = hooks.enqueue;
  state.removePending = hooks.removePending;
  try {
    reconcileFolderWatching();
    if (active()) for (const folder of watchedFolders()) requestFolderSync(folder.id, 30_000);
  } catch (error) {
    console.warn('[folders] watching could not be started:', error instanceof Error ? error.message : error);
  }
}

/** Tests and shutdown: releases every watcher and timer. */
export function stopFolderWatching(): void {
  state.watcher?.close();
  state.watcher = undefined;
  if (state.rescanTimer) clearInterval(state.rescanTimer);
  state.rescanTimer = undefined;
}

export function setFolderOptions(folderId: string, change: { watch?: boolean; exclude?: string[] }): { watch: boolean; exclude: string[] } {
  const settings = getFolderWatchSettings();
  const current = settings.folders[folderId] ?? { watch: false, exclude: [] };
  const next = { watch: change.watch ?? current.watch, exclude: change.exclude ? normalizeExclusions(change.exclude) : current.exclude };
  if (next.watch && !current.watch && watchedFolders(settings).length >= FOLDER_WATCH_LIMITS.maxWatchedFolders) {
    throw new PublicError(`At most ${FOLDER_WATCH_LIMITS.maxWatchedFolders} folders can be watched at the same time. Switch watching off for another folder first.`, 409);
  }
  settings.folders[folderId] = next;
  save(settings);
  reconcileFolderWatching();
  if (!next.watch) state.removePending?.([folderId]);
  // Switching on, or changing what is excluded, is followed by one pass.
  else if (active(settings) && (!current.watch || change.exclude)) requestFolderSync(folderId);
  return next;
}

export function setFolderWatchPaused(paused: boolean): void {
  const settings = getFolderWatchSettings();
  settings.paused = paused;
  save(settings);
  reconcileFolderWatching();
  if (paused) state.removePending?.(Object.keys(settings.folders));
  else if (active(settings)) for (const folder of watchedFolders(settings)) requestFolderSync(folder.id);
}

/** A folder's approval was withdrawn: its switch, rules, cache and waiting passes go with it. */
export function forgetFolder(folderId: string): void {
  const settings = getFolderWatchSettings();
  if (settings.folders[folderId]) {
    delete settings.folders[folderId];
    save(settings);
  }
  removeFolderManifest(dataDir(), folderId);
  state.removePending?.([folderId]);
  reconcileFolderWatching();
}

/**
 * One sync pass with this folder's exclusion rules and the incremental
 * manifest. `bounded` (background passes) stores at most a fixed number of
 * new files per pass; a pass the user asked for is not bounded that way.
 */
export async function runFolderSync(folderId: string, options: { bounded: boolean; signal?: AbortSignal }): Promise<FolderSyncResult> {
  const { exclude } = folderOptions(folderId);
  const result = await getDocumentPipeline().syncFolder(folderId, {
    exclude,
    maxFiles: FOLDER_WATCH_LIMITS.maxFiles,
    maxDepth: FOLDER_WATCH_LIMITS.maxDepth,
    manifest: loadFolderManifest(dataDir(), folderId),
    ...(options.bounded ? { maxIngest: FOLDER_WATCH_LIMITS.maxIngestPerPass } : {}),
    ...(options.signal ? { signal: options.signal } : {}),
  });
  if (result.manifest) saveFolderManifest(dataDir(), folderId, result.manifest);
  for (const id of result.queued) enqueueDocument(id);
  return result;
}

/** The queue handler. Settings are read again here: they may have changed since the pass was queued. */
export async function syncFolderJob(job: Job): Promise<void> {
  const folderId = (job.payload as { folderId?: unknown } | null)?.folderId;
  if (typeof folderId !== 'string') return;
  const settings = getFolderWatchSettings();
  if (!active(settings) || settings.folders[folderId]?.watch !== true) return;
  if (!getDocumentStore().getFolder(folderId)) return;
  state.running = folderId;
  try {
    // Background priority: a chat reply goes first, and a pass interrupted by one stops between files and is run again.
    const result = await getScheduler().run('background', (signal) => runFolderSync(folderId, { bounded: true, signal }), { label: 'folder sync' });
    if (result.more) requestFolderSync(folderId, FOLDER_WATCH_LIMITS.continueDelayMs);
  } catch (error) {
    // The folder is gone, unplugged or no longer allowed: recorded on the folder (by the pipeline) and tried again at the next re-scan. Nothing was removed.
    if (error instanceof DocumentError && (error.code === 'folder_refused' || error.code === 'missing')) return;
    throw error;
  } finally {
    state.running = undefined;
  }
}

export interface FolderWatchStatus {
  watch: boolean;
  exclude: string[];
  /** 'events': the operating system reports changes. 'polling': only the periodic re-scan. 'off': not watched now. */
  mode: 'events' | 'polling' | 'off';
  /** A change was noticed and a pass is waiting for the changes to settle. */
  changePending: boolean;
  syncing: boolean;
  lastChangeAt?: number;
}

export function folderWatchStatus(folderId: string): FolderWatchStatus {
  const options = folderOptions(folderId);
  const live = state.watcher?.status(folderId);
  return {
    ...options,
    mode: live?.mode ?? 'off',
    changePending: live?.pending ?? false,
    syncing: state.running === folderId,
    ...(live?.lastChangeAt ? { lastChangeAt: live.lastChangeAt } : {}),
  };
}

/** A folder as the API returns it: the stored row plus its watch settings and live state. */
export function presentFolder(folder: CollectionFolder) {
  return { ...folder, watching: folderWatchStatus(folder.id) };
}

export function folderWatchOverview() {
  const settings = getFolderWatchSettings();
  const folders = getDocumentStore().listFolders();
  return {
    paused: settings.paused,
    /** Background work as a whole is paused in Settings; watching waits with it. */
    backgroundPaused: getSettings().backgroundPaused,
    watchedCount: folders.filter((f) => settings.folders[f.id]?.watch === true).length,
    limits: { ...FOLDER_WATCH_LIMITS, maxFileBytes: documentLimits().maxFileBytes },
    folders: folders.map(presentFolder),
  };
}
