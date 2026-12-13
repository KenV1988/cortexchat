import { randomUUID } from 'node:crypto';
import { and, asc, eq, inArray, lt, lte } from 'drizzle-orm';
import type { Db } from './client.js';
import { jobs } from './schema.js';

export type JobStatus = 'pending' | 'running' | 'done' | 'failed';

export interface Job {
  id: string;
  type: string;
  dedupeKey: string | null;
  payload: unknown;
  status: JobStatus;
  attempts: number;
  maxAttempts: number;
  runAfter: number;
  lastError: string | null;
}

export interface EnqueueOptions {
  type: string;
  payload?: unknown;
  /** While a pending job with this key exists, enqueueing again returns it instead of adding a duplicate. */
  dedupeKey?: string;
  runAfter?: number;
  maxAttempts?: number;
}

const BASE_BACKOFF_MS = 5_000;
const MAX_BACKOFF_MS = 15 * 60_000;

/** Delay before retry number `attempts` (1-based): 5s, 10s, 20s, … capped at 15 minutes. */
export function retryDelayMs(attempts: number): number {
  return Math.min(BASE_BACKOFF_MS * 2 ** Math.max(attempts - 1, 0), MAX_BACKOFF_MS);
}

function toJob(row: typeof jobs.$inferSelect): Job {
  let payload: unknown = {};
  try {
    payload = JSON.parse(row.payload);
  } catch {
    // A corrupt payload is surfaced to the handler as an empty object; the handler decides whether that is fatal.
  }
  return {
    id: row.id,
    type: row.type,
    dedupeKey: row.dedupeKey,
    payload,
    status: row.status as JobStatus,
    attempts: row.attempts,
    maxAttempts: row.maxAttempts,
    runAfter: row.runAfter,
    lastError: row.lastError,
  };
}

/**
 * SQLite-backed job queue. Every state change is a single statement or a
 * transaction, so a crash at any point leaves each job either pending,
 * running (recovered by `recoverStale`) or finished — never lost.
 */
export class JobQueue {
  constructor(
    private readonly db: Db,
    private readonly now: () => number = Date.now,
  ) {}

  enqueue(options: EnqueueOptions): Job {
    const now = this.now();
    return this.db.transaction((tx) => {
      if (options.dedupeKey) {
        const [existing] = tx
          .select()
          .from(jobs)
          .where(and(eq(jobs.dedupeKey, options.dedupeKey), eq(jobs.status, 'pending')))
          .limit(1)
          .all();
        if (existing) {
          // Newer payload wins, and an earlier requested start is honoured.
          const runAfter = Math.min(existing.runAfter, options.runAfter ?? now);
          tx.update(jobs)
            .set({ payload: JSON.stringify(options.payload ?? {}), runAfter, updatedAt: now })
            .where(eq(jobs.id, existing.id))
            .run();
          return toJob({ ...existing, payload: JSON.stringify(options.payload ?? {}), runAfter });
        }
      }
      const row: typeof jobs.$inferInsert = {
        id: randomUUID(),
        type: options.type,
        dedupeKey: options.dedupeKey ?? null,
        payload: JSON.stringify(options.payload ?? {}),
        status: 'pending',
        attempts: 0,
        maxAttempts: options.maxAttempts ?? 6,
        runAfter: options.runAfter ?? now,
        createdAt: now,
        updatedAt: now,
      };
      tx.insert(jobs).values(row).run();
      const [inserted] = tx.select().from(jobs).where(eq(jobs.id, row.id)).all();
      return toJob(inserted!);
    });
  }

  /** Atomically takes the oldest due pending job and marks it running. */
  claimNext(types?: string[]): Job | undefined {
    const now = this.now();
    return this.db.transaction((tx) => {
      const [next] = tx
        .select()
        .from(jobs)
        .where(
          and(eq(jobs.status, 'pending'), lte(jobs.runAfter, now), ...(types && types.length ? [inArray(jobs.type, types)] : [])),
        )
        .orderBy(asc(jobs.runAfter), asc(jobs.createdAt))
        .limit(1)
        .all();
      if (!next) return undefined;
      const attempts = next.attempts + 1;
      tx.update(jobs).set({ status: 'running', attempts, updatedAt: now }).where(eq(jobs.id, next.id)).run();
      return toJob({ ...next, status: 'running', attempts });
    });
  }

  complete(id: string): void {
    this.db.update(jobs).set({ status: 'done', lastError: null, updatedAt: this.now() }).where(eq(jobs.id, id)).run();
  }

