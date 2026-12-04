import http from 'node:http';
import https from 'node:https';
import { checkUrl, DEFAULT_URL_POLICY, normalizeUrl, type UrlPolicy } from './urlPolicy.js';
import { FetchError, USER_AGENT } from './fetcher.js';

/**
 * Web search through a provider the user configured. Two are implemented:
 * the user's own SearXNG instance (free, self-hosted) and the official
 * Brave Search API (needs the user's own key). No search engine's HTML is
 * scraped. With nothing configured there is no search; pages can still be
 * retrieved by address.
 */

export interface SearchResult {
  title: string;
  url: string;
  snippet: string;
  /** As reported by the provider; not verified against the page. */
  publishedAt?: string;
  engine?: string;
}

export interface SearchOptions {
  limit?: number;
  /** BCP 47 language tag, e.g. "et" or "en". */
  language?: string;
  signal?: AbortSignal;
}

export interface SearchProvider {
  id: string;
  name: string;
  requiresKey: boolean;
  /** What using it costs, in words shown to the user. */
  costNote: string;
  /** Host the query text is sent to. */
  destination: string;
  search(query: string, options?: SearchOptions): Promise<SearchResult[]>;
}

export const MAX_SEARCH_RESULTS = 20;
const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;

const plain = (value: unknown, limit: number): string =>
  String(typeof value === 'string' ? value : '')
    .replace(/<\/?(?:b|i|em|strong|mark|span|u|small|sub|sup)\b[^>]{0,200}>/gi, '')
    .replace(/<[^>]{0,200}>/g, ' ')
    .replace(/&(amp|lt|gt|quot|#39|nbsp);/g, (_, e: string) => ({ amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'", nbsp: ' ' })[e] ?? ' ')
    .replace(/[\u0000-\u001f​-‏‪-‮⁠-⁤﻿]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, limit);

/** Keeps http(s) results, one per normalised address, bounded, with text fields reduced to plain text. */
export function normalizeResults(raw: Array<{ title?: unknown; url?: unknown; snippet?: unknown; publishedAt?: unknown; engine?: unknown }>, limit: number, policy: UrlPolicy = DEFAULT_URL_POLICY): SearchResult[] {
  const out: SearchResult[] = [];
  const seen = new Set<string>();
  for (const r of raw) {
    if (out.length >= Math.min(limit, MAX_SEARCH_RESULTS)) break;
    if (typeof r.url !== 'string') continue;
    // Judged with the same policy the fetcher uses, so a private host the user allowed is kept
    // and every other private, local or non-web address is left out before it can be requested.
    const checked = checkUrl(r.url, policy);
    if (!checked.ok) continue;
    let key: string;
    try {
      key = normalizeUrl(checked.url);
    } catch {
      continue;
    }
    if (seen.has(key)) continue;
    seen.add(key);
    const published = typeof r.publishedAt === 'string' && !Number.isNaN(Date.parse(r.publishedAt)) && /^\d{4}-\d{2}-\d{2}/.test(r.publishedAt) ? r.publishedAt : undefined;
    const engine = plain(r.engine, 60);
    out.push({ title: plain(r.title, 300) || key, url: key, snippet: plain(r.snippet, 600), ...(published ? { publishedAt: published } : {}), ...(engine ? { engine } : {}) });
  }
  return out;
}

interface JsonResponse {
  status: number;
  body: unknown;
  text: string;
}

/** One GET to a provider endpoint the user configured. Bounded in time and size; never follows a redirect. */
function getJson(url: URL, headers: Record<string, string>, signal: AbortSignal | undefined, timeoutMs: number): Promise<JsonResponse> {
  return new Promise((resolve, reject) => {
    const deadline = AbortSignal.timeout(timeoutMs);
    const all = signal ? AbortSignal.any([signal, deadline]) : deadline;
    if (all.aborted) return reject(new FetchError('cancelled', 'cancelled'));
    const transport = url.protocol === 'https:' ? https : http;
    let settled = false;
    const finish = (error: Error | undefined, value?: JsonResponse) => {
      if (settled) return;
      settled = true;
      all.removeEventListener('abort', onAbort);
      if (error) reject(error);
      else resolve(value!);
    };
    const req = transport.request(url, { method: 'GET', agent: false, headers: { 'user-agent': USER_AGENT, accept: 'application/json', ...headers } }, (res) => {
      const chunks: Buffer[] = [];
      let size = 0;
      res.on('data', (c: Buffer) => {
        size += c.length;
        if (size > MAX_RESPONSE_BYTES) {
          req.destroy();
          return finish(new FetchError('the search provider sent too much data', 'too_large'));
        }
        chunks.push(c);
      });
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let body: unknown;
        try {
          body = JSON.parse(text);
        } catch {
          body = undefined;
        }
        finish(undefined, { status: res.statusCode ?? 0, body, text });
      });
      res.on('error', () => finish(new FetchError('the connection to the search provider was interrupted', 'network_error')));
    });
    const onAbort = () => {
      req.destroy();
      finish(deadline.aborted && !signal?.aborted ? new FetchError('the search provider did not answer in time', 'timeout') : new FetchError('cancelled', 'cancelled'));
    };
    all.addEventListener('abort', onAbort, { once: true });
    req.on('error', (e: NodeJS.ErrnoException) => finish(all.aborted ? new FetchError('cancelled', 'cancelled') : new FetchError(`could not reach the search provider at ${url.host}${e.code ? ` (${e.code})` : ''}`, 'network_error')));
    req.end();
  });
}

