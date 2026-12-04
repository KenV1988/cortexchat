import { isIP } from 'node:net';

/**
 * Decides which addresses a research request may reach. Pure: no DNS, no
 * sockets. The fetcher applies it to the URL as written, to every address
 * the name resolves to, and again on every redirect.
 *
 * This is application policy. It stops cortexchat's own retrieval from
 * reaching the local machine or network; it is not a firewall.
 */

export type AddressClass =
  | 'public'
  | 'loopback'
  | 'private'
  | 'link_local'
  | 'cgnat'
  | 'unspecified'
  | 'broadcast'
  | 'multicast'
  | 'reserved'
  | 'unique_local'
  | 'invalid';

export interface UrlPolicy {
  /**
   * Exact `host:port` entries the user listed (CORTEXCHAT_RESEARCH_ALLOWED_PRIVATE_HOSTS).
   * Only an exact match lifts the private-address refusal.
   */
  allowedPrivateHosts: readonly string[];
  /** Ports the application itself listens on; never reachable on a non-public address, whatever is allowed. */
  selfPorts: readonly number[];
}

export const DEFAULT_URL_POLICY: UrlPolicy = { allowedPrivateHosts: [], selfPorts: [] };

export type UrlRefusalCode =
  | 'invalid_url'
  | 'unsupported_protocol'
  | 'credentials_in_url'
  | 'empty_host'
  | 'blocked_hostname'
  | 'blocked_address'
  | 'self_port';

export type UrlCheck =
  | { ok: true; url: URL; host: string; port: number; /** True when the host is on the user's private allow-list. */ allowedPrivate: boolean }
  | { ok: false; code: UrlRefusalCode; reason: string };

function parseV4(ip: string): number[] | undefined {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(ip);
  if (!m) return undefined;
  const parts = m.slice(1).map(Number);
  return parts.every((p) => p <= 255) ? parts : undefined;
}

function classifyV4(parts: number[]): AddressClass {
  const [a, b, c] = parts as [number, number, number, number];
  if (a === 0) return 'unspecified';
  if (a === 127) return 'loopback';
  if (a === 10) return 'private';
  if (a === 172 && b >= 16 && b <= 31) return 'private';
  if (a === 192 && b === 168) return 'private';
  if (a === 169 && b === 254) return 'link_local';
  if (a === 100 && b >= 64 && b <= 127) return 'cgnat';
  if (a === 255 && b === 255 && c === 255 && parts[3] === 255) return 'broadcast';
  if (a >= 224 && a <= 239) return 'multicast';
  if (a >= 240) return 'reserved';
  if (a === 192 && b === 0 && c === 0) return 'reserved'; // IETF protocol assignments
  if (a === 192 && b === 0 && c === 2) return 'reserved'; // TEST-NET-1
  if (a === 198 && (b === 18 || b === 19)) return 'reserved'; // benchmarking
  if (a === 198 && b === 51 && c === 100) return 'reserved'; // TEST-NET-2
  if (a === 203 && b === 0 && c === 113) return 'reserved'; // TEST-NET-3
  if (a === 192 && b === 88 && c === 99) return 'reserved'; // 6to4 relay anycast
  return 'public';
}

/** Expands an IPv6 literal to eight 16-bit groups, or undefined. */
function parseV6(input: string): number[] | undefined {
  let ip = input;
  const zone = ip.indexOf('%');
  if (zone >= 0) ip = ip.slice(0, zone);
  // A trailing dotted quad (::ffff:1.2.3.4) becomes two groups.
  const lastColon = ip.lastIndexOf(':');
  const tail = ip.slice(lastColon + 1);
  if (tail.includes('.')) {
    const v4 = parseV4(tail);
    if (!v4) return undefined;
    ip = `${ip.slice(0, lastColon + 1)}${((v4[0]! << 8) | v4[1]!).toString(16)}:${((v4[2]! << 8) | v4[3]!).toString(16)}`;
  }
  const halves = ip.split('::');
  if (halves.length > 2) return undefined;
  const parse = (s: string) => (s === '' ? [] : s.split(':').map((g) => (/^[0-9a-f]{1,4}$/i.test(g) ? parseInt(g, 16) : NaN)));
  const head = parse(halves[0] ?? '');
  const rest = halves.length === 2 ? parse(halves[1] ?? '') : [];
  if ([...head, ...rest].some(Number.isNaN)) return undefined;
  if (halves.length === 1) return head.length === 8 ? head : undefined;
  const missing = 8 - head.length - rest.length;
  if (missing < 1) return undefined;
  return [...head, ...new Array<number>(missing).fill(0), ...rest];
}

