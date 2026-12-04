/**
 * Inference scheduler: decides which model call runs next.
 *
 * A local machine can run very few model calls at once without starving the
 * desktop, so every call — the user's reply and all background work — asks
 * for a slot here.
 *
 *  - Slots are limited (one by default).
 *  - The user's request always goes first. Background work that is already
 *    running is asked to stop (its AbortSignal fires) and is run again later;
 *    being interrupted is not a failure.
 *  - Background work cannot be starved for ever: a task that has been
 *    interrupted `maxPreemptions` times is allowed to finish, and waiting
 *    raises a task's rank over time.
 *  - Background work can be paused, and is held back while `canRunBackground`
 *    says the machine is under memory pressure.
 */

export const PRIORITIES = ['user', 'agent', 'context', 'memory', 'embedding', 'summary', 'background'] as const;
export type Priority = (typeof PRIORITIES)[number];

/** Ranks at or above this index are background work: preemptible, pausable, throttled. */
const FIRST_BACKGROUND_RANK = PRIORITIES.indexOf('memory');

export interface ScheduleOptions {
  /** Cancels the task: removed from the queue, or aborted if running. */
  signal?: AbortSignal;
  /** Model the task will use. Among equally ranked tasks the one matching the loaded model runs first, to avoid swaps. */
  modelKey?: string;
  label?: string;
}

export interface SchedulerOptions {
  concurrency?: number;
  /** Waiting this long raises a queued task by one rank (never above `agent`). */
  agingMs?: number;
  /** After this many interruptions a background task is allowed to finish. */
  maxPreemptions?: number;
  /** Background work waits this long after foreground work ends, so a follow-up question does not find the model swapped out. */
  backgroundDelayMs?: number;
  /** Returns false to hold background work (memory pressure). Re-checked every `recheckMs`. */
  canRunBackground?: () => boolean;
  recheckMs?: number;
  now?: () => number;
}

export interface SchedulerSnapshot {
  running: { priority: Priority; label?: string; modelKey?: string }[];
  queued: Record<Priority, number>;
  backgroundPaused: boolean;
  backgroundHeld: boolean;
  concurrency: number;
  preemptions: number;
}

interface Entry {
  priority: Priority;
  rank: number;
  task: (signal: AbortSignal) => Promise<unknown>;
  resolve: (value: unknown) => void;
  reject: (reason: unknown) => void;
  options: ScheduleOptions;
  enqueuedAt: number;
  sequence: number;
  preemptions: number;
  controller?: AbortController;
  preempted?: boolean;
  onExternalAbort?: () => void;
}

export class SchedulerAbortError extends Error {
  constructor(message = 'The task was cancelled.') {
    super(message);
    this.name = 'AbortError';
  }
}

export class InferenceScheduler {
  private readonly queue: Entry[] = [];
  private readonly running = new Set<Entry>();
  private concurrency: number;
  private readonly agingMs: number;
  private readonly maxPreemptions: number;
  private readonly backgroundDelayMs: number;
  private readonly recheckMs: number;
  private readonly canRunBackground: () => boolean;
  private readonly now: () => number;
  private backgroundPaused = false;
  private backgroundHeld = false;
  private lastForegroundEnd = -Infinity;
  private lastModelKey: string | undefined;
  private sequence = 0;
  private preemptionCount = 0;
  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor(options: SchedulerOptions = {}) {
    this.concurrency = Math.max(1, options.concurrency ?? 1);
    this.agingMs = options.agingMs ?? 60_000;
    this.maxPreemptions = options.maxPreemptions ?? 2;
    this.backgroundDelayMs = options.backgroundDelayMs ?? 0;
    this.recheckMs = options.recheckMs ?? 5_000;
    this.canRunBackground = options.canRunBackground ?? (() => true);
    this.now = options.now ?? (() => Date.now());
  }

