import { promises as fs } from 'node:fs';
import os from 'node:os';
import nodePath from 'node:path';
import { ToolError, type Workspace } from './types.js';

/**
 * Workspace authorization: turns a path a model asked for into a path the
 * application is willing to touch, or refuses.
 *
 * Two layers, both required:
 *  1. lexical — the text of the path (no device paths, no UNC, no drive
 *     changes, no "..", no alternate data streams) — pure and testable for
 *     Windows on any machine;
 *  2. real — after resolving symbolic links and Windows junctions with the
 *     operating system, the target must still be inside the workspace.
 */

type PathImpl = Pick<typeof nodePath, 'resolve' | 'relative' | 'isAbsolute' | 'sep' | 'normalize' | 'basename' | 'dirname' | 'parse'>;

export type PathRefusal =
  | 'empty'
  | 'null_byte'
  | 'unc_path'
  | 'device_path'
  | 'drive_relative'
  | 'other_drive'
  | 'alternate_stream'
  | 'reserved_name'
  | 'outside_workspace'
  | 'link_escape'
  | 'protected_file'
  | 'too_long';

const WINDOWS_RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9]|conin\$|conout\$)(\.|$)/i;

/**
 * Files that hold credentials or control what runs. Never read or written
 * through a tool, even inside an approved workspace.
 */
const PROTECTED_NAMES: RegExp[] = [
  // .env and its variants; the committed templates (.env.example…) hold no secrets.
  /^\.env(\.(?!(?:example|sample|template|dist)$).+)?$/i,
  /^\.netrc$/i,
  /^_netrc$/i,
  /^\.npmrc$/i,
  /^\.pypirc$/i,
  /^\.git-credentials$/i,
  /^credentials(\.json|\.ya?ml|\.ini)?$/i,
  /^secrets?(\.json|\.ya?ml|\.ini|\.env)?$/i,
  /^id_(rsa|dsa|ecdsa|ed25519)(\.pub)?$/i,
  /\.(pem|key|pfx|p12|kdbx|keystore|jks)$/i,
  /^(ntuser\.dat|sam|security)$/i,
];
const PROTECTED_DIRS: RegExp[] = [/^\.ssh$/i, /^\.aws$/i, /^\.azure$/i, /^\.gnupg$/i, /^\.kube$/i, /^\.docker$/i, /^\.config$/i];
/** Inside `.git`, only these are off limits: they decide what code git runs and where it sends data. */
/**
 * Everything git reads as configuration is protected: the whole `.git`
 * folder (config, hooks, commondir, alternates, info/attributes …) and a
 * `.git` file (`gitdir: …`). Planting any of them would let a repository
 * decide which program git starts.
 */
const PROTECTED_GIT_SEGMENT = /^\.git$/i;

function segments(relative: string): string[] {
  return relative.split(/[\\/]+/).filter(Boolean);
}

/** Whether a path inside a workspace names a credential or execution-control file. */
export function isProtectedPath(relative: string): boolean {
  const parts = segments(relative);
  if (parts.some((p) => PROTECTED_GIT_SEGMENT.test(p))) return true;
  const last = parts[parts.length - 1] ?? '';
  if (PROTECTED_NAMES.some((re) => re.test(last))) return true;
  return parts.slice(0, -1).some((p) => PROTECTED_DIRS.some((re) => re.test(p))) || PROTECTED_DIRS.some((re) => re.test(last));
}

export type LexicalResult = { ok: true; absolute: string; relative: string } | { ok: false; reason: PathRefusal };

/**
 * The text-only check. `windows` selects Windows rules regardless of the
 * machine the code runs on, so they are tested on Linux too.
 */
