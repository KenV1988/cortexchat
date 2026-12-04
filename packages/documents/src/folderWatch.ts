import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, watch, writeFileSync, type FSWatcher } from 'node:fs';
import path from 'node:path';
import type { FolderManifest } from './pipeline.js';

/**
 * Optional watching of approved folders.
 *
 * The watcher reads nothing. It only notices that *something* changed
 * under an approved folder and, once the changes have settled, reports the
 * folder as needing a sync pass. The pass itself (`DocumentPipeline
 * .syncFolder`) applies every rule again: the folder is re-checked, links
 * are not followed, secret files and excluded paths are skipped.
 *
 * Change notices come from the operating system through Node's `fs.watch`.
 * Where that is unavailable or fails (some network drives, a folder that
 * disappeared), the folder falls back to the periodic re-scan that the
 * application schedules anyway.
 */

export const FOLDER_WATCH_LIMITS = {
  /** Folders watched at the same time. */
  maxWatchedFolders: 20,
  /** Files looked at per folder; beyond this the scan stops and says so. */
  maxFiles: 5000,
  /** Folder levels below the approved folder. */
  maxDepth: 12,
  /** New or changed files stored per pass; the rest waits for the next pass. */
  maxIngestPerPass: 50,
  /** Quiet time after the last change before a pass is requested. */
  debounceMs: 2000,
  /** A steady stream of changes still leads to a pass after this long. */
  maxWaitMs: 30_000,
  /** Every watched folder is re-scanned this often, whether or not a change was noticed. */
  rescanIntervalMs: 15 * 60_000,
  /** Pause between passes while files are still waiting. */
  continueDelayMs: 5000,
} as const;

export type FolderWatchMode = 'events' | 'polling';

export interface FolderWatcherOptions {
  /** Called once per burst of changes, after they settled. */
  onChange: (folderId: string) => void;
  debounceMs?: number;
  maxWaitMs?: number;
  /** Replaces `fs.watch` in tests. */
  watch?: typeof watch;
}

interface Watched {
  rootPath: string;
  watcher: FSWatcher | undefined;
  mode: FolderWatchMode;
  timer: ReturnType<typeof setTimeout> | undefined;
  firstEventAt: number | undefined;
  lastEventAt: number | undefined;
}

/** Names whose changes never matter: they are never indexed. */
const IGNORED_SEGMENT = /^(\.|~\$)|^(node_modules|dist|build|__pycache__|venv|target)$/i;

export class FolderWatcher {
  private readonly watched = new Map<string, Watched>();
  private readonly debounceMs: number;
  private readonly maxWaitMs: number;
  private readonly watchFn: typeof watch;

  constructor(private readonly options: FolderWatcherOptions) {
    this.debounceMs = options.debounceMs ?? FOLDER_WATCH_LIMITS.debounceMs;
    this.maxWaitMs = options.maxWaitMs ?? FOLDER_WATCH_LIMITS.maxWaitMs;
    this.watchFn = options.watch ?? watch;
  }

  /** Makes the set of watched folders exactly `folders`: new ones are watched, the others released. */
  set(folders: ReadonlyArray<{ id: string; rootPath: string }>): void {
    const wanted = new Map(folders.slice(0, FOLDER_WATCH_LIMITS.maxWatchedFolders).map((f) => [f.id, f.rootPath]));
    for (const [id, entry] of this.watched) {
      if (wanted.get(id) !== entry.rootPath) this.release(id);
    }
    for (const [id, rootPath] of wanted) {
      if (!this.watched.has(id)) this.attach(id, rootPath);
    }
  }

  private attach(id: string, rootPath: string): void {
    const entry: Watched = { rootPath, watcher: undefined, mode: 'polling', timer: undefined, firstEventAt: undefined, lastEventAt: undefined };
    this.watched.set(id, entry);
    try {
      // `persistent: false`: a watcher never keeps the application running.
      const watcher = this.watchFn(rootPath, { recursive: true, persistent: false }, (_event, filename) => {
        const name = typeof filename === 'string' ? filename : '';
        if (name && name.split(/[\\/]/).some((part) => IGNORED_SEGMENT.test(part))) return;
        this.touch(id);
      });
      watcher.on('error', () => this.degrade(id));
      entry.watcher = watcher;
      entry.mode = 'events';
    } catch {
      // No change notices for this folder; the periodic re-scan still covers it.
      entry.mode = 'polling';
    }
  }

