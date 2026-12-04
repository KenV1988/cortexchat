import http from 'node:http';
import type { AddressInfo } from 'node:net';
import zlib from 'node:zlib';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { FetchError, parseRobots, robotsDecision, SafeFetcher, USER_AGENT, type SafeFetcherOptions } from '../fetcher.js';

type Handler = (req: http.IncomingMessage, res: http.ServerResponse) => void;

let server: http.Server;
let port = 0;
let connections = 0;
let requests: Array<{ url: string; headers: http.IncomingHttpHeaders }> = [];
const routes = new Map<string, Handler>();

beforeAll(async () => {
  server = http.createServer((req, res) => {
    requests.push({ url: req.url ?? '', headers: req.headers });
    const handler = routes.get((req.url ?? '').split('?')[0]!);
    if (handler) return handler(req, res);
    res.statusCode = 404;
    res.end('nope');
  });
  server.on('connection', () => connections++);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  port = (server.address() as AddressInfo).port;
});
afterAll(async () => {
  server.closeAllConnections();
  await new Promise<void>((r) => server.close(() => r()));
});

const base = () => `http://127.0.0.1:${port}`;
const make = (extra: SafeFetcherOptions = {}) =>
  new SafeFetcher({ policy: { allowedPrivateHosts: [`127.0.0.1:${port}`, `site.test:${port}`], selfPorts: [] }, minHostIntervalMs: 0, respectRobots: false, cacheTtlMs: 0, ...extra });
const html = (body: string): Handler => (_req, res) => {
  res.setHeader('content-type', 'text/html; charset=utf-8');
  res.end(body);
};
const codeOf = async (p: Promise<unknown>): Promise<string> => {
  try {
    await p;
    return 'no error';
  } catch (e) {
    return e instanceof FetchError ? e.code : `other: ${String(e)}`;
  }
};
const reset = () => {
  requests = [];
  connections = 0;
};

