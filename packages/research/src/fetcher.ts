import { createHash } from 'node:crypto';
import dns from 'node:dns';
import http from 'node:http';
import https from 'node:https';
import { isIP } from 'node:net';
import zlib from 'node:zlib';
import { checkResolvedAddress, checkUrl, DEFAULT_URL_POLICY, normalizeUrl, type UrlPolicy } from './urlPolicy.js';

/**
 * Controlled retrieval of one public web resource.
 *
 *  - every URL, every resolved address and every redirect hop passes the URL policy;
 *  - the connection goes to the address that was checked (DNS pinning), so a
 *    second DNS answer cannot redirect it;
 *  - time, size (after decompression), redirects and content type are bounded;
 *  - no cookies, no credentials, no Referer, a generic User-Agent;
 *  - nothing in a page is executed.
 *
 * Offline is asked before every request and every hop; when it says yes, no
 * socket is opened.
 */

export class FetchError extends Error {
  constructor(
    message: string,
    /** 'offline', 'blocked_address', 'too_large', 'timeout', 'http_404', … */
    readonly code: string,
    readonly url?: string,
  ) {
    super(message);
    this.name = 'FetchError';
  }
}

export interface ResolvedAddress {
  address: string;
  family: 4 | 6;
}
export type LookupAll = (hostname: string) => Promise<ResolvedAddress[]>;

export const USER_AGENT = 'cortexchat-research/0.1';

export const DEFAULT_ALLOWED_CONTENT_TYPES: readonly string[] = [
  'text/html',
  'application/xhtml+xml',
  'text/plain',
  'text/markdown',
  'application/json',
  'application/ld+json',
  'application/xml',
  'text/xml',
  'application/rss+xml',
  'application/atom+xml',
  'application/pdf',
];

export interface SafeFetcherOptions {
  policy?: UrlPolicy;
  /** Local-only / Private offline. Asked before every request and every redirect hop. */
  isOffline?: () => boolean;
  /** Resolves a host name to all its addresses. Replaceable in tests. */
  lookup?: LookupAll;
  /** Total time for one fetch including redirects. Default 15 s. */
  timeoutMs?: number;
  /** Largest body kept, counted after decompression. Default 5 MB. */
  maxBytes?: number;
  /** Default 5. */
  maxRedirects?: number;
  allowedContentTypes?: readonly string[];
  /** Minimum time between two requests to the same host. Default 1000 ms. */
  minHostIntervalMs?: number;
  /** Requests in flight at once, all hosts together. Default 4. */
  maxConcurrent?: number;
  /** How long a response is reused. Default 10 minutes; 0 turns the cache off. */
  cacheTtlMs?: number;
  /** Default 64 entries. */
  cacheMaxEntries?: number;
  /** Default 32 MB. */
  cacheMaxBytes?: number;
  /** Check robots.txt before retrieving a page. Default true. */
  respectRobots?: boolean;
  now?: () => number;
}

export interface FetchRequestOptions {
  signal?: AbortSignal;
  /** Skip the cache for this request. */
  noCache?: boolean;
  /** Override the allowed content types for this request. */
  allowedContentTypes?: readonly string[];
  maxBytes?: number;
}

export interface FetchResult {
  /** The address that was asked for, normalised. */
  url: string;
  /** The address the content came from after redirects. */
  finalUrl: string;
  /** Every hop followed, in order (empty when there was none). */
  redirects: string[];
  status: number;
  /** Media type without parameters, lower case. */
  contentType: string;
  charset: string;
  bytes: Buffer;
  sha256: string;
  /** ISO time the bytes were retrieved (the original time for a cache hit). */
  retrievedAt: string;
  cache: 'hit' | 'miss';
  /** The body decoded with `charset`; empty for PDF. */
  text: string;
}

const defaultLookup: LookupAll = async (hostname) => {
  const found = await dns.promises.lookup(hostname, { all: true, verbatim: true });
  return found.map((f) => ({ address: f.address, family: f.family === 6 ? 6 : 4 }));
};

interface CacheEntry {
  result: FetchResult;
  expires: number;
  size: number;
}

