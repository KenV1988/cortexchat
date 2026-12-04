/**
 * Where a local runtime may live.
 *
 * A "local" runtime (Ollama, llama.cpp) is trusted with whole conversations
 * and is what local-only mode relies on, so its address must really be this
 * machine: a loopback address, or a host the user explicitly listed in
 * `CORTEXCHAT_TRUSTED_RUNTIME_HOSTS` (the Docker service name `ollama`, or a
 * machine on their own network). Anything else is refused rather than
 * silently treated as local.
 */

export interface RuntimeUrlVerdict {
  ok: boolean;
  /** Normalized base URL without a trailing slash (only when `ok`). */
  url?: string;
  /** True for a loopback address: inference provably stays on this machine. */
  loopback?: boolean;
  reason?: string;
}

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]', 'host.docker.internal']);

function isLoopback(hostname: string): boolean {
  const host = hostname.toLowerCase();
  return LOOPBACK_HOSTS.has(host) || /^127(\.\d{1,3}){3}$/.test(host) || host.endsWith('.localhost');
}

export function trustedRuntimeHosts(env: NodeJS.ProcessEnv = process.env): string[] {
  return (env.CORTEXCHAT_TRUSTED_RUNTIME_HOSTS ?? '')
    .split(',')
    .map((h) => h.trim().toLowerCase())
    .filter(Boolean);
}

export function validateRuntimeUrl(raw: string, trustedHosts: readonly string[] = []): RuntimeUrlVerdict {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return { ok: false, reason: `"${raw}" is not a valid URL` };
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    return { ok: false, reason: `only http and https are allowed, not "${url.protocol}"` };
  }
  if (url.username || url.password) {
    return { ok: false, reason: 'the URL must not contain a user name or password' };
  }
  if (url.search || url.hash) {
    return { ok: false, reason: 'the URL must not contain a query string or fragment' };
  }
  const loopback = isLoopback(url.hostname);
  if (!loopback && !trustedHosts.includes(url.hostname.toLowerCase())) {
    return {
      ok: false,
      reason: `"${url.hostname}" is not this computer. Add it to CORTEXCHAT_TRUSTED_RUNTIME_HOSTS only if it is a machine you control.`,
    };
  }
  return { ok: true, url: `${url.protocol}//${url.host}${url.pathname.replace(/\/+$/, '')}`, loopback };
}
