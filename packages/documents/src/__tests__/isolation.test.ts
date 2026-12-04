import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';
import { detectType } from '../detect.js';
import { DEFAULT_LIMITS } from '../limits.js';
import type { parseIsolated as ParseIsolated } from '../isolated.js';
import { fixture } from './helpers.js';

const DIST = fileURLToPath(new URL('../../dist', import.meta.url));

// The compiled build is used on purpose: only it has the worker file, so this exercises the real worker thread.
const load = async (): Promise<typeof ParseIsolated> => ((await import('../../dist/isolated.js' as string)) as { parseIsolated: typeof ParseIsolated }).parseIsolated;

describe('parsing in a limited worker thread', () => {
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

  it('stops a parse that needs more memory than allowed, without taking the process down', () => {
    // Run in a child process without NODE_OPTIONS: a process-wide --max-old-space-size replaces the per-worker limit
    // (see parseMemoryLimitEnforced), and some environments set one.
    const script = `
      const { parseIsolated, parseMemoryLimitEnforced } = await import(${JSON.stringify(pathToFileURL(path.join(DIST, 'isolated.js')).href)});
      const { detectType } = await import(${JSON.stringify(pathToFileURL(path.join(DIST, 'detect.js')).href)});
      const { DEFAULT_LIMITS } = await import(${JSON.stringify(pathToFileURL(path.join(DIST, 'limits.js')).href)});
      const rows = Array.from({ length: 400000 }, (_, i) => i + ',customer number ' + i + ',' + i * 1.5 + ',note ' + 'x'.repeat(40)).join('\\n');
      const bytes = new TextEncoder().encode('id,name,amount,note\\n' + rows);
      const limits = { ...DEFAULT_LIMITS, parseMemoryMb: 8, maxRows: 1000000, maxDataRows: 1000000 };
      const code = await parseIsolated(bytes, await detectType(bytes, 'big.csv', limits), limits).then(() => 'parsed', (e) => (console.error(e.message), e.code));
      console.log(JSON.stringify({ enforced: parseMemoryLimitEnforced(), code, alive: true }));
    `;
    const env = { ...process.env };
    delete env.NODE_OPTIONS;
    const out = execFileSync(process.execPath, ['--input-type=module', '-e', script], { env, encoding: 'utf8', timeout: 60_000 });
    expect(JSON.parse(out.trim().split('\n').pop()!)).toEqual({ enforced: true, code: 'out_of_memory', alive: true });
  }, 70_000);

  it('says when the memory ceiling is not in force', async () => {
    const { parseMemoryLimitEnforced } = (await import('../../dist/isolated.js' as string)) as { parseMemoryLimitEnforced: () => boolean };
    const before = process.env.NODE_OPTIONS;
    try {
      process.env.NODE_OPTIONS = '--max-old-space-size=4096';
      expect(parseMemoryLimitEnforced()).toBe(false);
      delete process.env.NODE_OPTIONS;
      expect(parseMemoryLimitEnforced()).toBe(!process.execArgv.some((a) => a.includes('max-old-space-size')));
    } finally {
      if (before === undefined) delete process.env.NODE_OPTIONS;
      else process.env.NODE_OPTIONS = before;
    }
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