interface RobotsRules {
  rules: Array<{ allow: boolean; path: string }>;
}

class Semaphore {
  private active = 0;
  private readonly waiting: Array<() => void> = [];
  constructor(private readonly limit: number) {}
  async acquire(signal?: AbortSignal): Promise<void> {
    if (this.active < this.limit) {
      this.active++;
      return;
    }
    await new Promise<void>((resolve, reject) => {
      const entry = () => {
        signal?.removeEventListener('abort', onAbort);
        resolve();
      };
      const onAbort = () => {
        const i = this.waiting.indexOf(entry);
        if (i >= 0) this.waiting.splice(i, 1);
        reject(new FetchError('cancelled', 'cancelled'));
      };
      signal?.addEventListener('abort', onAbort, { once: true });
      this.waiting.push(entry);
    });
  }
  release(): void {
    const next = this.waiting.shift();
    if (next) next();
    else this.active--;
  }
}

export class SafeFetcher {
  private readonly policy: UrlPolicy;
  private readonly isOffline: () => boolean;
  private readonly lookup: LookupAll;
  private readonly timeoutMs: number;
  private readonly maxBytes: number;
  private readonly maxRedirects: number;
  private readonly allowedContentTypes: readonly string[];
  private readonly minHostIntervalMs: number;
  private readonly cacheTtlMs: number;
  private readonly cacheMaxEntries: number;
  private readonly cacheMaxBytes: number;
  private readonly respectRobots: boolean;
  private readonly now: () => number;
  private readonly slots: Semaphore;
  private readonly cache = new Map<string, CacheEntry>();
  private cacheBytes = 0;
  private readonly nextSlotByHost = new Map<string, number>();
  private readonly robots = new Map<string, Promise<RobotsRules | undefined>>();

  constructor(options: SafeFetcherOptions = {}) {
    this.policy = options.policy ?? DEFAULT_URL_POLICY;
    this.isOffline = options.isOffline ?? (() => false);
    this.lookup = options.lookup ?? defaultLookup;
    this.timeoutMs = options.timeoutMs ?? 15_000;
    this.maxBytes = options.maxBytes ?? 5 * 1024 * 1024;
    this.maxRedirects = options.maxRedirects ?? 5;
    this.allowedContentTypes = options.allowedContentTypes ?? DEFAULT_ALLOWED_CONTENT_TYPES;
    this.minHostIntervalMs = options.minHostIntervalMs ?? 1000;
    this.cacheTtlMs = options.cacheTtlMs ?? 10 * 60_000;
    this.cacheMaxEntries = options.cacheMaxEntries ?? 64;
    this.cacheMaxBytes = options.cacheMaxBytes ?? 32 * 1024 * 1024;
    this.respectRobots = options.respectRobots ?? true;
    this.now = options.now ?? Date.now;
    this.slots = new Semaphore(Math.max(1, options.maxConcurrent ?? 4));
  }

  /** Empties the response and robots caches (for example when the user switches to offline mode). */
  clearCache(): void {
    this.cache.clear();
    this.cacheBytes = 0;
    this.robots.clear();
  }

  async fetch(rawUrl: string, options: FetchRequestOptions = {}): Promise<FetchResult> {
    if (this.isOffline()) throw new FetchError('cortexchat is in local-only / offline mode; nothing is retrieved from the internet', 'offline', rawUrl);
    const first = checkUrl(rawUrl, this.policy);
    if (!first.ok) throw new FetchError(first.reason, first.code, rawUrl);
    const key = normalizeUrl(first.url);

    if (!options.noCache && this.cacheTtlMs > 0) {
      const hit = this.cache.get(key);
      if (hit && hit.expires > this.now()) {
        // Refresh recency.
        this.cache.delete(key);
        this.cache.set(key, hit);
        return { ...hit.result, cache: 'hit' };
      }
      if (hit) this.dropCache(key);
    }

    if (options.signal?.aborted) throw new FetchError('cancelled', 'cancelled', key);
    const deadline = AbortSignal.timeout(this.timeoutMs);
    const signal = options.signal ? AbortSignal.any([options.signal, deadline]) : deadline;
    const fail = (): FetchError => (deadline.aborted && !options.signal?.aborted ? new FetchError(`no answer within ${Math.round(this.timeoutMs / 1000)} s`, 'timeout', key) : new FetchError('cancelled', 'cancelled', key));

    await this.slots.acquire(signal).catch(() => {
      throw fail();
    });
    try {
      const result = await this.follow(first.url, key, options, signal, fail);
      if (!options.noCache && this.cacheTtlMs > 0) this.store(key, result);
      return result;
    } finally {
      this.slots.release();
    }
  }

