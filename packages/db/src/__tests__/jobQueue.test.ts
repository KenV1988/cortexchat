import { fileURLToPath } from 'node:url';
import { existsSync, rmSync } from 'node:fs';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createDb } from '../client.js';
import { JobQueue, JobRunner, retryDelayMs } from '../jobQueue.js';

const TEST_DB_PATH = './data/__jobs_test__.sqlite';

describe('JobQueue', () => {
  let ctx: ReturnType<typeof createDb>;
  let now: number;
  let queue: JobQueue;

  beforeEach(() => {
    ctx = createDb(TEST_DB_PATH);
    migrate(ctx.db, { migrationsFolder: fileURLToPath(new URL('../../drizzle', import.meta.url)) });
    now = 1_000_000;
    queue = new JobQueue(ctx.db, () => now);
  });

  afterEach(() => {
    ctx.sqlite.close();
    for (const suffix of ['', '-wal', '-shm']) {
      const p = TEST_DB_PATH + suffix;
      if (existsSync(p)) rmSync(p);
    }
  });

  it('returns one job by id, or undefined', () => {
    const job = queue.enqueue({ type: 'generate_image', payload: { prompt: 'a cat' } });
    expect(queue.get(job.id)).toMatchObject({ id: job.id, type: 'generate_image', status: 'pending', payload: { prompt: 'a cat' } });
    expect(queue.get('missing')).toBeUndefined();
  });

  it('runs jobs oldest first and round-trips the payload', () => {
    queue.enqueue({ type: 'a', payload: { n: 1 } });
    now += 10;
    queue.enqueue({ type: 'a', payload: { n: 2 } });
    expect(queue.claimNext()?.payload).toEqual({ n: 1 });
    expect(queue.claimNext()?.payload).toEqual({ n: 2 });
    expect(queue.claimNext()).toBeUndefined();
  });

  it('coalesces pending jobs with the same dedupe key, keeping the newest payload', () => {
    const first = queue.enqueue({ type: 'summarize', dedupeKey: 'c1', payload: { through: 'm1' } });
    const second = queue.enqueue({ type: 'summarize', dedupeKey: 'c1', payload: { through: 'm5' } });
    expect(second.id).toBe(first.id);
    expect(queue.counts().pending).toBe(1);
    expect(queue.claimNext()?.payload).toEqual({ through: 'm5' });
  });

  it('queues new work behind a job of the same key that is already running', () => {
    queue.enqueue({ type: 'summarize', dedupeKey: 'c1' });
    queue.claimNext();
    queue.enqueue({ type: 'summarize', dedupeKey: 'c1' });
    expect(queue.counts()).toMatchObject({ running: 1, pending: 1 });
  });

  it('retries a failed job with exponential backoff and gives up after maxAttempts', () => {
    const job = queue.enqueue({ type: 'a', maxAttempts: 3 });

    expect(queue.claimNext()?.attempts).toBe(1);
    expect(queue.fail(job.id, new Error('boom'))).toBe('pending');
    expect(queue.claimNext()).toBeUndefined(); // not due yet
    now += retryDelayMs(1);
    expect(queue.claimNext()?.attempts).toBe(2);
    expect(queue.fail(job.id, new Error('boom'))).toBe('pending');
    now += retryDelayMs(2);
    expect(queue.claimNext()?.attempts).toBe(3);
    expect(queue.fail(job.id, new Error('final'))).toBe('failed');

    now += 10 * 60 * 60 * 1000;
    expect(queue.claimNext()).toBeUndefined();
    expect(queue.list('failed')[0]?.lastError).toBe('final');
  });

  it('backoff grows and is capped', () => {
    expect(retryDelayMs(1)).toBe(5_000);
    expect(retryDelayMs(2)).toBe(10_000);
    expect(retryDelayMs(30)).toBe(15 * 60_000);
  });

  it('recovers jobs left running by a process that died', () => {
    queue.enqueue({ type: 'a', payload: { n: 1 } });
    expect(queue.claimNext()).toBeDefined();
    expect(queue.claimNext()).toBeUndefined();

    // Simulated restart: a fresh queue over the same database.
    const afterRestart = new JobQueue(ctx.db, () => now);
    expect(afterRestart.recoverStale(0)).toBe(1);
    expect(afterRestart.claimNext()?.payload).toEqual({ n: 1 });
  });

  it('gives failed jobs a fresh start on request and prunes old finished ones', () => {
    const job = queue.enqueue({ type: 'a', maxAttempts: 1 });
    queue.claimNext();
    queue.fail(job.id, 'x');
    expect(queue.retryFailed(['a'])).toBe(1);
    const again = queue.claimNext();
    expect(again?.attempts).toBe(1);
    queue.complete(again!.id);

    expect(queue.pruneDone(1000)).toBe(0);
    now += 2000;
    expect(queue.pruneDone(1000)).toBe(1);
  });

  it('reports when the next pending job is due', () => {
    expect(queue.nextRunAt()).toBeUndefined();
    queue.enqueue({ type: 'a', runAfter: now + 500 });
    expect(queue.nextRunAt()).toBe(now + 500);
  });
});

