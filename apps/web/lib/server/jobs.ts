import 'server-only';
import { JobQueue, JobRunner, type Job } from '@cortexchat/db';
import { indexPendingEmbeddings, scoreMemoryItem } from '@cortexchat/memory';
import { getDb } from './db';
import { processState } from './processState';
import { collectChat } from './collect';
import { getEmbeddingResolution, getMemoryStore, getSummarizer, invalidateEmbeddingResolution, onEmbeddingProviderAvailable } from './memory';
import { getProviderFor, isLocalOnly } from './providers';
import { cheapestAvailableModel, getLimits, getHardware, getScheduler, onPrivacyChange, recordModelFailure, warmRuntime } from './runtime';

/**
 * Background work that must never delay a chat reply and must survive a
 * restart: conversation summarization and memory embedding. Jobs live in
 * SQLite (see packages/db jobQueue.ts) and are processed one at a time.
 */

export const JOB_SUMMARIZE = 'summarize_conversation';
export const JOB_EMBED = 'embed_memories';

/** A single model call that takes longer than this is treated as hung. */
const MODEL_CALL_TIMEOUT_MS = 5 * 60_000;

interface SummarizePayload {
  conversationId: string;
  throughMessageId: string;
  /** True only when the conversation's own reply came from a hosted model. */
  allowCloud: boolean;
}


// One queue runner per process, even if this module is evaluated more than once.
const jobs = processState<{
  queue: JobQueue | undefined;
  runner: JobRunner | undefined;
  wakeTimer: ReturnType<typeof setTimeout> | undefined;
  started: boolean;
}>('jobs', () => ({ queue: undefined, runner: undefined, wakeTimer: undefined, started: false }));

export function getJobQueue(): JobQueue {
  if (!jobs.queue) jobs.queue = new JobQueue(getDb());
  return jobs.queue;
}

async function summarizeConversation(job: Job): Promise<void> {
  const payload = job.payload as Partial<SummarizePayload>;
  if (!payload.conversationId || !payload.throughMessageId) return; // malformed job: nothing recoverable to do

  const model = await cheapestAvailableModel({ allowCloud: payload.allowCloud === true });
  if (!model) {
    // Retried with backoff. Until it succeeds the unsummarized messages are
    // still sent to the model as excerpts, so nothing is hidden meanwhile.
    throw new Error('no model is available to summarize with (is Ollama running?)');
  }
  const adapter = getProviderFor(model);

  const limits = getLimits(await getHardware());
  // Every model call of the job asks the scheduler for a slot at low
  // priority. When the user sends a message the call is interrupted and run
  // again afterwards; that is not a failed attempt.
  const result = await getSummarizer().run({
    conversationId: payload.conversationId,
    throughMessageId: payload.throughMessageId,
    model: model.id,
    summarize: (messages, { maxTokens }) =>
      getScheduler().run(
        'summary',
        async (signal) => {
          try {
            return await collectChat(adapter, {
              model: model.id,
              messages,
              options: {
                maxTokens,
                contextWindow: model.contextWindow,
                temperature: 0.2,
                signal: AbortSignal.any([signal, AbortSignal.timeout(MODEL_CALL_TIMEOUT_MS)]),
                ...(model.local && limits.maxThreads ? { threads: limits.maxThreads } : {}),
                ...(model.local ? { keepAliveSeconds: limits.idleUnloadMinutes * 60 } : {}),
                // A summary does not need a reasoning phase.
                ...(model.features?.includes('thinking') ? { think: false } : {}),
              },
            });
          } catch (error) {
            if (!signal.aborted) recordModelFailure(model, error);
            throw error;
          }
        },
        { modelKey: `${model.provider}:${model.id}`, label: 'conversation summary' },
      ),
  });

  // Keep a searchable copy of the conversation's summary in long-term
  // memory, so other conversations can recall it. Its vector is built by the
  // embedding job like any other memory.
  if (result.chunksSummarized > 0 || result.rollups > 0) {
    const active = getSummarizer().activeSummary(payload.conversationId);
    if (active.text) {
      const now = Date.now();
      const id = `summary:${payload.conversationId}`;
      const existing = await getMemoryStore().get(id);
      await getMemoryStore().upsert({
        id,
        kind: 'summary',
        content: active.text,
        createdAt: existing?.createdAt ?? now,
        lastAccessedAt: now,
        score: scoreMemoryItem('summary', active.text),
        conversationId: payload.conversationId,
      });
      enqueueEmbedding();
    }
  }

  if (result.more) {
    getJobQueue().enqueue({ type: JOB_SUMMARIZE, dedupeKey: `summarize:${payload.conversationId}`, payload });
  }
}