  private async follow(start: URL, key: string, options: FetchRequestOptions, signal: AbortSignal, fail: () => FetchError): Promise<FetchResult> {
    const redirects: string[] = [];
    const startedSecure = start.protocol === 'https:';
    let current = start;
    for (let hop = 0; ; hop++) {
      if (this.isOffline()) throw new FetchError('cortexchat is in local-only / offline mode; nothing is retrieved from the internet', 'offline', current.href);
      if (this.respectRobots && !(await this.robotsAllow(current, signal, fail))) {
        throw new FetchError(`the site's robots.txt does not allow automated retrieval of ${current.pathname}`, 'robots_disallowed', current.href);
      }
      const response = await this.request(current, options.allowedContentTypes ?? this.allowedContentTypes, options.maxBytes ?? this.maxBytes, signal, fail, false);
      if (response.kind === 'redirect') {
        if (hop >= this.maxRedirects) throw new FetchError(`more than ${this.maxRedirects} redirects`, 'too_many_redirects', current.href);
        let next: URL;
        try {
          next = new URL(response.location, current);
        } catch {
          throw new FetchError('the site redirected to an invalid address', 'invalid_redirect', current.href);
        }
        const checked = checkUrl(next, this.policy);
        if (!checked.ok) throw new FetchError(`redirect refused: ${checked.reason}`, checked.code, next.href);
        if (startedSecure && checked.url.protocol !== 'https:') throw new FetchError('redirect from https to http refused', 'insecure_redirect', next.href);
        redirects.push(checked.url.href);
        current = checked.url;
        continue;
      }
      const sha256 = createHash('sha256').update(response.body).digest('hex');
      const isText = response.contentType !== 'application/pdf';
      const charset = isText ? pickCharset(response.charset, response.contentType, response.body) : 'binary';
      return {
        url: key,
        finalUrl: current.href,
        redirects,
        status: response.status,
        contentType: response.contentType,
        charset,
        bytes: response.body,
        sha256,
        retrievedAt: new Date(this.now()).toISOString(),
        cache: 'miss',
        text: isText ? decode(response.body, charset) : '',
      };
    }
  }

  /** Resolves, checks every address, and returns the one to connect to. */
  private async resolveChecked(url: URL): Promise<ResolvedAddress> {
    const checked = checkUrl(url, this.policy);
    if (!checked.ok) throw new FetchError(checked.reason, checked.code, url.href);
    const bare = checked.host.startsWith('[') ? checked.host.slice(1, -1) : checked.host;
    const literal = isIP(bare);
    let addresses: ResolvedAddress[];
    if (literal !== 0) addresses = [{ address: bare, family: literal === 6 ? 6 : 4 }];
    else {
      try {
        addresses = await this.lookup(bare);
      } catch {
        throw new FetchError(`the name "${bare}" could not be resolved`, 'dns_failed', url.href);
      }
    }
    if (addresses.length === 0) throw new FetchError(`the name "${bare}" could not be resolved`, 'dns_failed', url.href);
    // Refuse when ANY answer is disallowed: a name that is partly private is not trusted.
    for (const a of addresses) {
      const verdict = checkResolvedAddress(a.address, checked.port, checked.allowedPrivate, this.policy);
      if (!verdict.ok) throw new FetchError(verdict.reason, verdict.code, url.href);
    }
    return addresses[0]!;
  }

