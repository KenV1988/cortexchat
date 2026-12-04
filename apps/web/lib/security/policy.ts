import { hostnameOf, isLoopbackHost, isUploadPath, SESSION_COOKIE, type SecurityConfig } from './config';
import { verifySessionToken } from './session';

/**
 * Request admission policy for a local AI assistant.
 *
 * The threats this addresses (see docs/SECURITY.md):
 *  - A web page the user visits sending requests to the app on localhost
 *    (cross-site request forgery).
 *  - DNS rebinding: an attacker's domain re-pointed at 127.0.0.1 so the
 *    browser treats the app as same-origin with the attacker's page.
 *  - Other devices on the network reaching the app when the user never
 *    asked for that.
 *
 * Pure apart from the cookie signature check, so it is unit-tested directly.
 */

export interface PolicyRequest {
  method: string;
  /** Path only, e.g. "/api/chat". */
  pathname: string;
  headers: { get(name: string): string | null };
  /** Value of the session cookie, if present. */
  sessionToken?: string | undefined;
}

export type PolicyDecision =
  | { action: 'allow' }
  | { action: 'deny'; status: number; error: string }
  | { action: 'login' };

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/** Paths reachable without a session in network mode: the login flow itself and static assets it needs. */
function isPublicPath(pathname: string): boolean {
  return (
    pathname === '/login' ||
    pathname === '/api/auth/login' ||
    pathname === '/api/auth/logout' ||
    pathname === '/manifest.webmanifest' ||
    pathname === '/favicon.ico' ||
    /^\/icon-\d+\.png$/.test(pathname)
  );
}

export async function evaluateRequest(request: PolicyRequest, config: SecurityConfig, now: number = Date.now()): Promise<PolicyDecision> {
  const deny = (status: number, error: string): PolicyDecision => ({ action: 'deny', status, error });
  const method = request.method.toUpperCase();
  const isApi = request.pathname.startsWith('/api/');

  if (config.misconfiguration) return deny(503, config.misconfiguration);

  // ---- 1. Host: which names may this server be addressed by? ----
  // Rejecting unknown Host values is what defeats DNS rebinding: the
  // attacker controls the DNS answer but not the Host header, which still
  // carries the attacker's own domain.
  const host = request.headers.get('host') ?? '';
  const hostname = hostnameOf(host);
  if (!hostname) return deny(400, 'Missing Host header.');

  if (!config.networkAccess) {
    if (!isLoopbackHost(host)) {
      return deny(
        403,
        'cortexchat only accepts connections addressed to this computer (localhost). To use it from another device, enable network access — see docs/SECURITY.md.',
      );
    }
  } else if (config.allowedHosts.length > 0 && !isLoopbackHost(host) && !config.allowedHosts.includes(hostname)) {
    return deny(403, `Host "${hostname}" is not in CORTEXCHAT_ALLOWED_HOSTS.`);
  }

  // ---- 2. Cross-site requests ----
  const origin = request.headers.get('origin');
  const fetchSite = request.headers.get('sec-fetch-site');

  if (!SAFE_METHODS.has(method)) {
    // State-changing request: it must come from this app's own pages (or
    // from a non-browser client, which sends neither header).
    if (origin !== null) {
      let originHost = '';
      try {
        originHost = new URL(origin).host.toLowerCase();
      } catch {
        // "null" (sandboxed frames, file://) and malformed values land here.
      }
      if (!originHost || originHost !== host.toLowerCase()) {
        return deny(403, 'Cross-site request blocked: this request did not come from cortexchat itself.');
      }
    } else if (fetchSite !== null && fetchSite !== 'same-origin' && fetchSite !== 'none') {
      return deny(403, 'Cross-site request blocked: this request did not come from cortexchat itself.');
    }

    // Bodies must be JSON. Besides keeping parsing strict, this is a second
    // CSRF barrier: a cross-site page cannot send application/json without a
    // CORS preflight, and this app never answers one. The one exception is a
    // file upload, which is raw bytes on the upload paths only — also a
    // content type that needs a preflight.
    const hasBody = Number(request.headers.get('content-length') ?? '0') > 0 || request.headers.get('transfer-encoding') !== null;
    if (hasBody) {
      const contentType = (request.headers.get('content-type') ?? '').toLowerCase();
      const upload = method === 'POST' && isUploadPath(request.pathname);
      if (upload) {
        if (!/^application\/octet-stream\s*(;|$)/.test(contentType)) {
          return deny(415, 'Files must be uploaded as application/octet-stream.');
        }
      } else if (!/^application\/json\s*(;|$)/.test(contentType)) {
        return deny(415, 'Request bodies must be sent as application/json.');
      }
      const limit = upload ? config.maxUploadBytes : config.maxBodyBytes;
      const length = Number(request.headers.get('content-length') ?? '0');
      if (Number.isFinite(length) && length > limit) {
        return deny(413, `Request body is larger than the ${limit}-byte limit.`);
      }
    }
  } else if (isApi && fetchSite === 'cross-site') {
    // Another site cannot read our API responses anyway, but there is no
    // reason to let it trigger API work (model discovery, health probes).
    return deny(403, 'Cross-site request blocked.');
  }

  // ---- 3. Authentication (network mode only) ----
  // Every request needs a session in network mode — including ones that
  // appear to come from this machine: behind Next there is no trustworthy way
  // to tell a local client from a remote one that sends "Host: localhost".
  if (config.networkAccess && !isPublicPath(request.pathname)) {
    const valid = await verifySessionToken(config.sessionSecret, request.sessionToken, now);
    if (!valid) {
      return isApi ? deny(401, 'Sign in required.') : { action: 'login' };
    }
  }

  return { action: 'allow' };
}

export { SESSION_COOKIE };
