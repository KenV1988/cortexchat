import 'server-only';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fingerprint, fromBase64Url, generateStaticKeypair, keypairFromSecret, labelledHash, toBase64Url, type StaticKeypair } from '@cortexchat/remote';
import { secretStorage } from '../secrets';

/**
 * The PC's remote-access identity: a static X25519 key pair (Noise "s").
 *
 * Where the secret key comes from:
 *  - Desktop application: generated once by the desktop shell, kept encrypted
 *    by the operating system (Windows DPAPI through Electron safeStorage) and
 *    handed to this process as CORTEXCHAT_REMOTE_STATIC_KEY when it starts —
 *    the same path as every other secret (lib/server/secrets.ts).
 *  - Plain server: CORTEXCHAT_REMOTE_STATIC_KEY in `.env`.
 *  - Local test mode only (CORTEXCHAT_REMOTE_TEST_MODE=1, never when
 *    NODE_ENV=production): a key file in the data folder, created on first
 *    use. This exists for temporary test profiles and is refused otherwise.
 * Without one of these, remote access cannot be switched on. The secret key
 * is never logged, returned by an API or shown; only its public fingerprint.
 */

export type KeySource = 'os-keystore' | 'env-file' | 'test-file';

export interface PcIdentity {
  keys: StaticKeypair;
  source: KeySource;
  fingerprint: string;
  /** The PC's address at the relay: derived from its public key, so nothing else needs storing. */
  rendezvousId: Buffer;
}

export function isRemoteTestMode(env: NodeJS.ProcessEnv = process.env): boolean {
  return /^(1|true|yes|on)$/i.test((env.CORTEXCHAT_REMOTE_TEST_MODE ?? '').trim()) && env.NODE_ENV !== 'production';
}

function dataDir(env: NodeJS.ProcessEnv): string {
  return path.dirname(path.resolve(env.DATABASE_PATH ?? './data/cortexchat.sqlite'));
}

function identityOf(keys: StaticKeypair, source: KeySource): PcIdentity {
  return { keys, source, fingerprint: fingerprint(keys.publicKey), rendezvousId: labelledHash('cortexchat/remote/v1/rendezvous', keys.publicKey, 32) };
}

/** The PC's identity, or the reason there is none. */
export function loadPcIdentity(env: NodeJS.ProcessEnv = process.env): { identity: PcIdentity } | { identity: null; reason: 'no_key' | 'invalid_key' } {
  const fromEnv = (env.CORTEXCHAT_REMOTE_STATIC_KEY ?? '').trim();
  if (fromEnv) {
    try {
      return { identity: identityOf(keypairFromSecret(fromBase64Url(fromEnv, 32)), secretStorage(env) === 'os-keystore' ? 'os-keystore' : 'env-file') };
    } catch {
      return { identity: null, reason: 'invalid_key' };
    }
  }
  if (!isRemoteTestMode(env)) return { identity: null, reason: 'no_key' };
  const file = path.join(dataDir(env), 'remote-test-key');
  try {
    if (!existsSync(file)) {
      mkdirSync(path.dirname(file), { recursive: true });
      writeFileSync(file, toBase64Url(generateStaticKeypair().secretKey), { encoding: 'utf8', mode: 0o600, flag: 'wx' });
    }
    return { identity: identityOf(keypairFromSecret(fromBase64Url(readFileSync(file, 'utf8').trim(), 32)), 'test-file') };
  } catch {
    return { identity: null, reason: 'invalid_key' };
  }
}