async function embedMemories(): Promise<void> {
  const { provider } = await getEmbeddingResolution();
  // No embedding backend is a normal state (keyword search covers it), not a
  // failure. Indexing resumes when a backend appears — see onEmbeddingProviderAvailable.
  if (!provider) return;
  // Local-only (environment switch or Private Offline mode): memories are not sent to a hosted embedding API.
  if (isLocalOnly() && provider.id !== 'ollama') return;

  try {
    // Embedding batches are short, so they are not interrupted mid-batch;
    // they simply wait their turn behind anything the user is doing.
    const result = await getScheduler().run('embedding', () => indexPendingEmbeddings(getMemoryStore(), provider), {
      modelKey: `${provider.id}:${provider.model}`,
      label: 'memory embedding',
    });
    if (result.more) getJobQueue().enqueue({ type: JOB_EMBED, dedupeKey: JOB_EMBED });
  } catch (error) {
    invalidateEmbeddingResolution();
    throw error;
  }
}

function getRunner(): JobRunner {
  if (!jobs.runner) {
    jobs.runner = new JobRunner(
      getJobQueue(),
      { [JOB_SUMMARIZE]: summarizeConversation, [JOB_EMBED]: embedMemories },
      (job, error) => console.warn(`[jobs] ${job.type} failed (attempt ${job.attempts}/${job.maxAttempts}):`, error instanceof Error ? error.message : error),
    );
    onEmbeddingProviderAvailable(() => enqueueEmbedding());
  }
  return jobs.runner;
}

/** Starts processing due jobs (if not already running) and arranges to wake up for delayed retries. */
export function kickJobs(): void {
  void getRunner()
    .runUntilIdle()
    .catch((error) => console.error('[jobs] runner error:', error))
    .finally(scheduleWake);
}

function scheduleWake(): void {
  if (jobs.wakeTimer) clearTimeout(jobs.wakeTimer);
  const next = getJobQueue().nextRunAt();
  if (next === undefined) return;
  jobs.wakeTimer = setTimeout(kickJobs, Math.max(next - Date.now(), 1000));
  // Never keep the process alive just for a retry timer.
  jobs.wakeTimer.unref?.();
}

export function enqueueSummarization(payload: SummarizePayload): void {
  getJobQueue().enqueue({ type: JOB_SUMMARIZE, dedupeKey: `summarize:${payload.conversationId}`, payload });
  kickJobs();
}

export function enqueueEmbedding(): void {
  getJobQueue().enqueue({ type: JOB_EMBED, dedupeKey: JOB_EMBED });
  kickJobs();
}


/**
 * Called once at server start: returns jobs interrupted by the previous
 * shutdown to the queue, clears out old finished jobs, and queues an
 * embedding pass so memories saved while no backend was available get indexed.
 */
export function startJobs(): void {
  if (jobs.started) return;
  jobs.started = true;
  const q = getJobQueue();
  q.recoverStale(0);
  q.pruneDone(7 * 24 * 60 * 60 * 1000);
  warmRuntime();
  // Switching Private Offline mode on or off changes which embedding backend may be used.
  onPrivacyChange(() => invalidateEmbeddingResolution());
  enqueueEmbedding();
}
