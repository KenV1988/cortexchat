import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { FetchError } from '../fetcher.js';
import { BraveSearchProvider, createSearchProvider, normalizeResults, SearxngProvider } from '../search.js';

let server: http.Server;
let port = 0;
let seen: Array<{ url: string; headers: http.IncomingHttpHeaders }> = [];
let mode: 'ok' | 'forbidden' | 'html' | 'slow' = 'ok';

beforeAll(async () => {
  server = http.createServer((req, res) => {
    seen.push({ url: req.url ?? '', headers: req.headers });
    const url = new URL(req.url ?? '/', 'http://x');
    if (mode === 'slow') return;
    if (url.pathname === '/searx/search') {
      if (mode === 'forbidden') {
        res.statusCode = 403;
        return res.end('Forbidden');
      }
      if (mode === 'html') {
        res.setHeader('content-type', 'text/html');
        return res.end('<html>results</html>');
      }
      res.setHeader('content-type', 'application/json');
      return res.end(
        JSON.stringify({
          query: url.searchParams.get('q'),
          results: [
            { title: 'Käibemaks <b>Eestis</b>', url: 'https://www.emta.ee/kaibemaks?utm_source=searx#top', content: 'Standardmäär on <em>22%</em>.​', engine: 'duckduckgo', publishedDate: '2024-01-02T00:00:00' },
            { title: 'Duplicate', url: 'https://www.emta.ee/kaibemaks', content: 'same page' },
            { title: 'Bad scheme', url: 'javascript:alert(1)', content: 'x' },
            { title: 'Local', url: 'http://127.0.0.1:8080/admin', content: 'x' },
            { title: 'File', url: 'file:///etc/passwd', content: 'x' },
            { title: 'Second', url: 'https://example.com/b', content: 'B' },
            { url: 42 },
          ],
        }),
      );
    }
    if (url.pathname === '/brave') {
      if (req.headers['x-subscription-token'] !== 'test-key-123') {
        res.statusCode = 401;
        return res.end('{}');
      }
      res.setHeader('content-type', 'application/json');
      return res.end(JSON.stringify({ web: { results: [{ title: 'Brave result', url: 'https://example.org/x?gclid=1', description: 'Desc <strong>bold</strong>', page_age: '2025-02-03T10:00:00' }, { title: 'Two', url: 'https://example.org/y', description: 'y' }] } }));
    }
    res.statusCode = 404;
    res.end();
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  port = (server.address() as AddressInfo).port;
});
afterAll(async () => {
  server.closeAllConnections();
  await new Promise<void>((r) => server.close(() => r()));
});

const codeOf = async (p: Promise<unknown>) => {
  try {
    await p;
    return 'no error';
  } catch (e) {
    return e instanceof FetchError ? e.code : `other: ${String(e)}`;
  }
};

describe('SearxngProvider', () => {
  it('queries the configured instance and normalises the results', async () => {
    mode = 'ok';
    seen = [];
    const provider = new SearxngProvider(`http://127.0.0.1:${port}/searx`);
    const results = await provider.search('käibemaksu määr', { language: 'et' });
    expect(results).toEqual([
      { title: 'Käibemaks Eestis', url: 'https://www.emta.ee/kaibemaks', snippet: 'Standardmäär on 22%.', publishedAt: '2024-01-02T00:00:00', engine: 'duckduckgo' },
      { title: 'Second', url: 'https://example.com/b', snippet: 'B' },
    ]);
    const asked = new URL(seen[0]!.url, 'http://x');
    expect(asked.searchParams.get('q')).toBe('käibemaksu määr');
    expect(asked.searchParams.get('format')).toBe('json');
    expect(asked.searchParams.get('language')).toBe('et');
    expect(seen[0]!.headers.cookie).toBeUndefined();
    expect(provider.destination).toBe(`127.0.0.1:${port}`);
    expect(provider.requiresKey).toBe(false);
  });

  it('explains how to enable the JSON format when the instance refuses it', async () => {
    mode = 'forbidden';
    const provider = new SearxngProvider(`http://127.0.0.1:${port}/searx/`);
    await expect(provider.search('x')).rejects.toThrow(/formats: \[html, json\]/);
    expect(await codeOf(provider.search('x'))).toBe('searxng_json_disabled');
    mode = 'html';
    expect(await codeOf(provider.search('x'))).toBe('bad_response');
    mode = 'ok';
  });

  it('respects the limit, offline mode, cancellation and the time limit', async () => {
    mode = 'ok';
    const provider = new SearxngProvider(`http://127.0.0.1:${port}/searx`);
    expect((await provider.search('x', { limit: 1 })).length).toBe(1);
    seen = [];
    expect(await codeOf(new SearxngProvider(`http://127.0.0.1:${port}/searx`, { isOffline: () => true }).search('x'))).toBe('offline');
    expect(seen.length).toBe(0);
    mode = 'slow';
    expect(await codeOf(new SearxngProvider(`http://127.0.0.1:${port}/searx`, { timeoutMs: 100 }).search('x'))).toBe('timeout');
    const c = new AbortController();
    const p = codeOf(provider.search('x', { signal: c.signal }));
    setTimeout(() => c.abort(), 30);
    expect(await p).toBe('cancelled');
    mode = 'ok';
  });

  it('rejects empty and overlong queries and bad instance addresses', async () => {
    const provider = new SearxngProvider(`http://127.0.0.1:${port}/searx`);
    expect(await codeOf(provider.search('   '))).toBe('invalid_query');
    expect(await codeOf(provider.search('x'.repeat(401)))).toBe('invalid_query');
    expect(() => new SearxngProvider('ftp://x')).toThrow();
    expect(() => new SearxngProvider('http://user:pw@host/')).toThrow();
    expect(() => new SearxngProvider('nonsense')).toThrow();
  });
});

describe('BraveSearchProvider', () => {
  it('sends the key only in the header and normalises results', async () => {
    seen = [];
    const provider = new BraveSearchProvider('test-key-123', { endpoint: `http://127.0.0.1:${port}/brave` });
    const results = await provider.search('local llm', { limit: 5, language: 'en' });
    expect(results).toEqual([
      { title: 'Brave result', url: 'https://example.org/x', snippet: 'Desc bold', publishedAt: '2025-02-03T10:00:00', engine: 'brave' },
      { title: 'Two', url: 'https://example.org/y', snippet: 'y', engine: 'brave' },
    ]);
    expect(seen[0]!.headers['x-subscription-token']).toBe('test-key-123');
    expect(seen[0]!.url).not.toContain('test-key-123');
    expect(new URL(seen[0]!.url, 'http://x').searchParams.get('count')).toBe('5');
  });

  it('does not leak the key through JSON, string conversion or errors', async () => {
    const provider = new BraveSearchProvider('test-key-123', { endpoint: `http://127.0.0.1:${port}/brave` });
    expect(JSON.stringify(provider)).not.toContain('test-key-123');
    expect(JSON.stringify(Object.entries(provider))).not.toContain('test-key-123');
    const wrong = new BraveSearchProvider('wrong-key-999', { endpoint: `http://127.0.0.1:${port}/brave` });
    try {
      await wrong.search('x');
      expect.unreachable();
    } catch (e) {
      expect((e as FetchError).code).toBe('http_401');
      expect(String((e as Error).message)).not.toContain('wrong-key-999');
    }
    expect(() => new BraveSearchProvider('  ')).toThrow();
    expect(new BraveSearchProvider('k').destination).toBe('api.search.brave.com');
  });
});

describe('createSearchProvider', () => {
  it('returns nothing when nothing is configured, and the chosen provider otherwise', () => {
    expect(createSearchProvider({})).toBeUndefined();
    expect(createSearchProvider({ provider: 'none', searxngUrl: 'http://127.0.0.1:8888' })).toBeUndefined();
    expect(createSearchProvider({ searxngUrl: 'http://127.0.0.1:8888' })?.id).toBe('searxng');
    expect(createSearchProvider({ braveApiKey: 'k' })?.id).toBe('brave');
    expect(createSearchProvider({ searxngUrl: 'http://127.0.0.1:8888', braveApiKey: 'k' })?.id).toBe('searxng');
    expect(createSearchProvider({ provider: 'brave', searxngUrl: 'http://127.0.0.1:8888', braveApiKey: 'k' })?.id).toBe('brave');
    expect(createSearchProvider({ provider: 'brave', searxngUrl: 'http://127.0.0.1:8888' })).toBeUndefined();
  });
});

describe('normalizeResults', () => {
  it('bounds the count and the field lengths', () => {
    const many = Array.from({ length: 100 }, (_, i) => ({ title: 't'.repeat(1000), url: `https://example.com/${i}`, snippet: 's'.repeat(5000) }));
    const out = normalizeResults(many, 50);
    expect(out.length).toBe(20);
    expect(out[0]!.title.length).toBe(300);
    expect(out[0]!.snippet.length).toBe(600);
  });

  it('leaves out private and non-web addresses, but keeps a private host the user allowed', () => {
    const raw = [
      { title: 'file', url: 'file:///etc/passwd' },
      { title: 'credentials', url: 'https://user:pass@example.com/' },
      { title: 'private', url: 'http://10.0.0.8/admin' },
      { title: 'allowed by the user', url: 'http://127.0.0.1:8080/wiki' },
      { title: 'public', url: 'https://example.com/a' },
    ];
    expect(normalizeResults(raw, 10).map((r) => r.title)).toEqual(['public']);
    expect(normalizeResults(raw, 10, { allowedPrivateHosts: ['127.0.0.1:8080'], selfPorts: [] }).map((r) => r.title)).toEqual(['allowed by the user', 'public']);
  });
});
