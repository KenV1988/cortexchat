import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createDb } from '@cortexchat/db';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import { describe, expect, it } from 'vitest';
import { searchEverything } from '../search';

const MIGRATIONS = path.resolve(__dirname, '../../../../../packages/db/drizzle');

/**
 * Search time on a seeded database. Not part of the ordinary run (it
 * seeds 50,000 messages): `SEARCH_BENCH=1 pnpm --filter @cortexchat/web exec vitest run lib/server/__tests__/searchLatency.test.ts`.
 */
describe.skipIf(!process.env.SEARCH_BENCH)('search latency (2,000 conversations, 50,000 messages)', () => {
  it('stays bounded', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'cortexchat-searchbench-'));
    const { db, sqlite } = createDb(path.join(dir, 's.sqlite'));
    migrate(db, { migrationsFolder: MIGRATIONS });
    const words = 'arve klient tellimus server deploy invoice customer report budget meeting kohtumine eelarve aruanne projekt database migration error timeout cache index query memory model token window router laud tool raamat linn maja auto'.split(' ');
    let seed = 7;
    const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
    const sentence = (n: number) => Array.from({ length: n }, () => words[Math.floor(rnd() * words.length)]).join(' ');
    const insertC = sqlite.prepare('INSERT INTO conversations (id, title, created_at, updated_at) VALUES (?, ?, ?, ?)');
    const insertM = sqlite.prepare('INSERT INTO messages (id, conversation_id, role, content, created_at, parent_id) VALUES (?, ?, ?, ?, ?, ?)');
    sqlite.transaction(() => {
      for (let c = 0; c < 2000; c++) {
        insertC.run(`c${c}`, sentence(4), c, c);
        for (let m = 0; m < 25; m++) insertM.run(`c${c}m${m}`, `c${c}`, m % 2 ? 'assistant' : 'user', sentence(60), c * 100 + m, m ? `c${c}m${m - 1}` : null);
      }
    })();
    const queries = ['arve klient', 'invoice', '"server deploy"', 'eelarve aruanne projekt', 'migration error timeout', 'kohtumine', 'budget meeting report', 'zzzunknown'];
    const times: number[] = [];
    for (let round = 0; round < 25; round++) {
      for (const q of queries) {
        const started = performance.now();
        searchEverything({ db }, { q, limit: 20 });
        times.push(performance.now() - started);
      }
    }
    times.sort((a, b) => a - b);
    const at = (p: number) => times[Math.min(times.length - 1, Math.floor(times.length * p))]!;
    console.log(`search latency over ${times.length} queries: p50 ${at(0.5).toFixed(1)} ms, p95 ${at(0.95).toFixed(1)} ms, max ${at(1).toFixed(1)} ms`);
    expect(at(0.95)).toBeLessThan(1500);
    sqlite.close();
    if (existsSync(dir)) rmSync(dir, { recursive: true, force: true });
  }, 300_000);
});