const v4From = (hi: number, lo: number): number[] => [hi >> 8, hi & 0xff, lo >> 8, lo & 0xff];

function classifyV6(g: number[]): AddressClass {
  const [g0, g1, g2, g3, g4, g5, g6, g7] = g as [number, number, number, number, number, number, number, number];
  const firstSixZero = g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0;
  if (firstSixZero && g5 === 0 && g6 === 0 && g7 === 0) return 'unspecified';
  if (firstSixZero && g5 === 0 && g6 === 0 && g7 === 1) return 'loopback';
  // IPv4-mapped (::ffff:a.b.c.d), IPv4-compatible (::a.b.c.d) and IPv4-translated (::ffff:0:a.b.c.d): judge the embedded address.
  if (firstSixZero && (g5 === 0xffff || g5 === 0)) {
    const inner = classifyV4(v4From(g6, g7));
    return inner === 'public' && g5 === 0 ? 'reserved' : inner;
  }
  if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0xffff && g5 === 0) return classifyV4(v4From(g6, g7));
  // NAT64 well-known prefix 64:ff9b::/96 and the local-use 64:ff9b:1::/48.
  if (g0 === 0x64 && g1 === 0xff9b) {
    if (g2 === 1) return 'reserved';
    if (g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0) return classifyV4(v4From(g6, g7));
  }
  // 6to4 2002:AABB:CCDD::/48 embeds a.b.c.d.
  if (g0 === 0x2002) return classifyV4(v4From(g1, g2));
  // Teredo 2001:0::/32 embeds an obfuscated client address; never needed for public web pages.
  if (g0 === 0x2001 && g1 === 0) return 'reserved';
  if (g0 === 0x2001 && g1 === 0xdb8) return 'reserved'; // documentation
  if (g0 === 0x100 && g1 === 0 && g2 === 0 && g3 === 0) return 'reserved'; // discard-only
  if ((g0 & 0xfe00) === 0xfc00) return 'unique_local';
  if ((g0 & 0xffc0) === 0xfe80) return 'link_local';
  if ((g0 & 0xffc0) === 0xfec0) return 'private'; // deprecated site-local
  if ((g0 & 0xff00) === 0xff00) return 'multicast';
  return 'public';
}

/** Classifies an IP address literal (IPv4 dotted quad or IPv6, brackets allowed). Anything else is 'invalid'. */
export function classifyAddress(ip: string): AddressClass {
  const bare = ip.startsWith('[') && ip.endsWith(']') ? ip.slice(1, -1) : ip;
  const v4 = parseV4(bare);
  if (v4) return classifyV4(v4);
  if (bare.includes(':')) {
    const v6 = parseV6(bare);
    return v6 ? classifyV6(v6) : 'invalid';
  }
  return 'invalid';
}

export function isPublicAddress(ip: string): boolean {
  return classifyAddress(ip) === 'public';
}

const BLOCKED_SUFFIXES = ['.localhost', '.local', '.internal', '.localdomain', '.lan', '.home', '.intranet', '.corp', '.home.arpa'];
const BLOCKED_NAMES = new Set(['localhost', 'metadata', 'metadata.google.internal', 'instance-data', 'ip6-localhost', 'ip6-loopback', 'broadcasthost']);

/** Names that mean "this machine" or "this network" whatever DNS says. */
export function isBlockedHostname(host: string): boolean {
  const h = host.toLowerCase().replace(/\.$/, '');
  if (BLOCKED_NAMES.has(h)) return true;
  return BLOCKED_SUFFIXES.some((s) => h.endsWith(s));
}

export function portOf(url: URL): number {
  if (url.port) return Number(url.port);
  return url.protocol === 'https:' ? 443 : 80;
}

/** `host:port`, lower case, IPv6 without brackets normalised to bracket form. */
export function hostPort(host: string, port: number): string {
  const h = host.toLowerCase().replace(/\.$/, '');
  return `${h.includes(':') && !h.startsWith('[') ? `[${h}]` : h}:${port}`;
}

function isAllowedPrivate(policy: UrlPolicy, host: string, port: number): boolean {
  const key = hostPort(host, port);
  return policy.allowedPrivateHosts.some((entry) => entry.trim().toLowerCase() === key);
}

/** Parses the CORTEXCHAT_RESEARCH_ALLOWED_PRIVATE_HOSTS value: comma-separated exact `host:port` entries; anything else is ignored. */
export function parseAllowedPrivateHosts(value: string | undefined): string[] {
  if (!value) return [];
  return value
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter((s) => /^(\[[0-9a-f:.]+\]|[a-z0-9.-]+):\d{1,5}$/.test(s) && Number(s.slice(s.lastIndexOf(':') + 1)) <= 65535);
}