describe('JobRunner', () => {
  let ctx: ReturnType<typeof createDb>;
  let queue: JobQueue;

  beforeEach(() => {
    ctx = createDb(TEST_DB_PATH);
    migrate(ctx.db, { migrationsFolder: fileURLToPath(new URL('../../drizzle', import.meta.url)) });
    queue = new JobQueue(ctx.db);
  });

  afterEach(() => {
    ctx.sqlite.close();
    for (const suffix of ['', '-wal', '-shm']) {
      const p = TEST_DB_PATH + suffix;
      if (existsSync(p)) rmSync(p);
    }
  });

  it('processes jobs one at a time, in order', async () => {
    const order: string[] = [];
    let active = 0;
    let maxActive = 0;
    const runner = new JobRunner(queue, {
      work: async (job) => {
        active++;
        maxActive = Math.max(maxActive, active);
        await new Promise((r) => setTimeout(r, 5));
        order.push((job.payload as { n: string }).n);
        active--;
      },
    });
    for (const n of ['1', '2', '3']) queue.enqueue({ type: 'work', payload: { n } });

    // Concurrent kicks share a single run.
    const [a, b] = await Promise.all([runner.runUntilIdle(), runner.runUntilIdle()]);
    expect(a).toBe(3);
    expect(b).toBe(3);
    expect(order).toEqual(['1', '2', '3']);
    expect(maxActive).toBe(1);
    expect(queue.counts().done).toBe(3);
  });

  it('keeps a failing job for retry and carries on with the rest', async () => {
    const errors: string[] = [];
    const runner = new JobRunner(
      queue,
      {
        bad: async () => {
          throw new Error('model unavailable');
        },
        good: async () => {},
      },
      (job, error) => errors.push(`${job.type}: ${(error as Error).message}`),
    );
    queue.enqueue({ type: 'bad' });
    queue.enqueue({ type: 'good' });

    await runner.runUntilIdle();
    expect(errors).toEqual(['bad: model unavailable']);
    expect(queue.counts()).toMatchObject({ pending: 1, done: 1 });
    expect(queue.list('pending')[0]?.lastError).toBe('model unavailable');
  });

  it('leaves jobs of unknown types alone rather than failing them', async () => {
    queue.enqueue({ type: 'from-a-newer-version' });
    const runner = new JobRunner(queue, { known: async () => {} });
    expect(await runner.runUntilIdle()).toBe(0);
    expect(queue.counts().pending).toBe(1);
  });

  it('removes queued work by key without touching work that is running or finished', () => {
    const q = queue;
    q.enqueue({ type: 'a', dedupeKey: 'k1' });
    q.enqueue({ type: 'a', dedupeKey: 'k2' });
    const running = q.claimNext()!;
    expect(q.removePending(['k1', 'k2', 'missing'])).toBe(1);
    expect(q.list().map((j) => j.id)).toEqual([running.id]);
    expect(q.removePending([])).toBe(0);
  });
});
