import 'server-only';
import { JobQueue, JobRunner, type Job } from '@cortexchat/db';
import { indexPendingEmbeddings, scoreMemoryItem } from '@cortexchat/memory';
import { getDb } from './db';
import { collectChat } from './collect';
import { getEmbeddingResolution, getMemoryStore, getSummarizer, invalidateEmbeddingResolution, onEmbeddingProviderAvailable } from './memory';
import { cheapestAvailableModel, getProviderFor } from './providers';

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

let queue: JobQueue | undefined;
let runner: JobRunner | undefined;
let wakeTimer: ReturnType<typeof setTimeout> | undefined;

export function getJobQueue(): JobQueue {
  if (!queue) queue = new JobQueue(getDb());
  return queue;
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

  const result = await getSummarizer().run({
    conversationId: payload.conversationId,
    throughMessageId: payload.throughMessageId,
    model: model.id,
    summarize: (messages, { maxTokens }) =>
      collectChat(adapter, {
        model: model.id,
        messages,
        options: { maxTokens, contextWindow: model.contextWindow, temperature: 0.2, signal: AbortSignal.timeout(MODEL_CALL_TIMEOUT_MS) },
      }),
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

  try {
    const result = await indexPendingEmbeddings(getMemoryStore(), provider);
    if (result.more) getJobQueue().enqueue({ type: JOB_EMBED, dedupeKey: JOB_EMBED });
  } catch (error) {
    invalidateEmbeddingResolution();
    throw error;
  }
}

function getRunner(): JobRunner {
  if (!runner) {
    runner = new JobRunner(
      getJobQueue(),
      { [JOB_SUMMARIZE]: summarizeConversation, [JOB_EMBED]: embedMemories },
      (job, error) => console.warn(`[jobs] ${job.type} failed (attempt ${job.attempts}/${job.maxAttempts}):`, error instanceof Error ? error.message : error),
    );
    onEmbeddingProviderAvailable(() => enqueueEmbedding());
  }
  return runner;
}

/** Starts processing due jobs (if not already running) and arranges to wake up for delayed retries. */
export function kickJobs(): void {
  void getRunner()
    .runUntilIdle()
    .catch((error) => console.error('[jobs] runner error:', error))
    .finally(scheduleWake);
}

function scheduleWake(): void {
  if (wakeTimer) clearTimeout(wakeTimer);
  const next = getJobQueue().nextRunAt();
  if (next === undefined) return;
  wakeTimer = setTimeout(kickJobs, Math.max(next - Date.now(), 1000));
  // Never keep the process alive just for a retry timer.
  wakeTimer.unref?.();
}

export function enqueueSummarization(payload: SummarizePayload): void {
  getJobQueue().enqueue({ type: JOB_SUMMARIZE, dedupeKey: `summarize:${payload.conversationId}`, payload });
  kickJobs();
}

export function enqueueEmbedding(): void {
  getJobQueue().enqueue({ type: JOB_EMBED, dedupeKey: JOB_EMBED });
  kickJobs();
}

let started = false;

/**
 * Called once at server start: returns jobs interrupted by the previous
 * shutdown to the queue, clears out old finished jobs, and queues an
 * embedding pass so memories saved while no backend was available get indexed.
 */
export function startJobs(): void {
  if (started) return;
  started = true;
  const q = getJobQueue();
  q.recoverStale(0);
  q.pruneDone(7 * 24 * 60 * 60 * 1000);
  enqueueEmbedding();
}