  private async rateLimit(host: string, signal: AbortSignal, fail: () => FetchError): Promise<void> {
    if (this.minHostIntervalMs <= 0) return;
    const now = this.now();
    const slot = Math.max(now, this.nextSlotByHost.get(host) ?? 0);
    this.nextSlotByHost.set(host, slot + this.minHostIntervalMs);
    if (this.nextSlotByHost.size > 500) {
      for (const [h, t] of this.nextSlotByHost) if (t < now) this.nextSlotByHost.delete(h);
    }
    const wait = slot - now;
    if (wait <= 0) return;
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        signal.removeEventListener('abort', onAbort);
        resolve();
      }, wait);
      const onAbort = () => {
        clearTimeout(timer);
        reject(fail());
      };
      if (signal.aborted) onAbort();
      else signal.addEventListener('abort', onAbort, { once: true });
    });
  }

  private async request(
    url: URL,
    allowedTypes: readonly string[],
    maxBytes: number,
    signal: AbortSignal,
    fail: () => FetchError,
    robots: boolean,
  ): Promise<{ kind: 'redirect'; location: string } | { kind: 'body'; status: number; contentType: string; charset: string | undefined; body: Buffer }> {
    const target = await this.resolveChecked(url);
    await this.rateLimit(url.host, signal, fail);
    if (signal.aborted) throw fail();
    if (this.isOffline()) throw new FetchError('cortexchat is in local-only / offline mode; nothing is retrieved from the internet', 'offline', url.href);

    return new Promise((resolve, reject) => {
      let settled = false;
      const done = (error: Error | undefined, value?: Parameters<typeof resolve>[0]) => {
        if (settled) return;
        settled = true;
        signal.removeEventListener('abort', onAbort);
        if (error) reject(error);
        else resolve(value!);
      };
      const transport = url.protocol === 'https:' ? https : http;
      const req = transport.request(
        {
          protocol: url.protocol,
          hostname: url.hostname.startsWith('[') ? url.hostname.slice(1, -1) : url.hostname,
          port: url.port || undefined,
          path: `${url.pathname}${url.search}`,
          method: 'GET',
          // A fresh connection every time: no pooled socket to an address that was checked for another request.
          agent: false,
          headers: {
            'user-agent': USER_AGENT,
            accept: robots ? 'text/plain,*/*;q=0.1' : 'text/html,application/xhtml+xml,application/pdf,text/plain,application/json,application/xml;q=0.9,*/*;q=0.1',
            'accept-encoding': 'gzip, br, deflate',
            'accept-language': 'en,et;q=0.9',
          },
          // DNS pinning: whatever name the socket asks for, it gets the address that passed the policy.
          lookup: (_hostname, opts, callback) => {
            const cb = callback as unknown as (err: NodeJS.ErrnoException | null, address: string | Array<{ address: string; family: number }>, family?: number) => void;
            if (typeof opts === 'object' && opts !== null && (opts as { all?: boolean }).all) cb(null, [{ address: target.address, family: target.family }]);
            else cb(null, target.address, target.family);
          },
        },
        (res) => {
          const status = res.statusCode ?? 0;
          if (status >= 300 && status < 400 && status !== 304 && typeof res.headers.location === 'string') {
            done(undefined, { kind: 'redirect', location: res.headers.location });
            res.resume();
            req.destroy();
            return;
          }
          if (status < 200 || status >= 300) {
            res.resume();
            req.destroy();
            const hint = status === 401 || status === 403 ? ' (the site requires sign-in or refuses automated access; cortexchat does not work around that)' : status === 402 ? ' (payment required)' : status === 429 ? ' (the site asks for fewer requests)' : '';
            return done(new FetchError(`the site answered ${status}${hint}`, `http_${status}`, url.href));
          }
          const header = String(res.headers['content-type'] ?? '').toLowerCase();
          const contentType = header.split(';')[0]!.trim() || 'application/octet-stream';
          const charset = /charset\s*=\s*"?([^";\s]+)/.exec(header)?.[1];
          if (!robots && !allowedTypes.includes(contentType)) {
            done(new FetchError(`content of type "${contentType}" is not retrieved`, 'unsupported_content_type', url.href));
            res.destroy();
            req.destroy();
            return;
          }
          const declared = Number(res.headers['content-length']);
          const encoding = String(res.headers['content-encoding'] ?? '').toLowerCase().trim();
          if (!encoding && Number.isFinite(declared) && declared > maxBytes) {
            done(new FetchError(`the content is larger than the limit of ${Math.round(maxBytes / 1024)} kB`, 'too_large', url.href));
            res.destroy();
            req.destroy();
            return;
          }
          let stream: NodeJS.ReadableStream = res;
          const decoders: Array<NodeJS.ReadWriteStream> = [];
          for (const enc of encoding ? encoding.split(',').map((e) => e.trim()).reverse() : []) {
            if (enc === 'gzip' || enc === 'x-gzip') decoders.push(zlib.createGunzip());
            else if (enc === 'br') decoders.push(zlib.createBrotliDecompress());
            else if (enc === 'deflate') decoders.push(zlib.createInflate());
            else if (enc === 'identity' || enc === '') continue;
            else {
              done(new FetchError(`unsupported content encoding "${enc}"`, 'unsupported_encoding', url.href));
              res.destroy();
              req.destroy();
              return;
            }
          }
          for (const d of decoders) {
            d.on('error', () => {
              req.destroy();
              done(new FetchError('the content could not be decompressed', 'bad_encoding', url.href));
            });
            stream = stream.pipe(d);
          }
          const chunks: Buffer[] = [];
          let size = 0;
          stream.on('data', (chunk: Buffer) => {
            if (settled) return;
            size += chunk.length;
            if (size > maxBytes) {
              // Stop reading at once: a small compressed body must not expand without bound.
              done(new FetchError(`the content is larger than the limit of ${Math.round(maxBytes / 1024)} kB`, 'too_large', url.href));
              res.destroy();
              req.destroy();
              for (const d of decoders) (d as unknown as { destroy(): void }).destroy();
              return;
            }
            chunks.push(chunk);
          });
          stream.on('end', () => done(undefined, { kind: 'body', status, contentType, charset, body: Buffer.concat(chunks) }));
          res.on('error', () => done(signal.aborted ? fail() : new FetchError('the connection was interrupted', 'network_error', url.href)));
          res.on('aborted', () => done(signal.aborted ? fail() : new FetchError('the connection was interrupted', 'network_error', url.href)));
        },
      );
      const onAbort = () => {
        req.destroy();
        done(fail());
      };
      if (signal.aborted) return onAbort();
      signal.addEventListener('abort', onAbort, { once: true });
      req.on('error', (error: NodeJS.ErrnoException) => {
        done(signal.aborted ? fail() : new FetchError(`could not connect to ${url.host}${error.code ? ` (${error.code})` : ''}`, 'network_error', url.href));
      });
      req.end();
    });
  }

  // ---- robots.txt ----

  private async robotsAllow(url: URL, signal: AbortSignal, fail: () => FetchError): Promise<boolean> {
    const origin = url.origin;
    let pending = this.robots.get(origin);
    if (!pending) {
      pending = this.loadRobots(origin, signal, fail);
      this.robots.set(origin, pending);
      if (this.robots.size > 200) this.robots.delete(this.robots.keys().next().value as string);
      // A cancelled load must not be remembered as "no robots.txt".
      pending.catch(() => this.robots.delete(origin));
    }
    const rules = await pending;
    if (!rules) return true;
    return robotsDecision(rules, `${url.pathname}${url.search}`);
  }

  private async loadRobots(origin: string, signal: AbortSignal, fail: () => FetchError): Promise<RobotsRules | undefined> {
    let current = new URL('/robots.txt', origin);
    try {
      for (let hop = 0; hop <= 3; hop++) {
        const response = await this.request(current, [], 512 * 1024, signal, fail, true);
        if (response.kind === 'redirect') {
          const checked = checkUrl(new URL(response.location, current), this.policy);
          if (!checked.ok) return undefined;
          current = checked.url;
          continue;
        }
        return parseRobots(decode(response.body, 'utf-8'));
      }
      return undefined;
    } catch (error) {
      if (error instanceof FetchError && (error.code === 'cancelled' || error.code === 'timeout' || error.code === 'offline')) throw error;
      // Missing or unreachable robots.txt: retrieval is allowed.
      return undefined;
    }
  }

  // ---- cache ----

  private store(key: string, result: FetchResult): void {
    const size = result.bytes.length + result.text.length * 2;
    if (size > this.cacheMaxBytes / 4) return;
    this.dropCache(key);
    this.cache.set(key, { result, expires: this.now() + this.cacheTtlMs, size });
    this.cacheBytes += size;
    while (this.cache.size > this.cacheMaxEntries || this.cacheBytes > this.cacheMaxBytes) {
      const oldest = this.cache.keys().next().value as string | undefined;
      if (oldest === undefined) break;
      this.dropCache(oldest);
    }
  }

  private dropCache(key: string): void {
    const entry = this.cache.get(key);
    if (!entry) return;
    this.cacheBytes -= entry.size;
    this.cache.delete(key);
  }
}