export function checkPathLexically(root: string, requested: string, options: { windows: boolean; allowProtected?: boolean }): LexicalResult {
  const path: PathImpl = options.windows ? nodePath.win32 : nodePath.posix;
  const raw = requested.trim();
  if (raw === '') return { ok: false, reason: 'empty' };
  if (raw.includes('\0')) return { ok: false, reason: 'null_byte' };
  if (raw.length > 1024) return { ok: false, reason: 'too_long' };

  if (options.windows) {
    const slashed = raw.replace(/\//g, '\\');
    // \\?\C:\…, \\.\PhysicalDrive0, \??\… : bypass normal path parsing altogether.
    if (/^\\\\[?.]\\/.test(slashed) || /^\\\?\?\\/.test(slashed)) return { ok: false, reason: 'device_path' };
    // \\server\share : another machine.
    if (/^\\\\/.test(slashed)) return { ok: false, reason: 'unc_path' };
    // C:foo — relative to the current directory of drive C, not to the workspace.
    if (/^[a-zA-Z]:(?![\\/])/.test(raw)) return { ok: false, reason: 'drive_relative' };
    // \foo — relative to the root of the current drive.
    if (/^\\(?!\\)/.test(slashed) && !/^[a-zA-Z]:/.test(raw)) return { ok: false, reason: 'outside_workspace' };
    // file.txt:stream — NTFS alternate data stream. A colon is legal only after the drive letter.
    if (/:/.test(raw.replace(/^[a-zA-Z]:/, ''))) return { ok: false, reason: 'alternate_stream' };
    if (segments(slashed.replace(/^[a-zA-Z]:/, '')).some((s) => s !== '.' && s !== '..' && (WINDOWS_RESERVED.test(s) || /[. ]$/.test(s)))) {
      // CON, NUL, COM1…; and names ending in a dot or space, which Windows silently strips ("secret.txt." opens "secret.txt").
      return { ok: false, reason: 'reserved_name' };
    }
    const rootDrive = path.parse(root).root.toLowerCase();
    // Compared with backslashes: git prints "C:/Users/…", whose root "C:/" is the same drive as "C:\" (found on Windows).
    if (path.isAbsolute(raw) && path.parse(slashed).root.toLowerCase() !== rootDrive.replace(/\//g, '\\')) return { ok: false, reason: 'other_drive' };
  } else if (/^\/\//.test(raw)) {
    return { ok: false, reason: 'unc_path' };
  }

  const absolute = path.resolve(root, raw);
  const relative = path.relative(root, absolute);
  const outside = relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative);
  // Windows compares names without regard to case; path.win32.relative already does.
  if (outside) return { ok: false, reason: 'outside_workspace' };
  if (!options.allowProtected && isProtectedPath(relative)) return { ok: false, reason: 'protected_file' };
  return { ok: true, absolute, relative: relative === '' ? '.' : relative.split(path.sep).join('/') };
}

const REFUSAL_TEXT: Record<PathRefusal, string> = {
  empty: 'no path was given',
  null_byte: 'the path contains a null byte',
  unc_path: 'network (UNC) paths are not allowed',
  device_path: 'device paths are not allowed',
  drive_relative: 'drive-relative paths are not allowed',
  other_drive: 'the path is on a different drive than the workspace',
  alternate_stream: 'alternate data streams are not allowed',
  reserved_name: 'the path uses a reserved or ambiguous Windows name',
  outside_workspace: 'the path is outside the approved workspace',
  link_escape: 'the path leads outside the approved workspace through a link',
  protected_file: 'the file holds credentials or controls what is executed, and is not accessible to tools',
  too_long: 'the path is too long',
};

export function refusalMessage(reason: PathRefusal): string {
  return REFUSAL_TEXT[reason];
}

async function realpathOfDeepestExisting(target: string): Promise<{ real: string; rest: string[] }> {
  const rest: string[] = [];
  let current = target;
  for (;;) {
    try {
      // realpath follows symbolic links and, on Windows, directory junctions and mount points.
      return { real: await fs.realpath(current), rest };
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== 'ENOENT' && code !== 'ENOTDIR') throw error;
      const parent = nodePath.dirname(current);
      if (parent === current) throw error;
      rest.unshift(nodePath.basename(current));
      current = parent;
    }
  }
}

function inside(root: string, target: string, windows: boolean): boolean {
  const path = windows ? nodePath.win32 : nodePath.posix;
  const rel = path.relative(root, target);
  return !(rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel));
}

export interface ResolvedPath {
  /** The path to hand to the operating system. */
  absolute: string;
  /** Relative to the workspace root, with forward slashes; '.' for the root itself. */
  relative: string;
}

/**
 * Resolves `requested` inside `workspace`, or throws a ToolError. The
 * returned path is the real one, so a link cannot be swapped in between the
 * check and the use without also changing where the path points *inside*
 * the workspace.
 */
export async function resolveInWorkspace(workspace: Workspace, requested: string, options: { allowProtected?: boolean } = {}): Promise<ResolvedPath> {
  const windows = process.platform === 'win32';
  const lexical = checkPathLexically(workspace.rootPath, requested, { windows, ...(options.allowProtected ? { allowProtected: true } : {}) });
  if (!lexical.ok) throw new ToolError(refusalMessage(lexical.reason), lexical.reason);

  const realRoot = await fs.realpath(workspace.rootPath);
  const { real, rest } = await realpathOfDeepestExisting(lexical.absolute);
  const absolute = rest.length > 0 ? nodePath.join(real, ...rest) : real;
  if (!inside(realRoot, absolute, windows)) throw new ToolError(refusalMessage('link_escape'), 'link_escape');
  const relative = nodePath.relative(realRoot, absolute).split(nodePath.sep).join('/') || '.';
  // The real location decides, too: a harmless name linked to a credential file inside the workspace.
  if (!options.allowProtected && isProtectedPath(relative)) throw new ToolError(refusalMessage('protected_file'), 'protected_file');
  return { absolute, relative };
}

