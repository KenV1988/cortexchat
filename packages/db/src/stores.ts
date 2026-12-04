import { eq } from 'drizzle-orm';
import type { Db } from './client.js';
import { modelStats, settings } from './schema.js';

/** Key/value settings stored as JSON. Reading a missing or corrupt value returns `undefined`, never throws. */
export class SettingsStore {
  constructor(
    private readonly db: Db,
    private readonly now: () => number = () => Date.now(),
  ) {}

  get(key: string): unknown {
    const row = this.db.select().from(settings).where(eq(settings.key, key)).get();
    if (!row) return undefined;
    try {
      return JSON.parse(row.value) as unknown;
    } catch {
      return undefined;
    }
  }

  set(key: string, value: unknown): void {
    const json = JSON.stringify(value);
    const updatedAt = this.now();
    this.db
      .insert(settings)
      .values({ key, value: json, updatedAt })
      .onConflictDoUpdate({ target: settings.key, set: { value: json, updatedAt } })
      .run();
  }
}

export type ModelStatsRow = typeof modelStats.$inferSelect;

export interface CallMeasurement {
  tokensPerSecond?: number;
  ttftMs?: number;
  loadMs?: number;
  tokenRatio?: number;
}

/** Weight of the newest sample in the moving averages. */
const ALPHA = 0.3;

function average(previous: number | null | undefined, sample: number | undefined): number | null {
  if (sample === undefined || !Number.isFinite(sample) || sample <= 0) return previous ?? null;
  return previous === null || previous === undefined ? sample : previous * (1 - ALPHA) + sample * ALPHA;
}

export class ModelStatsStore {
  constructor(
    private readonly db: Db,
    private readonly now: () => number = () => Date.now(),
  ) {}

  get(key: string): ModelStatsRow | undefined {
    return this.db.select().from(modelStats).where(eq(modelStats.key, key)).get();
  }

  all(): ModelStatsRow[] {
    return this.db.select().from(modelStats).all();
  }

  private upsert(key: string, change: (row: ModelStatsRow | undefined) => Partial<ModelStatsRow>): void {
    this.db.transaction((tx) => {
      const row = tx.select().from(modelStats).where(eq(modelStats.key, key)).get();
      const updatedAt = this.now();
      const values = change(row);
      if (row) tx.update(modelStats).set({ ...values, updatedAt }).where(eq(modelStats.key, key)).run();
      else tx.insert(modelStats).values({ key, ...values, updatedAt }).run();
    });
  }

  recordSuccess(key: string, m: CallMeasurement = {}): void {
    this.upsert(key, (row) => ({
      calls: (row?.calls ?? 0) + 1,
      consecutiveFailures: 0,
      lastSuccessAt: this.now(),
      tokensPerSecond: average(row?.tokensPerSecond, m.tokensPerSecond),
      ttftMs: average(row?.ttftMs, m.ttftMs),
      // A load time of 0 means "already loaded"; it says nothing about how long loading takes.
      loadMs: average(row?.loadMs, m.loadMs !== undefined && m.loadMs >= 50 ? m.loadMs : undefined),
      tokenRatio: average(row?.tokenRatio, m.tokenRatio),
    }));
  }

  recordFailure(key: string, kind: string, message: string): void {
    this.upsert(key, (row) => ({
      calls: (row?.calls ?? 0) + 1,
      failures: (row?.failures ?? 0) + 1,
      consecutiveFailures: (row?.consecutiveFailures ?? 0) + 1,
      lastErrorKind: kind,
      lastError: message.slice(0, 500),
      lastFailureAt: this.now(),
    }));
  }

  recordFootprint(key: string, footprint: { memoryMb: number; vramMb: number; contextTokens?: number }): void {
    this.upsert(key, () => ({
      memoryMb: footprint.memoryMb,
      vramMb: footprint.vramMb,
      memoryContextTokens: footprint.contextTokens ?? null,
    }));
  }

  /** Clears the failure streak so the model can be tried again right away. Measurements are kept. */
  resetHealth(key: string): void {
    this.upsert(key, () => ({ consecutiveFailures: 0 }));
  }
}