describe('SafeFetcher: retrieval', () => {
  it('retrieves a page and reports what it got', async () => {
    routes.set('/ok', html('<html><title>T</title><body>Tere, õäöü šž!</body></html>'));
    reset();
    const r = await make().fetch(`${base()}/ok#frag`);
    expect(r.status).toBe(200);
    expect(r.contentType).toBe('text/html');
    expect(r.charset).toBe('utf-8');
    expect(r.text).toContain('õäöü šž');
    expect(r.finalUrl).toBe(`${base()}/ok`);
    expect(r.redirects).toEqual([]);
    expect(r.cache).toBe('miss');
    expect(r.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(Number.isNaN(Date.parse(r.retrievedAt))).toBe(false);
  });

  it('sends no cookies, credentials or referer and a generic user agent', async () => {
    routes.set('/headers', html('x'));
    reset();
    await make().fetch(`${base()}/headers`);
    const h = requests[0]!.headers;
    expect(h['user-agent']).toBe(USER_AGENT);
    expect(h.cookie).toBeUndefined();
    expect(h.authorization).toBeUndefined();
    expect(h.referer).toBeUndefined();
  });

  it('decodes by the charset in the header, then by the meta tag', async () => {
    const latin = Buffer.from('<html><head><meta charset="windows-1257"></head><body>J\xF5geva \xFE\xF0</body></html>', 'latin1');
    routes.set('/meta', (_q, res) => {
      res.setHeader('content-type', 'text/html');
      res.end(latin);
    });
    routes.set('/hdr', (_q, res) => {
      res.setHeader('content-type', 'text/plain; charset=iso-8859-15');
      res.end(Buffer.from('t\xF6\xF6 \xE4ri \xFCks', 'latin1'));
    });
    const f = make();
    const a = await f.fetch(`${base()}/meta`);
    expect(a.charset).toBe('windows-1257');
    expect(a.text).toContain('Jõgeva žš');
    const b = await f.fetch(`${base()}/hdr`);
    expect(b.text).toBe('töö äri üks');
  });

  it('handles gzip and brotli', async () => {
    routes.set('/gz', (_q, res) => {
      res.setHeader('content-type', 'text/plain');
      res.setHeader('content-encoding', 'gzip');
      res.end(zlib.gzipSync('compressed hello'));
    });
    routes.set('/br', (_q, res) => {
      res.setHeader('content-type', 'text/plain');
      res.setHeader('content-encoding', 'br');
      res.end(zlib.brotliCompressSync('brotli hello'));
    });
    expect((await make().fetch(`${base()}/gz`)).text).toBe('compressed hello');
    expect((await make().fetch(`${base()}/br`)).text).toBe('brotli hello');
  });

  it('returns PDF bytes without decoding them', async () => {
    routes.set('/doc.pdf', (_q, res) => {
      res.setHeader('content-type', 'application/pdf');
      res.end(Buffer.from('%PDF-1.7 fake'));
    });
    const r = await make().fetch(`${base()}/doc.pdf`);
    expect(r.contentType).toBe('application/pdf');
    expect(r.text).toBe('');
    expect(r.bytes.subarray(0, 4).toString()).toBe('%PDF');
  });
});

describe('SafeFetcher: limits', () => {
  it('refuses content types that are not on the list, without reading the body', async () => {
    let sent = 0;
    routes.set('/exe', (_q, res) => {
      res.setHeader('content-type', 'application/x-msdownload');
      res.write(Buffer.alloc(1024));
      const t = setInterval(() => {
        sent++;
        if (!res.write(Buffer.alloc(64 * 1024)) || sent > 200) clearInterval(t);
      }, 2);
      res.on('close', () => clearInterval(t));
    });
    expect(await codeOf(make().fetch(`${base()}/exe`))).toBe('unsupported_content_type');
    expect(sent).toBeLessThan(200);
    routes.set('/img', (_q, res) => {
      res.setHeader('content-type', 'image/png');
      res.end('x');
    });
    expect(await codeOf(make().fetch(`${base()}/img`))).toBe('unsupported_content_type');
  });

  it('stops at the size limit, by declared length and while streaming', async () => {
    routes.set('/big', (_q, res) => {
      res.setHeader('content-type', 'text/plain');
      res.end(Buffer.alloc(300_000, 'a'));
    });
    routes.set('/stream', (_q, res) => {
      res.setHeader('content-type', 'text/plain');
      const t = setInterval(() => res.write(Buffer.alloc(50_000, 'b')), 1);
      res.on('close', () => clearInterval(t));
    });
    expect(await codeOf(make({ maxBytes: 100_000 }).fetch(`${base()}/big`))).toBe('too_large');
    expect(await codeOf(make({ maxBytes: 100_000 }).fetch(`${base()}/stream`))).toBe('too_large');
  });

  it('stops a decompression bomb at the limit counted after decompression', async () => {
    const bomb = zlib.gzipSync(Buffer.alloc(50 * 1024 * 1024, 0)); // 50 MB of zeros, about 50 kB compressed
    expect(bomb.length).toBeLessThan(200_000);
    routes.set('/bomb', (_q, res) => {
      res.setHeader('content-type', 'text/html');
      res.setHeader('content-encoding', 'gzip');
      res.end(bomb);
    });
    const before = process.memoryUsage().rss;
    expect(await codeOf(make({ maxBytes: 1024 * 1024 }).fetch(`${base()}/bomb`))).toBe('too_large');
    expect(process.memoryUsage().rss - before).toBeLessThan(40 * 1024 * 1024);
  });

  it('times out', async () => {
    routes.set('/slow', () => undefined); // never answers
    const started = Date.now();
    expect(await codeOf(make({ timeoutMs: 150 }).fetch(`${base()}/slow`))).toBe('timeout');
    expect(Date.now() - started).toBeLessThan(2000);
  });

  it('times out a body that never finishes', async () => {
    routes.set('/drip', (_q, res) => {
      res.setHeader('content-type', 'text/plain');
      res.write('a');
    });
    expect(await codeOf(make({ timeoutMs: 150 }).fetch(`${base()}/drip`))).toBe('timeout');
  });

  it('can be cancelled', async () => {
    routes.set('/slow2', () => undefined);
    const controller = new AbortController();
    const p = codeOf(make({ timeoutMs: 5000 }).fetch(`${base()}/slow2`, { signal: controller.signal }));
    setTimeout(() => controller.abort(), 50);
    expect(await p).toBe('cancelled');
    const already = new AbortController();
    already.abort();
    expect(await codeOf(make().fetch(`${base()}/ok`, { signal: already.signal }))).toBe('cancelled');
  });

  it('reports HTTP errors and does not work around access control', async () => {
    for (const status of [401, 403, 404, 429, 500]) {
      routes.set(`/s${status}`, (_q, res) => {
        res.statusCode = status;
        res.end('x');
      });
      expect(await codeOf(make().fetch(`${base()}/s${status}`))).toBe(`http_${status}`);
    }
  });
});

describe('SafeFetcher: SSRF', () => {
  it('refuses private, loopback, link-local and metadata addresses without opening a socket', async () => {
    const f = new SafeFetcher({ minHostIntervalMs: 0, respectRobots: false });
    reset();
    for (const u of [`http://127.0.0.1:${port}/ok`, `http://localhost:${port}/ok`, 'http://169.254.169.254/latest/meta-data/', 'http://10.0.0.1/', 'http://192.168.1.1/', 'http://[::1]/', `http://2130706433:${port}/ok`, `http://0x7f.1:${port}/ok`, `http://[::ffff:127.0.0.1]:${port}/ok`, 'http://100.64.0.1/', 'http://0.0.0.0/']) {
      expect(['blocked_address', 'blocked_hostname'], u).toContain(await codeOf(f.fetch(u)));
    }
    expect(await codeOf(f.fetch('file:///etc/passwd'))).toBe('unsupported_protocol');
    expect(await codeOf(f.fetch('ftp://example.com/'))).toBe('unsupported_protocol');
    expect(await codeOf(f.fetch('http://user:pw@example.com/'))).toBe('credentials_in_url');
    expect(connections).toBe(0);
  });

  it('refuses a public-looking name that resolves to a private address', async () => {
    reset();
    const f = new SafeFetcher({ minHostIntervalMs: 0, respectRobots: false, lookup: async () => [{ address: '127.0.0.1', family: 4 }] });
    expect(await codeOf(f.fetch(`http://innocent.example:${port}/ok`))).toBe('blocked_address');
    expect(connections).toBe(0);
  });

  it('refuses when any one of several DNS answers is private', async () => {
    reset();
    const f = new SafeFetcher({ minHostIntervalMs: 0, respectRobots: false, lookup: async () => [{ address: '93.184.216.34', family: 4 }, { address: '10.0.0.7', family: 4 }] });
    expect(await codeOf(f.fetch(`http://mixed.example:${port}/ok`))).toBe('blocked_address');
    const v6 = new SafeFetcher({ minHostIntervalMs: 0, respectRobots: false, lookup: async () => [{ address: '2606:4700::1', family: 6 }, { address: '::ffff:169.254.169.254', family: 6 }] });
    expect(await codeOf(v6.fetch('http://mixed6.example/'))).toBe('blocked_address');
    expect(connections).toBe(0);
  });

  it('connects to the address it checked, so a second DNS answer cannot be used (rebinding)', async () => {
    routes.set('/pin', html('pinned'));
    reset();
    let calls = 0;
    // First answer is the allowed fixture; any later answer would be a different, unchecked address.
    const f = make({
      lookup: async () => {
        calls++;
        return calls === 1 ? [{ address: '127.0.0.1', family: 4 }] : [{ address: '10.255.255.1', family: 4 }];
      },
    });
    const r = await f.fetch(`http://site.test:${port}/pin`);
    expect(r.text).toBe('pinned');
    expect(calls).toBe(1); // resolved once; the socket used that answer
    expect(connections).toBe(1);
  });

  it('judges every new resolution again: a name that later answers with a private address is refused', async () => {
    routes.set('/pin2', html('first'));
    reset();
    let calls = 0;
    const f = new SafeFetcher({
      // The name is allowed on this port only while it resolves to an address the policy accepts for it.
      policy: { allowedPrivateHosts: [], selfPorts: [] },
      minHostIntervalMs: 0,
      respectRobots: false,
      lookup: async () => {
        calls++;
        return [{ address: calls === 1 ? '127.0.0.1' : '169.254.169.254', family: 4 }];
      },
    });
    expect(await codeOf(f.fetch(`http://rebind.example:${port}/pin2`))).toBe('blocked_address');
    expect(await codeOf(f.fetch(`http://rebind.example:${port}/pin2`))).toBe('blocked_address');
    expect(calls).toBe(2);
    expect(connections).toBe(0);
  });

  it('checks every redirect hop', async () => {
    routes.set('/to-private', (_q, res) => {
      res.statusCode = 302;
      res.setHeader('location', 'http://169.254.169.254/latest/meta-data/iam/');
      res.end();
    });
    routes.set('/to-other-port', (_q, res) => {
      res.statusCode = 301;
      res.setHeader('location', `http://127.0.0.1:${port + 1}/secret`);
      res.end();
    });
    routes.set('/to-file', (_q, res) => {
      res.statusCode = 302;
      res.setHeader('location', 'file:///etc/passwd');
      res.end();
    });
    routes.set('/to-localhost', (_q, res) => {
      res.statusCode = 307;
      res.setHeader('location', 'http://localhost:22/');
      res.end();
    });
    routes.set('/to-creds', (_q, res) => {
      res.statusCode = 302;
      res.setHeader('location', `http://a:b@127.0.0.1:${port}/ok`);
      res.end();
    });
    const f = make();
    expect(await codeOf(f.fetch(`${base()}/to-private`))).toBe('blocked_address');
    expect(await codeOf(f.fetch(`${base()}/to-other-port`))).toBe('blocked_address');
    expect(await codeOf(f.fetch(`${base()}/to-file`))).toBe('unsupported_protocol');
    expect(await codeOf(f.fetch(`${base()}/to-localhost`))).toBe('blocked_hostname');
    expect(await codeOf(f.fetch(`${base()}/to-creds`))).toBe('credentials_in_url');
  });

  it('follows allowed redirects, reports them, and stops at the limit', async () => {
    routes.set('/r1', (_q, res) => {
      res.statusCode = 302;
      res.setHeader('location', '/r2');
      res.end();
    });
    routes.set('/r2', (_q, res) => {
      res.statusCode = 301;
      res.setHeader('location', `${base()}/ok`);
      res.end();
    });
    routes.set('/loop', (_q, res) => {
      res.statusCode = 302;
      res.setHeader('location', '/loop');
      res.end();
    });
    const r = await make().fetch(`${base()}/r1`);
    expect(r.finalUrl).toBe(`${base()}/ok`);
    expect(r.redirects).toEqual([`${base()}/r2`, `${base()}/ok`]);
    reset();
    expect(await codeOf(make({ maxRedirects: 3 }).fetch(`${base()}/loop`))).toBe('too_many_redirects');
    expect(requests.length).toBe(4);
  });

  it('never reaches the application\'s own port', async () => {
    reset();
    const f = new SafeFetcher({ policy: { allowedPrivateHosts: [`127.0.0.1:${port}`], selfPorts: [port] }, minHostIntervalMs: 0, respectRobots: false });
    expect(await codeOf(f.fetch(`${base()}/ok`))).toBe('self_port');
    const named = new SafeFetcher({ policy: { allowedPrivateHosts: [`site.test:${port}`], selfPorts: [port] }, minHostIntervalMs: 0, respectRobots: false, lookup: async () => [{ address: '127.0.0.1', family: 4 }] });
    expect(await codeOf(named.fetch(`http://site.test:${port}/ok`))).toBe('self_port');
    expect(connections).toBe(0);
  });

  it('the allow-list is exact: another port or address stays refused', async () => {
    const f = make();
    expect(await codeOf(f.fetch(`http://127.0.0.1:${port + 1}/`))).toBe('blocked_address');
    expect(await codeOf(f.fetch(`http://127.0.0.2:${port}/`))).toBe('blocked_address');
  });
});

describe('SafeFetcher: offline', () => {
  it('opens no socket at all in offline mode', async () => {
    reset();
    const f = make({ isOffline: () => true, respectRobots: true });
    expect(await codeOf(f.fetch(`${base()}/ok`))).toBe('offline');
    expect(await codeOf(f.fetch('https://example.com/'))).toBe('offline');
    expect(connections).toBe(0);
    expect(requests.length).toBe(0);
  });

  it('stops following redirects when offline mode is switched on mid-way', async () => {
    let offline = false;
    routes.set('/flip', (_q, res) => {
      offline = true;
      res.statusCode = 302;
      res.setHeader('location', '/ok');
      res.end();
    });
    reset();
    expect(await codeOf(make({ isOffline: () => offline }).fetch(`${base()}/flip`))).toBe('offline');
    expect(requests.map((r) => r.url)).toEqual(['/flip']);
  });
});

describe('SafeFetcher: cache, rate limit, robots', () => {
  it('reuses a response within the cache time and reports it', async () => {
    let hits = 0;
    routes.set('/cached', (_q, res) => {
      hits++;
      res.setHeader('content-type', 'text/plain');
      res.end(`v${hits}`);
    });
    let now = 1_000_000;
    const f = make({ cacheTtlMs: 1000, now: () => now });
    const a = await f.fetch(`${base()}/cached?utm_source=x`);
    const b = await f.fetch(`${base()}/cached#section`);
    expect([a.cache, b.cache]).toEqual(['miss', 'hit']);
    expect(b.text).toBe('v1');
    expect(b.retrievedAt).toBe(a.retrievedAt);
    now += 2000;
    const c = await f.fetch(`${base()}/cached`);
    expect(c.cache).toBe('miss');
    expect(c.text).toBe('v2');
    const d = await f.fetch(`${base()}/cached`, { noCache: true });
    expect(d.text).toBe('v3');
    expect(hits).toBe(3);
  });

  it('spaces requests to one host', async () => {
    routes.set('/rl', html('x'));
    const f = make({ minHostIntervalMs: 120 });
    const started = Date.now();
    await Promise.all([f.fetch(`${base()}/rl?1`), f.fetch(`${base()}/rl?2`), f.fetch(`${base()}/rl?3`)]);
    expect(Date.now() - started).toBeGreaterThanOrEqual(230);
  });

  it('limits requests in flight', async () => {
    let active = 0;
    let peak = 0;
    routes.set('/conc', (_q, res) => {
      active++;
      peak = Math.max(peak, active);
      setTimeout(() => {
        active--;
        res.setHeader('content-type', 'text/plain');
        res.end('x');
      }, 40);
    });
    const f = make({ maxConcurrent: 2 });
    await Promise.all([1, 2, 3, 4, 5].map((i) => f.fetch(`${base()}/conc?${i}`)));
    expect(peak).toBeLessThanOrEqual(2);
  });

  it('honours robots.txt and fetches it once per origin', async () => {
    routes.set('/robots.txt', (_q, res) => {
      res.setHeader('content-type', 'text/plain');
      res.end('User-agent: *\nDisallow: /private/\nAllow: /private/open\n\nUser-agent: somebot\nDisallow: /\n');
    });
    routes.set('/private/x', html('secret'));
    routes.set('/private/open', html('open'));
    reset();
    const f = make({ respectRobots: true });
    expect(await codeOf(f.fetch(`${base()}/private/x`))).toBe('robots_disallowed');
    expect((await f.fetch(`${base()}/private/open`)).text).toBe('open');
    expect((await f.fetch(`${base()}/ok`)).status).toBe(200);
    expect(requests.filter((r) => r.url === '/robots.txt').length).toBe(1);
    expect(requests.some((r) => r.url === '/private/x')).toBe(false);
    routes.delete('/robots.txt');
    // No robots.txt (404): allowed.
    expect((await make({ respectRobots: true }).fetch(`${base()}/private/x`)).text).toBe('secret');
  });

  it('parses robots rules: own agent group wins, longest match, Allow on a tie, wildcards', () => {
    const own = parseRobots('User-agent: *\nDisallow: /\n\nUser-agent: cortexchat-research\nDisallow: /no\n');
    expect(robotsDecision(own, '/yes')).toBe(true);
    expect(robotsDecision(own, '/no/page')).toBe(false);
    const rules = parseRobots('User-agent: *\nDisallow: /a\nAllow: /a/b\nDisallow: /*.pdf$\nDisallow: /tie\nAllow: /tie\nDisallow:\n');
    expect(robotsDecision(rules, '/a/c')).toBe(false);
    expect(robotsDecision(rules, '/a/b/c')).toBe(true);
    expect(robotsDecision(rules, '/x/file.pdf')).toBe(false);
    expect(robotsDecision(rules, '/x/file.pdf?x=1')).toBe(true);
    expect(robotsDecision(rules, '/tie')).toBe(true);
    expect(robotsDecision(parseRobots(''), '/anything')).toBe(true);
  });
});