export type RootRefusal = 'not_absolute' | 'not_found' | 'not_directory' | 'filesystem_root' | 'home_directory' | 'system_directory' | 'credential_directory' | 'application_data' | 'network_path';

const POSIX_SYSTEM = ['/bin', '/boot', '/dev', '/etc', '/lib', '/lib64', '/proc', '/run', '/sbin', '/sys', '/usr', '/var'];
const WINDOWS_SYSTEM = [/^[a-z]:\\windows(\\|$)/i, /^[a-z]:\\program files( \(x86\))?(\\|$)/i, /^[a-z]:\\programdata(\\|$)/i, /^[a-z]:\\users\\[^\\]+\\appdata(\\|$)/i, /^[a-z]:\\\$recycle\.bin(\\|$)/i];

/** The text-only part of deciding whether a directory may become a workspace. Pure; Windows rules testable anywhere. */
export function checkWorkspaceRootLexically(candidate: string, options: { windows: boolean; home: string; protectedDirs?: string[] }): RootRefusal | undefined {
  const path = options.windows ? nodePath.win32 : nodePath.posix;
  const raw = candidate.trim();
  if (options.windows && /^[\\/]{2}/.test(raw)) return 'network_path';
  if (!options.windows && /^\/\//.test(raw)) return 'network_path';
  if (!path.isAbsolute(raw) || (options.windows && !/^[a-zA-Z]:[\\/]/.test(raw))) return 'not_absolute';
  const normal = path.resolve(raw);
  if (path.parse(normal).root === normal) return 'filesystem_root';
  const same = (a: string, b: string) => (options.windows ? a.toLowerCase() === b.toLowerCase() : a === b);
  const home = path.resolve(options.home);
  // The home directory itself, or anything above it, would expose every project and every credential store.
  if (same(normal, home) || inside(normal, home, options.windows)) return 'home_directory';
  if (options.windows ? WINDOWS_SYSTEM.some((re) => re.test(normal)) : POSIX_SYSTEM.some((dir) => normal === dir || normal.startsWith(`${dir}/`))) {
    // A user's own temporary directory is a legitimate place for a disposable workspace.
    const temp = path.resolve(os.tmpdir());
    if (!(inside(temp, normal, options.windows) && !same(temp, normal))) return 'system_directory';
  }
  if (segments(path.relative(home, normal)).some((p) => PROTECTED_DIRS.some((re) => re.test(p))) && inside(home, normal, options.windows)) return 'credential_directory';
  for (const dir of options.protectedDirs ?? []) {
    const p = path.resolve(dir);
    if (same(p, normal) || inside(p, normal, options.windows) || inside(normal, p, options.windows)) return 'application_data';
  }
  return undefined;
}

const ROOT_REFUSAL_TEXT: Record<RootRefusal, string> = {
  not_absolute: 'Give the full path of the folder.',
  not_found: 'That folder does not exist.',
  not_directory: 'That path is a file, not a folder.',
  filesystem_root: 'A whole drive cannot be a workspace. Choose a project folder.',
  home_directory: 'Your home folder (or a folder containing it) cannot be a workspace: it holds every project and your credentials. Choose a project folder inside it.',
  system_directory: 'System folders cannot be a workspace.',
  credential_directory: 'Folders that hold credentials cannot be a workspace.',
  application_data: "cortexchat's own data folder cannot be a workspace.",
  network_path: 'Network paths cannot be a workspace.',
};

/**
 * Validates a directory the user wants to approve and returns its canonical
 * path. `protectedDirs` are directories that must never be inside, or
 * contain, a workspace (the application's database directory).
 */
export async function validateWorkspaceRoot(candidate: string, options: { protectedDirs?: string[] } = {}): Promise<{ ok: true; rootPath: string } | { ok: false; reason: RootRefusal; message: string }> {
  const windows = process.platform === 'win32';
  const fail = (reason: RootRefusal) => ({ ok: false as const, reason, message: ROOT_REFUSAL_TEXT[reason] });
  const check = (p: string) => checkWorkspaceRootLexically(p, { windows, home: os.homedir(), ...(options.protectedDirs ? { protectedDirs: options.protectedDirs } : {}) });
  const first = check(candidate);
  if (first) return fail(first);
  let real: string;
  try {
    real = await fs.realpath(candidate.trim());
    if (!(await fs.stat(real)).isDirectory()) return fail('not_directory');
  } catch {
    return fail('not_found');
  }
  // The link target decides: a link named "project" that points at the home folder is the home folder.
  const second = check(real);
  if (second) return fail(second);
  return { ok: true, rootPath: real };
}
