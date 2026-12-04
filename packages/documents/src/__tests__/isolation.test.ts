import { execFileSync, fork } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';
import { detectType } from '../detect.js';
import { DEFAULT_LIMITS } from '../limits.js';
import type { parseIsolated as ParseIsolated } from '../isolated.js';
import { fixture } from './helpers.js';

const DIST = fileURLToPath(new URL('../../dist', import.meta.url));

// The compiled build is used on purpose: only it has the entry file, so this exercises the real parsing process.
const load = async (): Promise<typeof ParseIsolated> => ((await import('../../dist/isolated.js' as string)) as { parseIsolated: typeof ParseIsolated }).parseIsolated;

describe('parsing in a separate, limited process', () => {
  it('parses in the worker and returns the same model', async () => {
    const parseIsolated = await load();
    const bytes = fixture('handbook.pdf');
    const out = await parseIsolated(bytes, await detectType(bytes, 'handbook.pdf', DEFAULT_LIMITS), DEFAULT_LIMITS);
    expect(out.document.metadata.pageCount).toBe(3);
    expect(bytes.length).toBeGreaterThan(0); // the caller's buffer is still usable
  });

  it('reports a parser refusal with its code', async () => {
    const parseIsolated = await load();
    const bytes = fixture('xxe.docx');
    await expect(parseIsolated(bytes, await detectType(bytes, 'xxe.docx', DEFAULT_LIMITS), DEFAULT_LIMITS)).rejects.toMatchObject({ code: 'xml_entities' });
  });

  it('stops a parse that exceeds the time limit', async () => {
    const parseIsolated = await load();
    const bytes = fixture('handbook.pdf');
    await expect(parseIsolated(bytes, await detectType(bytes, 'handbook.pdf', DEFAULT_LIMITS), { ...DEFAULT_LIMITS, parseTimeoutMs: 1 })).rejects.toMatchObject({ code: 'timeout' });
  });

  it('stops a parse that needs more heap than allowed, without taking the application down', async () => {
    const parseIsolated = await load();
    const rows = Array.from({ length: 400000 }, (_, i) => i + ',customer number ' + i + ',' + i * 1.5 + ',note ' + 'x'.repeat(40)).join('\n');
    const bytes = new TextEncoder().encode('id,name,amount,note\n' + rows);
    const limits = { ...DEFAULT_LIMITS, parseMemoryMb: 24, maxRows: 1000000, maxDataRows: 1000000 };
    await expect(parseIsolated(bytes, await detectType(bytes, 'big.csv', limits), limits)).rejects.toMatchObject({ code: 'out_of_memory' });
  }, 70_000);

  it('the ceiling holds although this process was started with a global heap option', async () => {
    // Regression: a process-wide --max-old-space-size (in NODE_OPTIONS) used to replace the limit of a worker thread.
    const { parseMemoryLimitEnforced, parseIsolationKind } = (await import('../../dist/isolated.js' as string)) as { parseMemoryLimitEnforced: () => boolean; parseIsolationKind: () => string };
    const script = `
      const { parseIsolated, parseMemoryLimitEnforced } = await import(${JSON.stringify(pathToFileURL(path.join(DIST, 'isolated.js')).href)});
      const { detectType } = await import(${JSON.stringify(pathToFileURL(path.join(DIST, 'detect.js')).href)});
      const { DEFAULT_LIMITS } = await import(${JSON.stringify(pathToFileURL(path.join(DIST, 'limits.js')).href)});
      const rows = Array.from({ length: 400000 }, (_, i) => i + ',customer number ' + i + ',' + i * 1.5 + ',note ' + 'x'.repeat(40)).join('\\n');
      const bytes = new TextEncoder().encode('id,name,amount,note\\n' + rows);
      const limits = { ...DEFAULT_LIMITS, parseMemoryMb: 24, maxRows: 1000000, maxDataRows: 1000000 };
      const code = await parseIsolated(bytes, await detectType(bytes, 'big.csv', limits), limits).then(() => 'parsed', (e) => e.code);
      console.log(JSON.stringify({ enforced: parseMemoryLimitEnforced(), code, alive: true }));
    `;
    const out = execFileSync(process.execPath, ['--input-type=module', '-e', script], { env: { ...process.env, NODE_OPTIONS: '--max-old-space-size=8192' }, encoding: 'utf8', timeout: 60_000 });
    expect(JSON.parse(out.trim().split('\n').pop()!)).toEqual({ enforced: true, code: 'out_of_memory', alive: true });
    expect(parseMemoryLimitEnforced()).toBe(true);
    expect(parseIsolationKind()).toBe('process');
  }, 70_000);

  it('the parsing process is ended when it is stopped, and its temporary directory is removed', async () => {
    const parseIsolated = await load();
    const before = new Set(readdirSync(os.tmpdir()).filter((n) => n.startsWith('cortexchat-parse-')));
    const bytes = fixture('handbook.pdf');
    const type = await detectType(bytes, 'handbook.pdf', DEFAULT_LIMITS);
    await parseIsolated(bytes, type, DEFAULT_LIMITS);
    await expect(parseIsolated(bytes, type, { ...DEFAULT_LIMITS, parseTimeoutMs: 1 })).rejects.toMatchObject({ code: 'timeout' });
    const left = readdirSync(os.tmpdir()).filter((n) => n.startsWith('cortexchat-parse-') && !before.has(n));
    expect(left).toEqual([]);
    if (process.platform === 'linux') {
      await new Promise((r) => setTimeout(r, 300));
      const hosts = readdirSync('/proc').filter((p) => /^\d+$/.test(p)).filter((p) => {
        try {
          return readFileSync(`/proc/${p}/cmdline`, 'utf8').includes('parseHost.js') && readFileSync(`/proc/${p}/stat`, 'utf8').split(') ')[1]?.split(' ')[1] === String(process.pid) && !readFileSync(`/proc/${p}/status`, 'utf8').includes('State:\tZ');
        } catch {
          return false;
        }
      });
      expect(hosts).toEqual([]);
    }
  });

  it('refuses a file over the size limit before any process is started', async () => {
    const parseIsolated = await load();
    const bytes = fixture('handbook.pdf');
    const type = await detectType(bytes, 'handbook.pdf', DEFAULT_LIMITS);
    await expect(parseIsolated(bytes, type, { ...DEFAULT_LIMITS, maxFileBytes: 100 })).rejects.toMatchObject({ code: 'too_large' });
  });

  it('the parsing process gets no secret from the environment and no NODE_OPTIONS', async () => {
    const source = readFileSync(path.join(DIST, 'isolated.js'), 'utf8');
    expect(source).not.toMatch(/env:\s*process\.env/);
    expect(source).not.toMatch(/\.\.\.process\.env/);
    expect(source).toContain('--max-old-space-size=');
  });

  it('the whole-process ceiling (buffers and native memory, which the heap flag does not count) ends the process', async () => {
    // The entry file is started directly with a ceiling below what the process already uses.
    const bytes = fixture('handbook.pdf');
    const type = await detectType(bytes, 'handbook.pdf', DEFAULT_LIMITS);
    const child = fork(path.join(DIST, 'parseHost.js'), [], { serialization: 'advanced', stdio: ['ignore', 'ignore', 'pipe', 'ipc'], env: {} });
    let stderr = '';
    child.stderr!.on('data', (c: Buffer) => (stderr += c.toString()));
    const ended = new Promise<{ code: number | null; signal: string | null }>((resolve) => child.once('exit', (code, signal) => resolve({ code, signal })));
    child.send({ bytes: new Uint8Array(bytes), type, limits: { ...DEFAULT_LIMITS, parseTimeoutMs: 600_000 }, renderScanned: true, rssLimitMb: 1 });
    // Keep it busy long enough for the watchdog to look: never read the reply, the process must be killed anyway.
    const result = await ended;
    expect(stderr).toContain('CORTEXCHAT_PARSE_OUT_OF_MEMORY');
    expect(result.signal === 'SIGKILL' || (result.code !== null && result.code !== 0)).toBe(true);
  }, 30_000);

  it('reads no more pages than the page limit and says what was left out', async () => {
    const parseIsolated = await load();
    const bytes = fixture('handbook.pdf');
    const limits = { ...DEFAULT_LIMITS, maxPages: 1 };
    const out = await parseIsolated(bytes, await detectType(bytes, 'handbook.pdf', limits), limits);
    expect(out.document.warnings).toContain('Only the first 1 of 3 pages were read.');
    expect(JSON.stringify(out.document.blocks)).not.toMatch(/"page":[23]\b/);
  });

  it('stops a running parse when cancelled, not only one that has not started', async () => {
    const parseIsolated = await load();
    const bytes = fixture('handbook.pdf');
    const controller = new AbortController();
    const pending = parseIsolated(bytes, await detectType(bytes, 'handbook.pdf', DEFAULT_LIMITS), DEFAULT_LIMITS, { signal: controller.signal });
    setTimeout(() => controller.abort(), 30);
    await expect(pending).rejects.toMatchObject({ code: 'cancelled' });
  });

  it('stops when cancelled', async () => {
    const parseIsolated = await load();
    const bytes = fixture('handbook.pdf');
    const controller = new AbortController();
    const pending = parseIsolated(bytes, await detectType(bytes, 'handbook.pdf', DEFAULT_LIMITS), DEFAULT_LIMITS, { signal: controller.signal });
    controller.abort();
    await expect(pending).rejects.toMatchObject({ code: 'cancelled' });
  });
});
