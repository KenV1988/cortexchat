import { describe, expect, it } from 'vitest';
import { describeEmbeddings } from '../healthEmbeddings';

describe('/api/health embedding line', () => {
  it('answers within its bound when the embedding check hangs (regression: the desktop window waited up to a minute)', async () => {
    const started = Date.now();
    const text = await describeEmbeddings(() => new Promise(() => {}), { waitMs: 50, uptimeSeconds: 12, starting: true });
    expect(Date.now() - started).toBeLessThan(1000);
    expect(text).toMatch(/still checking/);
  });

  it('reports the result when the check is quick', async () => {
    const found = await describeEmbeddings(async () => ({ provider: undefined, reason: 'keyword-only' }), { waitMs: 500, uptimeSeconds: 200, starting: false });
    expect(found).toBe('keyword-only');
    const early = await describeEmbeddings(async () => ({ provider: undefined, reason: 'none yet' }), { waitMs: 500, uptimeSeconds: 5, starting: true });
    expect(early).toMatch(/^not found yet/);
  });

  it('a check that fails after the bound does not become an unhandled rejection', async () => {
    let reject!: (e: Error) => void;
    const text = await describeEmbeddings(() => new Promise((_, r) => { reject = r; }), { waitMs: 20, uptimeSeconds: 1, starting: true });
    reject(new Error('late'));
    await new Promise((r) => setTimeout(r, 20));
    expect(text).toMatch(/still checking/);
  });
});
