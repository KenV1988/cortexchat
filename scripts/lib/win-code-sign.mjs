/**
 * Prepares electron-builder's winCodeSign tools (rcedit, signtool) in its cache
 * before a Windows build.
 *
 * electron-builder needs winCodeSign on Windows even for an unsigned build: rcedit
 * writes the program's icon and version into CortexChat.exe. Its own download
 * unpacks the whole archive, which contains two macOS symbolic links
 * (darwin/10.12/lib/libcrypto.dylib, libssl.dylib). Creating a symbolic link on
 * Windows needs administrator rights or Developer Mode, so without either the
 * build stops with "A required privilege is not held by the client".
 *
 * This does the same download, checks the same SHA-512 that electron-builder's
 * app-builder checks, and unpacks the archive WITHOUT the darwin folder (nothing
 * a Windows build uses) into the folder name electron-builder looks for. When
 * that folder exists, electron-builder uses it and downloads nothing. It changes
 * no Windows setting and needs no administrator rights.
 */
/* global AbortSignal */
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const WIN_CODE_SIGN = Object.freeze({
  name: 'winCodeSign-2.6.0',
  url: 'https://github.com/electron-userland/electron-builder-binaries/releases/download/winCodeSign-2.6.0/winCodeSign-2.6.0.7z',
  // The value app-builder (app-builder-bin 5.0.0-alpha.10, electron-builder 25.1.8) verifies for this archive.
  sha512:
    '6LQI2d9BPC3Xs0ZoTQe1o3tPiA28c7+PY69Q9i/pD8lY45psMtHuLwv3vRckiVr3Zx1cbNyLlBR8STwCdcHwtA==',
  maxBytes: 64 * 1024 * 1024,
  marker: 'rcedit-x64.exe',
});

/** electron-builder's cache folder: ELECTRON_BUILDER_CACHE, else %LOCALAPPDATA%\electron-builder\Cache. */
export function electronBuilderCacheDir(env = process.env) {
  if (env.ELECTRON_BUILDER_CACHE) return path.resolve(env.ELECTRON_BUILDER_CACHE);
  const local = env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
  return path.join(local, 'electron-builder', 'Cache');
}

/** 7-Zip arguments: extract everything except the darwin folder (the macOS symbolic links). */
export function sevenZipArgs(archive, outDir) {
  return ['x', archive, `-o${outDir}`, '-xr!darwin', '-bd', '-y'];
}

/** True when the app-builder binary verifies this archive with the pinned checksum. */
export function appBuilderExpects(appBuilderExe, sha512 = WIN_CODE_SIGN.sha512) {
  try {
    return fs.readFileSync(appBuilderExe).includes(Buffer.from(sha512, 'latin1'));
  } catch {
    return false;
  }
}

/**
 * Makes sure <cacheDir>/winCodeSign/<name> holds the unpacked tools.
 * extract(archive, outDir) must unpack with sevenZipArgs and return true on success.
 * Returns { status: 'present' | 'prepared', dir }; throws on a failed download,
 * a checksum mismatch or a failed extraction, leaving no partial folder behind.
 */
export async function prepareWinCodeSign({
  cacheDir,
  extract,
  fetchImpl = fetch,
  spec = WIN_CODE_SIGN,
  log = () => {},
}) {
  const base = path.join(cacheDir, 'winCodeSign');
  const target = path.join(base, spec.name);
  if (fs.existsSync(path.join(target, spec.marker))) return { status: 'present', dir: target };

  const res = await fetchImpl(spec.url, { signal: AbortSignal.timeout(180000) });
  if (!res.ok) throw new Error(`${spec.name} could not be downloaded (HTTP ${res.status})`);
  const bytes = Buffer.from(await res.arrayBuffer());
  if (bytes.length > spec.maxBytes)
    throw new Error(`${spec.name} is larger than expected (${bytes.length} bytes)`);
  const got = createHash('sha512').update(bytes).digest('base64');
  if (got !== spec.sha512)
    throw new Error(`${spec.name} failed the SHA-512 check (expected ${spec.sha512}, got ${got})`);
  log(`${spec.name}: downloaded ${bytes.length} bytes, SHA-512 matches`);

  fs.mkdirSync(base, { recursive: true });
  const tmp = fs.mkdtempSync(path.join(base, `.${spec.name}-`));
  try {
    const archive = path.join(tmp, `${spec.name}.7z`);
    const out = path.join(tmp, 'out');
    fs.writeFileSync(archive, bytes);
    if (!(await extract(archive, out)) || !fs.existsSync(path.join(out, spec.marker))) {
      throw new Error(`${spec.name} could not be unpacked`);
    }
    // An incomplete folder (no rcedit) is a broken cache entry; electron-builder would use it and fail.
    fs.rmSync(target, { recursive: true, force: true });
    fs.renameSync(out, target);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  log(`${spec.name}: unpacked without the macOS symbolic links into electron-builder's cache`);
  return { status: 'prepared', dir: target };
}
