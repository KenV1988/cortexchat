import { lstatSync, readdirSync, realpathSync, statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/**
 * Folder approval and scanning for knowledge collections.
 *
 * Only a folder the user named is ever read, and some places can never be
 * approved at all: a drive root, the home folder as a whole, system
 * folders, and the places where credentials and browser profiles live.
 * Inside an approved folder, files that usually hold secrets are skipped by
 * name, hidden folders are not entered and links are not followed.
 */

/** Directory names that are never entered and never approved, wherever they are. Compared in lower case. */
export const SECRET_DIRECTORIES: ReadonlySet<string> = new Set([
  '.ssh', '.gnupg', '.gpg', '.aws', '.azure', '.gcloud', '.kube', '.docker', '.password-store', '.mozilla', '.thunderbird', '.pki', '.cert', '.certs',
  'keychains', 'keyrings', 'credentials', 'secrets', 'wallets', '.electrum', '.bitcoin',
  'bravesoftware', 'opera software', 'appdata', 'application support', 'programdata', '.config', '.local', '.cache',
  'node_modules', '.git', '.svn', '.hg', '$recycle.bin', 'system volume information',
]);

/** Folders skipped while scanning but allowed to contain an approved folder (they are only noise, not secrets). */
const NOISE_DIRECTORIES: ReadonlySet<string> = new Set(['node_modules', '.git', '.svn', '.hg', 'dist', 'build', '.next', '__pycache__', '.venv', 'venv', 'target']);

const SECRET_FILE = /^(\.env(\..*)?|\.npmrc|\.netrc|\.pypirc|\.htpasswd|id_(rsa|dsa|ecdsa|ed25519)(\.pub)?|.*\.(pem|key|p12|pfx|jks|keystore|kdbx|kdb|ppk|ovpn|asc|gpg|wallet)|credentials(\.json)?|secrets?\.(json|ya?ml|txt)|known_hosts|authorized_keys|login data|cookies|logins\.json|key[34]\.db|web data|ntuser\.dat.*)$/i;

/** True for a file name that usually holds a secret. Such files are never indexed. */
export function isSecretFile(name: string): boolean {
  return SECRET_FILE.test(name);
}

function isInside(child: string, parent: string): boolean {
  const rel = path.relative(parent, child);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

function systemRoots(): string[] {
  if (process.platform === 'win32') {
    const env = process.env;
    return [env.SystemRoot, env.windir, env.ProgramFiles, env['ProgramFiles(x86)'], env.ProgramData].filter((p): p is string => !!p);
  }
  return ['/etc', '/proc', '/sys', '/dev', '/boot', '/bin', '/sbin', '/usr', '/lib', '/lib64', '/var', '/run', '/root', '/System', '/Library', '/private', '/Applications'];
}

export type FolderCheck = { ok: true; path: string } | { ok: false; reason: string };

/**
 * Decides whether a folder may be approved as a source. Returns the
 * canonical path (links resolved), which is what is stored and read later.
 */
export function checkFolder(input: string, options: { dataDir?: string; home?: string } = {}): FolderCheck {
  if (!input.trim() || input.includes('\0')) return { ok: false, reason: 'no folder was given' };
  if (!path.isAbsolute(input)) return { ok: false, reason: 'give the full path of the folder' };
  let real: string;
  try {
    real = realpathSync(input);
    if (!statSync(real).isDirectory()) return { ok: false, reason: 'that path is a file, not a folder' };
  } catch {
    return { ok: false, reason: 'the folder does not exist or cannot be read' };
  }
  if (path.parse(real).root === real) return { ok: false, reason: 'a whole drive cannot be indexed; choose a folder' };
  const home = realSafe(options.home ?? os.homedir());
  if (home && real === home) return { ok: false, reason: 'the whole home folder cannot be indexed; choose a folder inside it (for example Documents)' };
  if (home && isInside(home, real)) return { ok: false, reason: 'that folder contains the home folder; choose a narrower one' };
  // On Windows the users folder itself (C:\Users) holds every profile.
  if (home && real === path.dirname(home)) return { ok: false, reason: 'that folder holds user profiles; choose a folder inside your own' };
  for (const root of systemRoots()) {
    const resolved = realSafe(root);
    if (resolved && isInside(real, resolved) && !(home && isInside(real, home))) return { ok: false, reason: 'system folders cannot be indexed' };
  }
  if (options.dataDir) {
    const data = realSafe(options.dataDir);
    if (data && (isInside(real, data) || isInside(data, real))) return { ok: false, reason: "the application's own data folder cannot be indexed" };
  }
  const base = home && isInside(real, home) ? path.relative(home, real) : real;
  // macOS keeps application data, keychains and browser profiles in ~/Library.
  if (home && isInside(real, home) && base.split(path.sep)[0]?.toLowerCase() === 'library') return { ok: false, reason: 'the Library folder holds application data and credentials and cannot be indexed' };
  for (const part of base.split(path.sep)) {
    const lower = part.toLowerCase();
    if (SECRET_DIRECTORIES.has(lower) && !NOISE_DIRECTORIES.has(lower)) return { ok: false, reason: `"${part}" is a place where settings, credentials or browser data are kept and cannot be indexed` };
    if (NOISE_DIRECTORIES.has(lower) && (lower === '.git' || lower === 'node_modules')) return { ok: false, reason: `"${part}" folders are not indexed` };
  }
  return { ok: true, path: real };
}

function realSafe(p: string): string | undefined {
  try {
    return realpathSync(p);
  } catch {
    return undefined;
  }
}

export interface ScannedFile {
  /** Path relative to the folder root, with forward slashes. */
  relativePath: string;
  absolutePath: string;
  sizeBytes: number;
  modifiedAt: number;
}

export interface FolderScan {
  files: ScannedFile[];
  /** Files skipped because their name marks them as secrets, and entries skipped because they are links or hidden. */
  skippedSecret: number;
  skippedOther: number;
  /** True when the file or depth limit stopped the scan early. */
  truncated: boolean;
}

/** Lists the regular files of an approved folder. Reads names and sizes only. */
export function scanFolder(root: string, options: { maxFiles?: number; maxDepth?: number; maxFileBytes?: number } = {}): FolderScan {
  const maxFiles = options.maxFiles ?? 5000;
  const maxDepth = options.maxDepth ?? 12;
  const out: FolderScan = { files: [], skippedSecret: 0, skippedOther: 0, truncated: false };
  const walk = (dir: string, depth: number): void => {
    if (out.truncated) return;
    let names: string[];
    try {
      names = readdirSync(dir).sort();
    } catch {
      out.skippedOther += 1;
      return;
    }
    for (const name of names) {
      if (out.files.length >= maxFiles) {
        out.truncated = true;
        return;
      }
      const full = path.join(dir, name);
      let stat;
      try {
        stat = lstatSync(full);
      } catch {
        out.skippedOther += 1;
        continue;
      }
      // A link could point anywhere on the computer, so it is never followed.
      if (stat.isSymbolicLink()) {
        out.skippedOther += 1;
        continue;
      }
      const lower = name.toLowerCase();
      if (stat.isDirectory()) {
        if (name.startsWith('.') || SECRET_DIRECTORIES.has(lower) || NOISE_DIRECTORIES.has(lower)) {
          out.skippedOther += 1;
          continue;
        }
        if (depth >= maxDepth) {
          out.truncated = true;
          continue;
        }
        walk(full, depth + 1);
        continue;
      }
      if (!stat.isFile()) continue;
      if (isSecretFile(name)) {
        out.skippedSecret += 1;
        continue;
      }
      if (name.startsWith('.') || name.startsWith('~$') || stat.size === 0 || (options.maxFileBytes !== undefined && stat.size > options.maxFileBytes)) {
        out.skippedOther += 1;
        continue;
      }
      out.files.push({ relativePath: path.relative(root, full).split(path.sep).join('/'), absolutePath: full, sizeBytes: stat.size, modifiedAt: Math.floor(stat.mtimeMs) });
    }
  };
  walk(root, 0);
  return out;
}