  /** Records a failure: schedules a retry with exponential backoff, or marks the job failed once attempts run out. */
  fail(id: string, error: unknown): JobStatus {
    const now = this.now();
    const message = (error instanceof Error ? error.message : String(error)).slice(0, 2000);
    return this.db.transaction((tx) => {
      const [row] = tx.select().from(jobs).where(eq(jobs.id, id)).all();
      if (!row) return 'failed';
      const exhausted = row.attempts >= row.maxAttempts;
      const status: JobStatus = exhausted ? 'failed' : 'pending';
      tx.update(jobs)
        .set({ status, lastError: message, runAfter: exhausted ? row.runAfter : now + retryDelayMs(row.attempts), updatedAt: now })
        .where(eq(jobs.id, id))
        .run();
      return status;
    });
  }

  /**
   * Returns jobs left "running" by a process that died (or by a handler that
   * hung) to the pending state. Call at startup with staleMs = 0.
   */
  recoverStale(staleMs: number): number {
    const now = this.now();
    const result = this.db
      .update(jobs)
      .set({ status: 'pending', updatedAt: now })
      .where(and(eq(jobs.status, 'running'), lte(jobs.updatedAt, now - staleMs)))
      .run();
    return result.changes;
  }

  /** Gives permanently failed jobs of the given types another full set of attempts. */
  retryFailed(types?: string[]): number {
    const now = this.now();
    const result = this.db
      .update(jobs)
      .set({ status: 'pending', attempts: 0, runAfter: now, updatedAt: now })
      .where(and(eq(jobs.status, 'failed'), ...(types && types.length ? [inArray(jobs.type, types)] : [])))
      .run();
    return result.changes;
  }

  /** Deletes finished jobs older than `olderThanMs` so the table stays small. */
  pruneDone(olderThanMs: number): number {
    const result = this.db
      .delete(jobs)
      .where(and(eq(jobs.status, 'done'), lt(jobs.updatedAt, this.now() - olderThanMs)))
      .run();
    return result.changes;
  }

  /** Time of the earliest pending job, if any — lets a runner sleep exactly until work is due. */
  nextRunAt(): number | undefined {
    const [row] = this.db.select().from(jobs).where(eq(jobs.status, 'pending')).orderBy(asc(jobs.runAfter)).limit(1).all();
    return row?.runAfter;
  }

  /**
   * Removes jobs that have not started, by dedupe key. Used when what they
   * were about is deleted, so that nothing is derived from it afterwards.
   */
  removePending(dedupeKeys: string[]): number {
    if (dedupeKeys.length === 0) return 0;
    return this.db
      .delete(jobs)
      .where(and(inArray(jobs.dedupeKey, dedupeKeys), inArray(jobs.status, ['pending', 'failed'])))
      .run().changes;
  }

  counts(): Record<JobStatus, number> {
    const counts: Record<JobStatus, number> = { pending: 0, running: 0, done: 0, failed: 0 };
    for (const row of this.db.select().from(jobs).all()) {
      counts[row.status as JobStatus] = (counts[row.status as JobStatus] ?? 0) + 1;
    }
    return counts;
  }

  get(id: string): Job | undefined {
    const row = this.db.select().from(jobs).where(eq(jobs.id, id)).get();
    return row ? toJob(row) : undefined;
  }

  list(status?: JobStatus): Job[] {
    const rows = status ? this.db.select().from(jobs).where(eq(jobs.status, status)).all() : this.db.select().from(jobs).all();
    return rows.map(toJob);
  }
}

export type JobHandler = (job: Job) => Promise<void>;

/**
 * Runs queued jobs one at a time (local hardware is the scarce resource, so
 * background work never competes with itself). `runUntilIdle` processes
 * everything currently due and returns; scheduling repeated runs is the
 * caller's concern.
 */
export class JobRunner {
  private running: Promise<number> | undefined;

  constructor(
    private readonly queue: JobQueue,
    private readonly handlers: Record<string, JobHandler>,
    private readonly onError: (job: Job, error: unknown) => void = () => {},
  ) {}

  /** Processes due jobs until none are left. Concurrent calls share one run. */
  runUntilIdle(): Promise<number> {
    if (!this.running) {
      this.running = this.drain().finally(() => {
        this.running = undefined;
      });
    }
    return this.running;
  }

  private async drain(): Promise<number> {
    let processed = 0;
    for (;;) {
      const job = this.queue.claimNext(Object.keys(this.handlers));
      if (!job) return processed;
      const handler = this.handlers[job.type];
      try {
        if (!handler) throw new Error(`no handler registered for job type "${job.type}"`);
        await handler(job);
        this.queue.complete(job.id);
      } catch (error) {
        this.queue.fail(job.id, error);
        this.onError(job, error);
      }
      processed++;
    }
  }
}