// ---- helpers ----

export function parseRobots(text: string): RobotsRules {
  const groups: Array<{ agents: string[]; rules: Array<{ allow: boolean; path: string }> }> = [];
  let current: { agents: string[]; rules: Array<{ allow: boolean; path: string }> } | undefined;
  let lastWasAgent = false;
  for (const raw of text.split(/\r?\n/).slice(0, 5000)) {
    const line = raw.replace(/#.*$/, '').trim();
    const m = /^([A-Za-z-]+)\s*:\s*(.*)$/.exec(line);
    if (!m) continue;
    const field = m[1]!.toLowerCase();
    const value = m[2]!.trim();
    if (field === 'user-agent') {
      if (!current || !lastWasAgent) {
        current = { agents: [], rules: [] };
        groups.push(current);
      }
      current.agents.push(value.toLowerCase());
      lastWasAgent = true;
    } else if ((field === 'allow' || field === 'disallow') && current) {
      lastWasAgent = false;
      if (value) current.rules.push({ allow: field === 'allow', path: value });
    } else lastWasAgent = false;
  }
  const ours = groups.filter((g) => g.agents.some((a) => a !== '*' && a.length > 0 && USER_AGENT.toLowerCase().includes(a)));
  const chosen = ours.length ? ours : groups.filter((g) => g.agents.includes('*'));
  return { rules: chosen.flatMap((g) => g.rules) };
}

function robotsPattern(path: string): RegExp {
  const anchored = path.endsWith('$');
  const body = (anchored ? path.slice(0, -1) : path).split('*').map((p) => p.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*');
  return new RegExp(`^${body}${anchored ? '$' : ''}`);
}

/** Longest matching rule wins; on a tie, Allow wins. No matching rule: allowed. */
export function robotsDecision(rules: RobotsRules, path: string): boolean {
  let best: { allow: boolean; length: number } | undefined;
  for (const rule of rules.rules) {
    if (!robotsPattern(rule.path).test(path)) continue;
    const length = rule.path.length;
    if (!best || length > best.length || (length === best.length && rule.allow)) best = { allow: rule.allow, length };
  }
  return best ? best.allow : true;
}

function pickCharset(fromHeader: string | undefined, contentType: string, body: Buffer): string {
  const usable = (name: string | undefined): string | undefined => {
    if (!name) return undefined;
    try {
      new TextDecoder(name);
      return name.toLowerCase();
    } catch {
      return undefined;
    }
  };
  const header = usable(fromHeader);
  if (header) return header;
  if (body.length >= 3 && body[0] === 0xef && body[1] === 0xbb && body[2] === 0xbf) return 'utf-8';
  if (contentType === 'text/html' || contentType === 'application/xhtml+xml' || contentType.endsWith('xml')) {
    const head = body.subarray(0, 4096).toString('latin1');
    const meta = /<meta[^>]+charset\s*=\s*["']?\s*([A-Za-z0-9_-]+)/i.exec(head)?.[1] ?? /<\?xml[^>]+encoding\s*=\s*["']([A-Za-z0-9_-]+)/i.exec(head)?.[1];
    const found = usable(meta);
    if (found) return found;
  }
  return 'utf-8';
}

function decode(body: Buffer, charset: string): string {
  try {
    return new TextDecoder(charset).decode(body);
  } catch {
    return new TextDecoder('utf-8').decode(body);
  }
}