/**
 * Checks a URL as written. A host name that is not an address literal still
 * has to pass `checkResolvedAddress` for every address it resolves to.
 */
export function checkUrl(raw: string | URL, policy: UrlPolicy = DEFAULT_URL_POLICY): UrlCheck {
  let url: URL;
  try {
    url = typeof raw === 'string' ? new URL(raw.trim()) : new URL(raw.href);
  } catch {
    return { ok: false, code: 'invalid_url', reason: 'not a valid URL' };
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    return { ok: false, code: 'unsupported_protocol', reason: `only http and https addresses are retrieved, not ${url.protocol.replace(':', '')}` };
  }
  if (url.username || url.password) return { ok: false, code: 'credentials_in_url', reason: 'an address with a user name or password in it is not retrieved' };
  // WHATWG URL already turned 2130706433, 0x7f.1, 127.1 and similar spellings into a dotted quad.
  const host = url.hostname.toLowerCase().replace(/\.$/, '');
  if (!host) return { ok: false, code: 'empty_host', reason: 'the address has no host' };
  url.hash = '';
  const port = portOf(url);
  const bare = host.startsWith('[') ? host.slice(1, -1) : host;
  const literal = isIP(bare) !== 0;
  const allowedPrivate = isAllowedPrivate(policy, host, port);

  if (literal) {
    const cls = classifyAddress(bare);
    if (cls !== 'public') {
      if (policy.selfPorts.includes(port)) return { ok: false, code: 'self_port', reason: 'this is cortexchat\'s own address' };
      if (!allowedPrivate) return { ok: false, code: 'blocked_address', reason: `${describeClass(cls)} addresses are not retrieved` };
    }
    return { ok: true, url, host, port, allowedPrivate };
  }
  if (isBlockedHostname(host)) {
    if (policy.selfPorts.includes(port)) return { ok: false, code: 'self_port', reason: 'this is cortexchat\'s own address' };
    if (!allowedPrivate) return { ok: false, code: 'blocked_hostname', reason: `"${host}" names this computer or the local network and is not retrieved` };
  }
  return { ok: true, url, host, port, allowedPrivate };
}

export type AddressCheck = { ok: true } | { ok: false; code: 'blocked_address' | 'self_port'; reason: string };

/** Checks one address a host name resolved to. `allowedPrivate` comes from `checkUrl` for the same host and port. */
export function checkResolvedAddress(address: string, port: number, allowedPrivate: boolean, policy: UrlPolicy = DEFAULT_URL_POLICY): AddressCheck {
  const cls = classifyAddress(address);
  if (cls === 'public') return { ok: true };
  if (policy.selfPorts.includes(port)) return { ok: false, code: 'self_port', reason: 'this is cortexchat\'s own address' };
  if (cls !== 'invalid' && allowedPrivate) return { ok: true };
  return { ok: false, code: 'blocked_address', reason: `the name resolves to a ${describeClass(cls)} address, which is not retrieved` };
}

function describeClass(cls: AddressClass): string {
  switch (cls) {
    case 'loopback': return 'loopback (this computer)';
    case 'private': return 'private network';
    case 'link_local': return 'link-local (including cloud metadata)';
    case 'cgnat': return 'carrier-grade NAT';
    case 'unique_local': return 'private IPv6';
    case 'unspecified': return 'unspecified';
    case 'broadcast': return 'broadcast';
    case 'multicast': return 'multicast';
    case 'reserved': return 'reserved';
    case 'invalid': return 'invalid';
    default: return cls;
  }
}

const TRACKING_PARAM = /^(utm_[a-z0-9_]+|fbclid|gclid|gbraid|wbraid|dclid|msclkid|mc_cid|mc_eid|igshid|yclid|_hsenc|_hsmi|ref_src)$/i;

/** One spelling per page for de-duplication and caching: no fragment, no tracking parameters, default port dropped, host lower-cased. */
export function normalizeUrl(raw: string | URL): string {
  const url = new URL(typeof raw === 'string' ? raw : raw.href);
  url.hash = '';
  for (const key of [...url.searchParams.keys()]) if (TRACKING_PARAM.test(key)) url.searchParams.delete(key);
  url.searchParams.sort();
  if ((url.protocol === 'https:' && url.port === '443') || (url.protocol === 'http:' && url.port === '80')) url.port = '';
  let text = url.toString();
  if (text.endsWith('?')) text = text.slice(0, -1);
  return text;
}