export interface ProviderDeps {
  /** Local-only / Private offline: no search request is sent. */
  isOffline?: () => boolean;
  /** The address policy of the fetcher. Results it would refuse are left out; hosts the user allowed are kept. */
  policy?: UrlPolicy;
  timeoutMs?: number;
}

function refuseOffline(deps: ProviderDeps): void {
  if (deps.isOffline?.()) throw new FetchError('cortexchat is in local-only / offline mode; internet search is off', 'offline');
}

function cleanQuery(query: string): string {
  const q = query.replace(/[\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!q) throw new FetchError('the search query is empty', 'invalid_query');
  if (q.length > 400) throw new FetchError('the search query is longer than 400 characters', 'invalid_query');
  return q;
}

/**
 * The user's own SearXNG instance. Its address is configuration the user
 * wrote, so it may be on this computer or the local network; requests go to
 * exactly that origin and nowhere else.
 */
export class SearxngProvider implements SearchProvider {
  readonly id = 'searxng';
  readonly name = 'SearXNG (your own instance)';
  readonly requiresKey = false;
  readonly costNote = 'Free. You run the SearXNG server yourself; it forwards queries to the search engines enabled in it.';
  readonly destination: string;
  private readonly base: URL;

  constructor(
    instanceUrl: string,
    private readonly deps: ProviderDeps = {},
  ) {
    let base: URL;
    try {
      base = new URL(instanceUrl);
    } catch {
      throw new Error('The SearXNG address is not a valid URL.');
    }
    if (base.protocol !== 'http:' && base.protocol !== 'https:') throw new Error('The SearXNG address must start with http:// or https://.');
    if (base.username || base.password) throw new Error('The SearXNG address must not contain a user name or password.');
    base.hash = '';
    base.search = '';
    if (!base.pathname.endsWith('/')) base.pathname += '/';
    this.base = base;
    this.destination = base.host;
  }

  async search(query: string, options: SearchOptions = {}): Promise<SearchResult[]> {
    refuseOffline(this.deps);
    const q = cleanQuery(query);
    const url = new URL('search', this.base);
    url.searchParams.set('q', q);
    url.searchParams.set('format', 'json');
    url.searchParams.set('safesearch', '1');
    if (options.language && /^[a-z]{2,3}(-[A-Za-z]{2,4})?$/.test(options.language)) url.searchParams.set('language', options.language);
    const res = await getJson(url, {}, options.signal, this.deps.timeoutMs ?? 15_000);
    if (res.status === 403) {
      throw new FetchError('The SearXNG instance refused the JSON format. Enable it in the instance\'s settings.yml: search → formats: [html, json], then restart SearXNG.', 'searxng_json_disabled');
    }
    if (res.status === 429) throw new FetchError('The SearXNG instance is rate limiting requests (its limiter is on).', 'http_429');
    if (res.status < 200 || res.status >= 300) throw new FetchError(`The SearXNG instance answered ${res.status}.`, `http_${res.status}`);
    const results = (res.body as { results?: unknown } | undefined)?.results;
    if (!Array.isArray(results)) throw new FetchError('The SearXNG instance did not return search results in JSON.', 'bad_response');
    return normalizeResults(
      results.map((r: Record<string, unknown>) => ({ title: r.title, url: r.url, snippet: r.content, publishedAt: r.publishedDate, engine: r.engine })),
      options.limit ?? 8,
      this.deps.policy,
    );
  }
}

/** The official Brave Search API. The key comes from the environment through the caller and is only ever placed in the request header. */
export class BraveSearchProvider implements SearchProvider {
  readonly id = 'brave';
  readonly name = 'Brave Search API';
  readonly requiresKey = true;
  readonly costNote = 'Needs your own Brave Search API key. Brave sets the price and any free allowance; check your plan at Brave before use. Queries are sent to Brave.';
  readonly destination: string;
  readonly #key: string;
  private readonly endpoint: URL;

  constructor(
    apiKey: string,
    private readonly deps: ProviderDeps & { /** For tests: a local fake of the API. */ endpoint?: string } = {},
  ) {
    if (!apiKey.trim()) throw new Error('The Brave Search API key is empty.');
    this.#key = apiKey.trim();
    this.endpoint = new URL(deps.endpoint ?? 'https://api.search.brave.com/res/v1/web/search');
    this.destination = this.endpoint.host;
  }

  async search(query: string, options: SearchOptions = {}): Promise<SearchResult[]> {
    refuseOffline(this.deps);
    const q = cleanQuery(query);
    const url = new URL(this.endpoint.href);
    url.searchParams.set('q', q);
    url.searchParams.set('count', String(Math.min(MAX_SEARCH_RESULTS, Math.max(1, options.limit ?? 8))));
    url.searchParams.set('safesearch', 'moderate');
    if (options.language && /^[a-z]{2}$/.test(options.language)) url.searchParams.set('search_lang', options.language);
    const res = await getJson(url, { 'x-subscription-token': this.#key }, options.signal, this.deps.timeoutMs ?? 15_000);
    if (res.status === 401 || res.status === 403) throw new FetchError('Brave Search refused the API key.', `http_${res.status}`);
    if (res.status === 429) throw new FetchError('The Brave Search API quota or rate limit is used up.', 'http_429');
    if (res.status < 200 || res.status >= 300) throw new FetchError(`Brave Search answered ${res.status}.`, `http_${res.status}`);
    const results = (res.body as { web?: { results?: unknown } } | undefined)?.web?.results;
    if (!Array.isArray(results)) return [];
    return normalizeResults(
      results.map((r: Record<string, unknown>) => ({ title: r.title, url: r.url, snippet: r.description, publishedAt: r.page_age, engine: 'brave' })),
      options.limit ?? 8,
      this.deps.policy,
    );
  }

  /** Keeps the key out of logs and JSON. */
  toJSON(): Record<string, unknown> {
    return { id: this.id, name: this.name, destination: this.destination };
  }
}

export interface SearchConfig {
  /** 'searxng' | 'brave' | 'none'. Unset: the first configured one, SearXNG before Brave. */
  provider?: string;
  searxngUrl?: string;
  braveApiKey?: string;
}

/** The configured provider, or undefined when none is: search is then unavailable and the caller says so. */
export function createSearchProvider(config: SearchConfig, deps: ProviderDeps = {}): SearchProvider | undefined {
  const want = (config.provider ?? '').trim().toLowerCase();
  if (want === 'none') return undefined;
  const searxng = config.searxngUrl?.trim();
  const brave = config.braveApiKey?.trim();
  if ((want === 'searxng' || want === '') && searxng) return new SearxngProvider(searxng, deps);
  if ((want === 'brave' || want === '') && brave) return new BraveSearchProvider(brave, deps);
  return undefined;
}

/** What can be configured, for the settings page and the documentation. Describes; configures nothing. */
export const SEARCH_PROVIDER_CATALOG: ReadonlyArray<{ id: string; name: string; requiresKey: boolean; selfHosted: boolean; costNote: string; setup: string }> = [
  {
    id: 'searxng',
    name: 'SearXNG (your own instance)',
    requiresKey: false,
    selfHosted: true,
    costNote: 'Free. You run the server.',
    setup: 'Set CORTEXCHAT_SEARXNG_URL to your instance and enable the JSON format in its settings.yml (search → formats: [html, json]).',
  },
  {
    id: 'brave',
    name: 'Brave Search API',
    requiresKey: true,
    selfHosted: false,
    costNote: 'Your own API key; pricing and any free allowance are set by Brave.',
    setup: 'Set BRAVE_SEARCH_API_KEY in .env.',
  },
];
