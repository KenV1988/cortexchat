/**
 * Security configuration, read from the environment.
 *
 * This module is imported by the middleware, which may run in Next's edge
 * runtime: it must not use Node-only APIs.
 */

export const SESSION_COOKIE = 'cortexchat_session';
export const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
export const MIN_PASSWORD_LENGTH = 12;
/** Default cap on a request body. A chat message is text; anything near this size is a mistake or an attack. */
export const DEFAULT_MAX_BODY_BYTES = 1024 * 1024;
/** Default cap on an uploaded file. The document engine applies its own, possibly smaller, limit for this computer. */
export const DEFAULT_MAX_UPLOAD_BYTES = 50 * 1024 * 1024;

/**
 * The only requests that may carry a body that is not JSON: a file being
 * uploaded as raw bytes. `application/octet-stream` is not a "simple"
 * content type, so a cross-site page cannot send it without a CORS
 * preflight, which this app never answers — the same barrier JSON gives.
 */
export function isUploadPath(pathname: string): boolean {
  return pathname === '/api/documents' || /^\/api\/documents\/[A-Za-z0-9-]{1,100}\/replace$/.test(pathname);
}

const LOOPBACK_HOSTNAMES = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);

export function envFlag(value: string | undefined): boolean {
  return /^(1|true|yes|on)$/i.test((value ?? '').trim());
}

export interface SecurityConfig {
  /** False (default): the app only answers requests addressed to this machine itself. */
  networkAccess: boolean;
  /** Password required for every request when network access is on. */
  password: string | undefined;
  /** Extra hostnames accepted in the Host header (lower-case, no port). Empty = no restriction beyond loopback / auth. */
  allowedHosts: string[];
  /** Key material for signing session cookies. */
  sessionSecret: string;
  maxBodyBytes: number;
  /** Largest uploaded file accepted (upload paths only). */
  maxUploadBytes: number;
  /** Set when network access is requested but cannot be enabled safely; every request is refused with this message. */
  misconfiguration: string | undefined;
}

export function loadSecurityConfig(env: Record<string, string | undefined> = process.env): SecurityConfig {
  const networkAccess = envFlag(env.CORTEXCHAT_NETWORK_ACCESS);
  const password = env.CORTEXCHAT_ACCESS_PASSWORD?.trim() || undefined;
  const allowedHosts = (env.CORTEXCHAT_ALLOWED_HOSTS ?? '')
    .split(',')
    .map((h) => hostnameOf(h.trim()))
    .filter(Boolean);
  const maxBody = Number(env.CORTEXCHAT_MAX_BODY_BYTES);
  const maxUpload = Number(env.CORTEXCHAT_MAX_UPLOAD_BYTES);

  let misconfiguration: string | undefined;
  if (networkAccess && (!password || password.length < MIN_PASSWORD_LENGTH)) {
    misconfiguration =
      `Network access is enabled (CORTEXCHAT_NETWORK_ACCESS) but CORTEXCHAT_ACCESS_PASSWORD is missing or shorter than ` +
      `${MIN_PASSWORD_LENGTH} characters. Set a long password in .env and restart, or turn network access off.`;
  }

  return {
    networkAccess,
    password,
    allowedHosts,
    // SESSION_SECRET lets the signing key be rotated independently; the
    // password is always mixed in so changing it signs everyone out.
    sessionSecret: `${env.SESSION_SECRET ?? ''}\u0000${password ?? ''}`,
    maxBodyBytes: Number.isFinite(maxBody) && maxBody > 0 ? maxBody : DEFAULT_MAX_BODY_BYTES,
    maxUploadBytes: Number.isFinite(maxUpload) && maxUpload > 0 ? maxUpload : DEFAULT_MAX_UPLOAD_BYTES,
    misconfiguration,
  };
}

/** Hostname part of a Host header value or host[:port] string, lower-cased. IPv6 literals keep their brackets. */
export function hostnameOf(host: string): string {
  const value = host.trim().toLowerCase();
  if (!value) return '';
  if (value.startsWith('[')) {
    const end = value.indexOf(']');
    return end > 0 ? value.slice(0, end + 1) : value;
  }
  const colon = value.lastIndexOf(':');
  return colon > 0 ? value.slice(0, colon) : value;
}

export function isLoopbackHost(host: string): boolean {
  return LOOPBACK_HOSTNAMES.has(hostnameOf(host));
}