  private degrade(id: string): void {
    const entry = this.watched.get(id);
    if (!entry) return;
    try {
      entry.watcher?.close();
    } catch {
      /* already closed */
    }
    entry.watcher = undefined;
    entry.mode = 'polling';
  }

  /** Records a change and (re)starts the quiet-time timer. A burst of changes leads to one call. */
  private touch(id: string): void {
    const entry = this.watched.get(id);
    if (!entry) return;
    const now = Date.now();
    entry.lastEventAt = now;
    entry.firstEventAt ??= now;
    if (entry.timer) clearTimeout(entry.timer);
    const wait = Math.max(0, Math.min(this.debounceMs, entry.firstEventAt + this.maxWaitMs - now));
    entry.timer = setTimeout(() => {
      entry.timer = undefined;
      entry.firstEventAt = undefined;
      if (this.watched.get(id) === entry) this.options.onChange(id);
    }, wait);
    entry.timer.unref?.();
  }

  private release(id: string): void {
    const entry = this.watched.get(id);
    if (!entry) return;
    if (entry.timer) clearTimeout(entry.timer);
    try {
      entry.watcher?.close();
    } catch {
      /* already closed */
    }
    this.watched.delete(id);
  }

  /** How a folder is being watched, or undefined when it is not. */
  status(id: string): { mode: FolderWatchMode; lastChangeAt?: number; pending: boolean } | undefined {
    const entry = this.watched.get(id);
    if (!entry) return undefined;
    return { mode: entry.mode, ...(entry.lastEventAt ? { lastChangeAt: entry.lastEventAt } : {}), pending: entry.timer !== undefined };
  }

  ids(): string[] {
    return [...this.watched.keys()];
  }

  close(): void {
    for (const id of [...this.watched.keys()]) this.release(id);
  }
}

// ---------------------------------------------------------------------------
// The manifest: what the last pass saw. A cache — losing it only means the
// next pass reads every file once to compare contents.
// ---------------------------------------------------------------------------

function manifestPath(dataDir: string, folderId: string): string {
  // The id is generated by the application; anything else is refused rather than used in a path.
  if (!/^[A-Za-z0-9-]{1,64}$/.test(folderId)) throw new Error('invalid folder id');
  return path.join(dataDir, 'cache', 'folder-sync', `${folderId}.json`);
}

export function loadFolderManifest(dataDir: string, folderId: string): FolderManifest {
  try {
    const parsed = JSON.parse(readFileSync(manifestPath(dataDir, folderId), 'utf8')) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const out: FolderManifest = {};
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
      const v = value as { size?: unknown; mtime?: unknown; sha256?: unknown } | null;
      if (v && typeof v.size === 'number' && typeof v.mtime === 'number' && (typeof v.sha256 === 'string' || v.sha256 === null)) out[key] = { size: v.size, mtime: v.mtime, sha256: v.sha256 };
    }
    return out;
  } catch {
    return {};
  }
}

export function saveFolderManifest(dataDir: string, folderId: string, manifest: FolderManifest): void {
  const file = manifestPath(dataDir, folderId);
  mkdirSync(path.dirname(file), { recursive: true });
  // Written beside the target and renamed, so an interrupted write never leaves half a file.
  const temporary = `${file}.${process.pid}.tmp`;
  writeFileSync(temporary, JSON.stringify(manifest));
  renameSync(temporary, file);
}

export function removeFolderManifest(dataDir: string, folderId: string): void {
  try {
    const file = manifestPath(dataDir, folderId);
    if (existsSync(file)) rmSync(file, { force: true });
  } catch {
    /* nothing to remove */
  }
}
