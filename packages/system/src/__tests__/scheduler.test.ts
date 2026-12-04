import { describe, expect, it } from 'vitest';
import { InferenceScheduler, type Priority } from '../scheduler.js';

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

/** A task that finishes when released, and rejects with an AbortError when its signal fires. */
function controllable(log: string[], name: string) {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve));
  let starts = 0;
  const task = (signal: AbortSignal) =>
    new Promise<string>((resolve, reject) => {
      starts++;
      log.push(`start:${name}`);
      signal.addEventListener('abort', () => {
        log.push(`abort:${name}`);
        const error = new Error('aborted');
        error.name = 'AbortError';
        reject(error);
      });
      void gate.then(() => {
        if (!signal.aborted) {
          log.push(`end:${name}`);
          resolve(name);
        }
      });
    });
  return { task, release, starts: () => starts };
}

describe('InferenceScheduler', () => {
  it('runs one task at a time by default, in priority order', async () => {
    const s = new InferenceScheduler();
    const log: string[] = [];
    const first = controllable(log, 'first');
    const running = s.run('user', first.task);
    const order: Priority[] = ['background', 'summary', 'embedding', 'memory', 'context', 'agent', 'user'];
    const rest = order.map((p) => s.run(p, async () => { log.push(p); }));
    await tick();
    expect(log).toEqual(['start:first']);
    first.release();
    await Promise.all([running, ...rest]);
    expect(log.slice(2)).toEqual(['user', 'agent', 'context', 'memory', 'embedding', 'summary', 'background']);
  });

  it('interrupts running background work for a user request and runs it again afterwards', async () => {
    const s = new InferenceScheduler();
    const log: string[] = [];
    const bg = controllable(log, 'summary');
    const bgDone = s.run('summary', bg.task);
    await tick();
    const userDone = s.run('user', async () => { log.push('user'); return 'reply'; });
    await tick();
    await expect(userDone).resolves.toBe('reply');
    await tick();
    expect(log).toEqual(['start:summary', 'abort:summary', 'user', 'start:summary']);
    bg.release();
    await expect(bgDone).resolves.toBe('summary');
    expect(bg.starts()).toBe(2);
    expect(s.snapshot().preemptions).toBe(1);
  });

  it('does not interrupt other foreground work', async () => {
    const s = new InferenceScheduler();
    const log: string[] = [];
    const agent = controllable(log, 'agent');
    const agentDone = s.run('agent', agent.task);
    await tick();
    const userDone = s.run('user', async () => { log.push('user'); });
    await tick();
    expect(log).toEqual(['start:agent']);
    agent.release();
    await Promise.all([agentDone, userDone]);
    expect(log).toEqual(['start:agent', 'end:agent', 'user']);
  });

  it('background work is not starved for ever: after two interruptions it is allowed to finish', async () => {
    const s = new InferenceScheduler({ maxPreemptions: 2 });
    const log: string[] = [];
    const bg = controllable(log, 'bg');
    const bgDone = s.run('embedding', bg.task);
    await tick();
    for (let i = 0; i < 2; i++) {
      await s.run('user', async () => {});
      await tick();
    }
    expect(bg.starts()).toBe(3);
    // Third user request while the background task runs for the third time: it waits.
    let userRan = false;
    const user = s.run('user', async () => { userRan = true; });
    await tick();
    expect(userRan).toBe(false);
    expect(log.filter((l) => l === 'abort:bg')).toHaveLength(2);
    bg.release();
    await Promise.all([bgDone, user]);
    expect(userRan).toBe(true);
  });

  it('waiting raises the rank of old background work above newer, higher-priority background work', async () => {
    let now = 0;
    const s = new InferenceScheduler({ agingMs: 1000, now: () => now });
    const log: string[] = [];
    const blocker = controllable(log, 'blocker');
    const blocking = s.run('user', blocker.task);
    const old = s.run('background', async () => { log.push('old-background'); });
    now = 10_000;
    const fresh = s.run('memory', async () => { log.push('fresh-memory'); });
    const user = s.run('user', async () => { log.push('user'); });
    blocker.release();
    await Promise.all([blocking, old, fresh, user]);
    // The user still goes first; the long-waiting task goes before the newer one.
    expect(log.slice(2)).toEqual(['user', 'old-background', 'fresh-memory']);
  });

  it('pausing background work holds it, interrupts what is running, and resumes it later', async () => {
    const s = new InferenceScheduler();
    const log: string[] = [];
    const bg = controllable(log, 'bg');
    const bgDone = s.run('summary', bg.task);
    await tick();
    s.setBackgroundPaused(true);
    await tick();
    expect(log).toEqual(['start:bg', 'abort:bg']);
    expect(s.snapshot()).toMatchObject({ backgroundPaused: true, running: [] });
    expect(s.snapshot().queued.summary).toBe(1);
    // Foreground work still runs while background is paused.
    await expect(s.run('user', async () => 'ok')).resolves.toBe('ok');
    s.setBackgroundPaused(false);
    await tick();
    bg.release();
    await expect(bgDone).resolves.toBe('bg');
  });

  it('holds background work under memory pressure and releases it when pressure clears', async () => {
    let pressure = true;
    const s = new InferenceScheduler({ canRunBackground: () => !pressure, recheckMs: 5 });
    let ran = false;
    const done = s.run('embedding', async () => { ran = true; });
    await tick();
    expect(ran).toBe(false);
    expect(s.snapshot().backgroundHeld).toBe(true);
    await expect(s.run('user', async () => 'still answers')).resolves.toBe('still answers');
    pressure = false;
    await done;
    expect(ran).toBe(true);
  });

  it('waits after foreground work before starting background work', async () => {
    let now = 0;
    const s = new InferenceScheduler({ backgroundDelayMs: 20, now: () => now });
    await s.run('user', async () => {});
    let ran = false;
    const done = s.run('summary', async () => { ran = true; });
    await tick();
    expect(ran).toBe(false);
    now = 100;
    await done;
    expect(ran).toBe(true);
  });

  it('cancels a queued task and aborts a running one through the caller signal', async () => {
    const s = new InferenceScheduler();
    const log: string[] = [];
    const first = controllable(log, 'first');
    const firstController = new AbortController();
    const running = s.run('user', first.task, { signal: firstController.signal });
    const queuedController = new AbortController();
    let queuedRan = false;
    const queued = s.run('user', async () => { queuedRan = true; }, { signal: queuedController.signal });
    queuedController.abort();
    await expect(queued).rejects.toMatchObject({ name: 'AbortError' });
    firstController.abort();
    await expect(running).rejects.toMatchObject({ name: 'AbortError' });
    expect(queuedRan).toBe(false);
    expect(s.snapshot().running).toEqual([]);
    // A cancelled background task is not run again.
    const bg = controllable(log, 'bg');
    const bgController = new AbortController();
    const bgDone = s.run('summary', bg.task, { signal: bgController.signal });
    await tick();
    bgController.abort();
    await expect(bgDone).rejects.toMatchObject({ name: 'AbortError' });
    expect(bg.starts()).toBe(1);
  });

  it('one failing task does not stop the queue', async () => {
    const s = new InferenceScheduler();
    const failed = s.run('summary', async () => { throw new Error('model crashed'); });
    const next = s.run('summary', async () => 'fine');
    await expect(failed).rejects.toThrow('model crashed');
    await expect(next).resolves.toBe('fine');
  });

  it('prefers queued work for the model that is already loaded, to avoid swapping', async () => {
    const s = new InferenceScheduler();
    const log: string[] = [];
    const first = controllable(log, 'first');
    const running = s.run('user', first.task, { modelKey: 'ollama:a' });
    const other = s.run('embedding', async () => { log.push('b'); }, { modelKey: 'ollama:b' });
    const same = s.run('embedding', async () => { log.push('a'); }, { modelKey: 'ollama:a' });
    first.release();
    await Promise.all([running, other, same]);
    expect(log.slice(2)).toEqual(['a', 'b']);
  });

  it('respects a higher concurrency setting', async () => {
    const s = new InferenceScheduler({ concurrency: 2 });
    const log: string[] = [];
    const a = controllable(log, 'a');
    const b = controllable(log, 'b');
    const c = controllable(log, 'c');
    const all = [s.run('user', a.task), s.run('user', b.task), s.run('user', c.task)];
    await tick();
    expect(log).toEqual(['start:a', 'start:b']);
    a.release(); b.release(); c.release();
    await Promise.all(all);
  });
});
