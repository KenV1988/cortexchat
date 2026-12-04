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
  /** Entries left out by an exclusion rule of this folder. */
  skippedExcluded: number;
  /** True when the file or depth limit stopped the scan early. */
  truncated: boolean;
}

/** Bounds on exclusion rules, so a rule list cannot grow without limit. */
export const MAX_EXCLUSIONS = 50;
export const MAX_EXCLUSION_LENGTH = 200;

/**
 * Turns exclusion rules into a test for a path relative to the folder
 * root (forward slashes). The rules are simple patterns, not regular
 * expressions:
 *
 *   `*.tmp`, `drafts`   — no slash: matches a file or folder of that name at any depth
 *   `archive/2019`      — with a slash: matched from the folder root, and everything below it
 *   `*` any characters within one name, `?` one character, `**` any number of folders
 *
 * Matching ignores case. A rule that is empty or too long is dropped.
 */
export function compileExclusions(patterns: readonly string[]): (relativePath: string) => boolean {
  const byName: RegExp[] = [];
  const byPath: RegExp[] = [];
  for (const raw of patterns.slice(0, MAX_EXCLUSIONS)) {
    const pattern = raw.trim().replace(/\\/g, '/').replace(/^\.?\/+/, '').replace(/\/+$/, '');
    if (!pattern || pattern.length > MAX_EXCLUSION_LENGTH) continue;
    let body = '';
    for (let i = 0; i < pattern.length; i += 1) {
      const ch = pattern[i]!;
      if (ch === '*' && pattern[i + 1] === '*') {
        if (pattern[i + 2] === '/') {
          body += '(?:.*/)?';
          i += 2;
        } else {
          body += '.*';
          i += 1;
        }
      } else if (ch === '*') body += '[^/]*';
      else if (ch === '?') body += '[^/]';
      else body += ch.replace(/[.+^${}()|[\]\\]/g, '\\$&');
    }
    if (pattern.includes('/')) byPath.push(new RegExp(`^${body}(?:/.*)?$`, 'i'));
    else byName.push(new RegExp(`^${body}$`, 'i'));
  }
  if (!byName.length && !byPath.length) return () => false;
  return (relativePath) => {
    if (byPath.some((r) => r.test(relativePath))) return true;
    return byName.length > 0 && relativePath.split('/').some((part) => byName.some((r) => r.test(part)));
  };
}

/** Cleans a list of exclusion rules for storing: trimmed, without duplicates, bounded. */
export function normalizeExclusions(patterns: readonly string[]): string[] {
  const out: string[] = [];
  for (const raw of patterns) {
    const pattern = raw.trim();
    if (!pattern || pattern.length > MAX_EXCLUSION_LENGTH || pattern.includes('\0') || out.includes(pattern)) continue;
    out.push(pattern);
    if (out.length >= MAX_EXCLUSIONS) break;
  }
  return out;
}

/** Lists the regular files of an approved folder. Reads names and sizes only. */
export function scanFolder(root: string, options: { maxFiles?: number; maxDepth?: number; maxFileBytes?: number; exclude?: readonly string[] } = {}): FolderScan {
  const maxFiles = options.maxFiles ?? 5000;
  const maxDepth = options.maxDepth ?? 12;
  const excluded = compileExclusions(options.exclude ?? []);
  const out: FolderScan = { files: [], skippedSecret: 0, skippedOther: 0, skippedExcluded: 0, truncated: false };
  const realRoot = realSafe(root);
  const walk = (dir: string, depth: number): void => {
    if (out.truncated) return;
    // Links are skipped by name below (a Windows junction is reported as a
    // link too). This is the second check: whatever a folder turns out to
    // be, it is only entered if its real location is still inside the
    // approved folder.
    const realDir = realSafe(dir);
    if (!realRoot || !realDir || !isInside(realDir, realRoot)) {
      out.skippedOther += 1;
      return;
    }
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
      const relative = path.relative(root, full).split(path.sep).join('/');
      if ((stat.isDirectory() || stat.isFile()) && excluded(relative)) {
        out.skippedExcluded += 1;
        continue;
      }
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
      out.files.push({ relativePath: relative, absolutePath: full, sizeBytes: stat.size, modifiedAt: Math.floor(stat.mtimeMs) });
    }
  };
  walk(root, 0);
  return out;
}