  /** Runs `task` when a slot is free. The task MUST honour the signal it is given. */
  run<T>(priority: Priority, task: (signal: AbortSignal) => Promise<T>, options: ScheduleOptions = {}): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      if (options.signal?.aborted) {
        reject(new SchedulerAbortError());
        return;
      }
      const entry: Entry = {
        priority,
        rank: PRIORITIES.indexOf(priority),
        task,
        resolve: resolve as (value: unknown) => void,
        reject,
        options,
        enqueuedAt: this.now(),
        sequence: this.sequence++,
        preemptions: 0,
      };
      if (options.signal) {
        entry.onExternalAbort = () => {
          const index = this.queue.indexOf(entry);
          if (index >= 0) {
            this.queue.splice(index, 1);
            reject(new SchedulerAbortError());
          } else {
            entry.controller?.abort();
          }
        };
        options.signal.addEventListener('abort', entry.onExternalAbort, { once: true });
      }
      this.queue.push(entry);
      this.pump();
    });
  }

  setConcurrency(value: number): void {
    this.concurrency = Math.max(1, Math.floor(value));
    this.pump();
  }

  /** Pausing also interrupts background work that is running; it resumes from the queue later. */
  setBackgroundPaused(paused: boolean): void {
    this.backgroundPaused = paused;
    if (paused) this.preemptBackground(true);
    this.pump();
  }

  snapshot(): SchedulerSnapshot {
    const queued = Object.fromEntries(PRIORITIES.map((p) => [p, 0])) as Record<Priority, number>;
    for (const entry of this.queue) queued[entry.priority]++;
    return {
      running: [...this.running].map((e) => ({
        priority: e.priority,
        ...(e.options.label ? { label: e.options.label } : {}),
        ...(e.options.modelKey ? { modelKey: e.options.modelKey } : {}),
      })),
      queued,
      backgroundPaused: this.backgroundPaused,
      backgroundHeld: this.backgroundHeld,
      concurrency: this.concurrency,
      preemptions: this.preemptionCount,
    };
  }

  /** True while a user or agent request is running or waiting. */
  foregroundBusy(): boolean {
    return [...this.running, ...this.queue].some((e) => e.rank < FIRST_BACKGROUND_RANK);
  }

  private isBackground(entry: Entry): boolean {
    return entry.rank >= FIRST_BACKGROUND_RANK;
  }

  private effectiveRank(entry: Entry): number {
    if (entry.rank === 0) return 0;
    const aged = entry.rank - Math.floor((this.now() - entry.enqueuedAt) / this.agingMs);
    // Waiting never outranks the user's own request.
    return Math.max(aged, 1);
  }

  private preemptBackground(force: boolean): void {
    for (const entry of this.running) {
      if (!this.isBackground(entry) || entry.preempted) continue;
      if (!force && entry.preemptions >= this.maxPreemptions) continue;
      entry.preempted = true;
      entry.controller?.abort();
    }
  }

  private scheduleRecheck(delayMs: number): void {
    if (this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      this.pump();
    }, Math.max(delayMs, 1));
    // Never keep the process alive just to re-check.
    (this.timer as { unref?: () => void }).unref?.();
  }

  private pump(): void {
    // Foreground work waiting behind running background work: ask the background work to yield.
    if (this.queue.some((e) => e.rank < FIRST_BACKGROUND_RANK) && this.running.size >= this.concurrency) {
      this.preemptBackground(false);
    }

    while (this.running.size < this.concurrency && this.queue.length > 0) {
      const foregroundActive = [...this.running].some((e) => !this.isBackground(e));
      const sinceForeground = this.now() - this.lastForegroundEnd;
      const backgroundAllowed = !this.backgroundPaused && !foregroundActive;
      let held = false;
      let delay = 0;
      if (backgroundAllowed) {
        if (sinceForeground < this.backgroundDelayMs) delay = this.backgroundDelayMs - sinceForeground;
        else if (!this.canRunBackground()) held = true;
      }
      this.backgroundHeld = held;
      const runnable = this.queue.filter((e) => !this.isBackground(e) || (backgroundAllowed && !held && delay === 0));
      if (runnable.length === 0) {
        if (backgroundAllowed && (held || delay > 0)) this.scheduleRecheck(held ? this.recheckMs : delay);
        return;
      }
      runnable.sort(
        (a, b) =>
          this.effectiveRank(a) - this.effectiveRank(b) ||
          Number(b.options.modelKey !== undefined && b.options.modelKey === this.lastModelKey) -
            Number(a.options.modelKey !== undefined && a.options.modelKey === this.lastModelKey) ||
          a.sequence - b.sequence,
      );
      const next = runnable[0];
      if (!next) return;
      this.queue.splice(this.queue.indexOf(next), 1);
      this.start(next);
    }
  }

  private start(entry: Entry): void {
    entry.controller = new AbortController();
    entry.preempted = false;
    if (entry.options.signal?.aborted) {
      this.detach(entry);
      entry.reject(new SchedulerAbortError());
      return;
    }
    this.running.add(entry);
    if (entry.options.modelKey) this.lastModelKey = entry.options.modelKey;
    let outcome: Promise<unknown>;
    try {
      outcome = Promise.resolve(entry.task(entry.controller.signal));
    } catch (error) {
      outcome = Promise.reject(error);
    }
    outcome.then(
      (value) => this.finish(entry, { ok: true, value }),
      (error: unknown) => this.finish(entry, { ok: false, error }),
    );
  }

  private finish(entry: Entry, result: { ok: true; value: unknown } | { ok: false; error: unknown }): void {
    this.running.delete(entry);
    if (!this.isBackground(entry)) this.lastForegroundEnd = this.now();

    if (result.ok) {
      this.detach(entry);
      entry.resolve(result.value);
    } else if (entry.preempted && !entry.options.signal?.aborted) {
      // Interrupted to make room, not failed: back into the queue, keeping its place in line.
      entry.preemptions++;
      this.preemptionCount++;
      entry.preempted = false;
      this.queue.push(entry);
    } else {
      this.detach(entry);
      entry.reject(result.error);
    }
    this.pump();
  }

  private detach(entry: Entry): void {
    if (entry.onExternalAbort && entry.options.signal) {
      entry.options.signal.removeEventListener('abort', entry.onExternalAbort);
    }
  }
}
