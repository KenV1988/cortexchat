import { createHash, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { loadSecurityConfig, SESSION_COOKIE, SESSION_TTL_MS } from '../../../../lib/security/config';
import { createSessionToken } from '../../../../lib/security/session';
import { PublicError, readJson, route } from '../../../../lib/server/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const bodySchema = z.object({ password: z.string().min(1).max(1000) }).strict();

// Brute-force damping. One person uses this app, so the counter is global:
// after a few wrong passwords every further attempt waits, doubling each time.
const FREE_ATTEMPTS = 5;
const BASE_LOCK_MS = 30_000;
const MAX_LOCK_MS = 15 * 60_000;
let failures = 0;
let lockedUntil = 0;

function digest(value: string): Buffer {
  return createHash('sha256').update(value, 'utf-8').digest();
}

export const POST = route('api/auth/login', async (req: Request): Promise<Response> => {
  const config = loadSecurityConfig();
  if (!config.networkAccess || !config.password) {
    throw new PublicError('Sign-in is only used when network access is enabled.', 404);
  }

  const now = Date.now();
  if (now < lockedUntil) {
    const seconds = Math.ceil((lockedUntil - now) / 1000);
    return Response.json({ error: `Too many wrong passwords. Try again in ${seconds} seconds.` }, { status: 429, headers: { 'Retry-After': String(seconds) } });
  }

  const { password } = await readJson(req, bodySchema, 4 * 1024);

  // Compare fixed-length digests in constant time, so neither the length
  // nor the position of the first wrong character leaks through timing.
  if (!timingSafeEqual(digest(password), digest(config.password))) {
    failures++;
    if (failures >= FREE_ATTEMPTS) {
      lockedUntil = now + Math.min(BASE_LOCK_MS * 2 ** (failures - FREE_ATTEMPTS), MAX_LOCK_MS);
    }
    throw new PublicError('Wrong password.', 401);
  }

  failures = 0;
  lockedUntil = 0;

  const expiresAt = now + SESSION_TTL_MS;
  const token = await createSessionToken(config.sessionSecret, expiresAt);
  const secure = (req.headers.get('x-forwarded-proto') ?? new URL(req.url).protocol.replace(':', '')) === 'https';
  const cookie = [
    `${SESSION_COOKIE}=${token}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${Math.floor(SESSION_TTL_MS / 1000)}`,
    ...(secure ? ['Secure'] : []),
  ].join('; ');

  return Response.json({ ok: true }, { headers: { 'Set-Cookie': cookie } });
});
