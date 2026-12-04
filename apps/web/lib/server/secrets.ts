import 'server-only';
import { timingSafeEqual } from 'node:crypto';
import { PublicError } from './http';
import { invalidateProviders } from './providers';

/**
 * Keys and passwords the app can be given. This module never returns a
 * value: the interface learns only whether each one is set.
 *
 * Where they are kept depends on how the app runs:
 *  - Desktop application: encrypted by the operating system (Electron
 *    safeStorage) and handed to this process as environment variables when
 *    it starts. The desktop shell may also change one while the app runs,
 *    proving itself with the token it started this process with.
 *  - Plain server (`pnpm start`, the .bat install, Docker): the `.env`
 *    file. This process cannot write there and offers no way to set a key.
 */
export const SECRET_NAMES = ['OPENAI_API_KEY', 'ANTHROPIC_API_KEY', 'OPENROUTER_API_KEY', 'BRAVE_SEARCH_API_KEY', 'CORTEXCHAT_ACCESS_PASSWORD', 'SESSION_SECRET'] as const;
export type SecretName = (typeof SECRET_NAMES)[number];
/** Changing these takes effect at once; the others are read when the app starts. */
export const LIVE_SECRET_NAMES: readonly SecretName[] = ['OPENAI_API_KEY', 'ANTHROPIC_API_KEY', 'OPENROUTER_API_KEY', 'BRAVE_SEARCH_API_KEY'];

export type SecretStorage = 'os-keystore' | 'env-file';

export interface SecretStatus {
  /** Where secrets are kept in this deployment. */
  storage: SecretStorage;
  /** True when the interface can set or remove a secret (desktop application with working secure storage). */
  canChange: boolean;
  /** Name → whether a value is set. Never the value. */
  set: Record<SecretName, boolean>;
}

export function secretStorage(env: NodeJS.ProcessEnv = process.env): SecretStorage {
  return env.CORTEXCHAT_SECRET_STORE === 'os-keystore' && (env.CORTEXCHAT_DESKTOP_TOKEN ?? '').length >= 32 ? 'os-keystore' : 'env-file';
}

export function secretStatus(env: NodeJS.ProcessEnv = process.env): SecretStatus {
  const storage = secretStorage(env);
  return {
    storage,
    canChange: storage === 'os-keystore',
    set: Object.fromEntries(SECRET_NAMES.map((n) => [n, (env[n] ?? '').trim().length > 0])) as Record<SecretName, boolean>,
  };
}

function tokenMatches(given: string | null, env: NodeJS.ProcessEnv): boolean {
  const expected = env.CORTEXCHAT_DESKTOP_TOKEN ?? '';
  if (expected.length < 32 || !given) return false;
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

/**
 * Sets or removes one secret in this process. Only the desktop shell can
 * do this: it must present the token this process was started with, which
 * no web page has. The value is kept in memory only — the shell holds the
 * encrypted copy.
 */
export function applySecret(name: SecretName, value: string | null, token: string | null, env: NodeJS.ProcessEnv = process.env): { applied: 'now' | 'next-start' } {
  if (secretStorage(env) !== 'os-keystore') {
    throw new PublicError('This installation keeps keys in its .env file. Edit that file and restart the app; keys cannot be set from the interface here.', 409);
  }
  if (!tokenMatches(token, env)) throw new PublicError('Only the CortexChat desktop application can change a stored key.', 403);
  if (!LIVE_SECRET_NAMES.includes(name)) return { applied: 'next-start' };
  if (value === null) delete env[name];
  else env[name] = value;
  invalidateProviders();
  return { applied: 'now' };
}
