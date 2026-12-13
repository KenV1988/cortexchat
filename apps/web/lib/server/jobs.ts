import 'server-only';
import { JobQueue, JobRunner, type Job } from '@cortexchat/db';
import { conversations, memoryItems } from '@cortexchat/db';
import { consolidateMemories, extractConversationMemories, indexPendingEmbeddings, scoreMemoryItem } from '@cortexchat/memory';
import { and, desc, eq, lt, sql } from 'drizzle-orm';
import { removeTasksOfConversation } from './agents';
import { getBackupSettings, runScheduledBackup } from './backup';
import { JOB_SYNC_FOLDER, startFolderWatching, syncFolderJob } from './folderSync';
import { getDb } from './db';
import { getArtifactStore, removeFilesOfConversation } from './knowledge';
import { JOB_GENERATE_IMAGE, runImageJob, type ImageJobPayload } from './imageGeneration';
import { generateImage } from './imageGenerationRuntime';
import { processState } from './processState';
import { collectChat } from './collect';
import {
  getEmbeddingResolution,
  getMemoryGraph,
  getMemoryIngestor,
  getMemoryStore,
  getProjectStore,
  getSummarizer,
  invalidateEmbeddingResolution,
  onEmbeddingProviderAvailable,
} from './memory';
import { conversationMemoryState } from './memoryTurn';
import { getProviderFor, isLocalOnly } from './providers';
import { cheapestAvailableModel, getLimits, getHardware, getScheduler, getSettings, onPrivacyChange, recordModelFailure, warmRuntime } from './runtime';

/**
 * Background work that must never delay a chat reply and must survive a
 * restart: conversation summarization and memory embedding. Jobs live in
 * SQLite (see packages/db jobQueue.ts) and are processed one at a time.
 */

export const JOB_SUMMARIZE = 'summarize_conversation';
export const JOB_EMBED = 'embed_memories';
export const JOB_EXTRACT = 'extract_memories';
export const JOB_CONSOLIDATE = 'consolidate_memories';

/** Extraction waits this long after a reply, so a quick follow-up message is examined in the same pass. */
const EXTRACT_DELAY_MS = 20_000;
/** A conversation is left alone by the idle backfill until it has been quiet this long. */
const BACKFILL_IDLE_MS = 10 * 60 * 1000;
/** Conversations handed to the extractor per maintenance pass: a trickle, never a burst. */
const BACKFILL_PER_PASS = 3;
const CONSOLIDATE_INTERVAL_MS = 6 * 60 * 60_000;
/** A temporary conversation left open is removed after this long without activity. */
const TEMPORARY_MAX_IDLE_MS = 24 * 60 * 60_000;

// --- backup: scheduled local backups (off unless switched on in Settings) ---
export const JOB_BACKUP = 'scheduled_backup';

/** Makes the scheduled backup when it is due and queues the next check. Runs behind anything the user is doing. */
async function scheduledBackup(): Promise<void> {
  const next = await getScheduler().run('background', () => runScheduledBackup(), { label: 'scheduled backup' });
  if (next !== undefined) getJobQueue().enqueue({ type: JOB_BACKUP, dedupeKey: JOB_BACKUP, runAfter: next });
}

/** Queues the backup check when the schedule is on. Called at start and when the backup settings change. */
export function scheduleBackups(): void {
  if (!getBackupSettings().scheduleEnabled) {
    getJobQueue().removePending([JOB_BACKUP]);
    return;
  }
  getJobQueue().enqueue({ type: JOB_BACKUP, dedupeKey: JOB_BACKUP, runAfter: Date.now() + 60_000 });
  kickJobs();
}
// --- end backup ---

// --- folder watching: background passes over approved folders the user chose to watch (off by default) ---
/** Queues one pass for a folder; a pass already waiting for the same folder is not queued again. */
function enqueueFolderSync(folderId: string, delayMs: number): void {
  getJobQueue().enqueue({ type: JOB_SYNC_FOLDER, dedupeKey: `${JOB_SYNC_FOLDER}:${folderId}`, payload: { folderId }, runAfter: Date.now() + delayMs });
  kickJobs();
}

function removePendingFolderSyncs(folderIds: string[]): void {
  getJobQueue().removePending(folderIds.map((id) => `${JOB_SYNC_FOLDER}:${id}`));
}
// --- end folder watching ---

interface ExtractPayload {
  conversationId: string;
  /** True only when the conversation's own reply came from a hosted model. */
  allowCloud: boolean;
}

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
  // Not for a temporary conversation, one the user asked not to remember, or while memory is off.
  const memoryState = conversationMemoryState(getDb(), payload.conversationId, getSettings().memory);
  if ((result.chunksSummarized > 0 || result.rollups > 0) && memoryState.canStore && !memoryState.noMemory) {
    const active = getSummarizer().activeSummary(payload.conversationId);
    if (active.text) {
      const now = Date.now();
      const id = `summary:${payload.conversationId}`;
      const existing = await getMemoryStore().get(id);
      await getMemoryStore().upsert(
        {
          id,
          kind: 'summary',
          content: active.text,
          createdAt: existing?.createdAt ?? now,
          lastAccessedAt: now,
          score: scoreMemoryItem('summary', active.text),
          conversationId: payload.conversationId,
        },
        // The summary stays inside the conversation's project, so project isolation covers it.
        { projectId: memoryState.projectId ?? null },
      );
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

/**
 * Reads the part of a conversation that was not examined yet and proposes
 * memories. Runs at `memory` priority: a chat reply always goes first, and
 * a call that is interrupted by one is simply run again.
 */
async function extractMemories(job: Job): Promise<void> {
  const payload = job.payload as Partial<ExtractPayload>;
  if (!payload.conversationId) return;
  const settings = getSettings();
  // Settings are checked again here: they may have changed since the job was queued.
  if (!conversationMemoryState(getDb(), payload.conversationId, settings.memory).canExtract) return;

  // A conversation answered locally is never sent to a hosted model for extraction.
  const model = await cheapestAvailableModel({ allowCloud: payload.allowCloud === true });
  if (!model) throw new Error('no model is available to extract memories with (is Ollama running?)');
  const adapter = getProviderFor(model);
  const limits = getLimits(await getHardware());

  const run = await extractConversationMemories(
    {
      db: getDb(),
      store: getMemoryStore(),
      ingestor: getMemoryIngestor(),
      projects: getProjectStore(),
      policy: { sensitive: settings.memory.sensitive },
      extract: ({ system, prompt, schema }) =>
        getScheduler().run(
          'memory',
          async (signal) => {
            try {
              return await collectChat(adapter, {
                model: model.id,
                messages: [
                  { role: 'system', content: system },
                  { role: 'user', content: prompt },
                ],
                options: {
                  maxTokens: 1200,
                  contextWindow: Math.min(model.contextWindow, 8192),
                  temperature: 0,
                  format: schema,
                  signal: AbortSignal.any([signal, AbortSignal.timeout(MODEL_CALL_TIMEOUT_MS)]),
                  ...(model.local && limits.maxThreads ? { threads: limits.maxThreads } : {}),
                  ...(model.local ? { keepAliveSeconds: limits.idleUnloadMinutes * 60 } : {}),
                  ...(model.features?.includes('thinking') ? { think: false } : {}),
                },
              });
            } catch (error) {
              if (!signal.aborted) recordModelFailure(model, error);
              throw error;
            }
          },
          { modelKey: `${model.provider}:${model.id}`, label: 'memory extraction' },
        ),
    },
    payload.conversationId,
  );

  if (run.stored > 0 || run.pending > 0) enqueueEmbedding();
  if (run.more) getJobQueue().enqueue({ type: JOB_EXTRACT, dedupeKey: `extract:${payload.conversationId}`, payload });
}

/** Tidies the memory store (no model involved) and schedules its own next run. */
async function consolidate(): Promise<void> {
  const settings = getSettings();
  if (settings.memory.mode !== 'disabled') {
    const controller = new AbortController();
    await getScheduler().run(
      'background',
      async (signal) => {
        signal.addEventListener('abort', () => controller.abort(), { once: true });
        return consolidateMemories(
          { db: getDb(), store: getMemoryStore(), graph: getMemoryGraph(), projects: getProjectStore() },
          { archiveUnusedAfterDays: settings.memory.archiveUnusedAfterDays, signal: controller.signal },
        );
      },
      { label: 'memory consolidation' },
    );
  }
  queueUnreadConversations();
  removeExpiredTemporaryConversations(TEMPORARY_MAX_IDLE_MS);
  purgeDeletedConversations();
  // Reached only after a successful pass; a failed one is retried by the queue with backoff.
  getJobQueue().enqueue({ type: JOB_CONSOLIDATE, dedupeKey: JOB_CONSOLIDATE, runAfter: Date.now() + CONSOLIDATE_INTERVAL_MS });
}

/**
 * Earlier conversations that were never read for memories (written before
 * automatic extraction existed, or while it was off) are handed to the
 * extractor a few at a time, oldest activity last. Each one still passes
 * the extractor's own privacy checks, runs at the scheduler's `memory`
 * priority and only on a local model.
 */
function queueUnreadConversations(): number {
  const settings = getSettings();
  if (settings.memory.mode !== 'normal' || !settings.memory.autoExtract || settings.backgroundPaused) return 0;
  const idleBefore = Date.now() - BACKFILL_IDLE_MS;
  const rows = getDb()
    .select({ id: conversations.id })
    .from(conversations)
    .where(
      and(
        eq(conversations.temporary, false),
        eq(conversations.noMemory, false),
        sql`${conversations.deletedAt} IS NULL`,
        lt(conversations.updatedAt, idleBefore),
        sql`EXISTS (SELECT 1 FROM messages m WHERE m.conversation_id = ${conversations.id} AND m.active = 1 AND m.role = 'user' AND m.created_at > coalesce(${conversations.extractedThroughAt}, 0))`,
      ),
    )
    .orderBy(desc(conversations.updatedAt))
    .limit(BACKFILL_PER_PASS)
    .all();
  for (const row of rows) {
    if (conversationMemoryState(getDb(), row.id, settings.memory).canExtract) enqueueExtraction({ conversationId: row.id, allowCloud: false });
  }
  return rows.length;
}

/**
 * Deletes temporary conversations that were left behind: all of them at
 * start (`maxIdleMs` 0), otherwise those idle for longer than `maxIdleMs`.
 * Their messages, summaries and index entries go with them; they never had memories.
 */
export function removeExpiredTemporaryConversations(maxIdleMs: number): number {
  const db = getDb();
  const stale = db
    .select({ id: conversations.id })
    .from(conversations)
    .where(and(eq(conversations.temporary, true), lt(conversations.updatedAt, Date.now() - maxIdleMs + 1)))
    .all();
  for (const row of stale) deleteConversationCompletely(row.id);
  return stale.length;
}

/** How long a deleted conversation can be brought back. After that it is removed for good. */
export const CONVERSATION_UNDO_MS = 10 * 60 * 1000;

/** Memories that came from one conversation, split by whether anything else also backs them. */
export function memoriesOfConversation(conversationId: string): { onlyHere: string[]; alsoElsewhere: string[] } {
  const db = getDb();
  const rows = db
    .select({ id: memoryItems.id })
    .from(memoryItems)
    .where(and(eq(memoryItems.conversationId, conversationId), sql`${memoryItems.createdBy} != 'system'`))
    .all();
  const onlyHere: string[] = [];
  const alsoElsewhere: string[] = [];
  for (const row of rows) {
    const other = db.get<{ n: number }>(
      sql`SELECT count(*) AS n FROM memory_sources WHERE memory_id = ${row.id} AND (conversation_id IS NULL OR conversation_id != ${conversationId})`,
    );
    (other && other.n > 0 ? alsoElsewhere : onlyHere).push(row.id);
  }
  return { onlyHere, alsoElsewhere };
}

/**
 * Deletes a conversation with an undo period. From this call on it is
 * hidden from lists, search, recall and prompts, and no background work
 * runs for it; `restoreConversation` brings it back unchanged until
 * `purgeDeletedConversations` removes it. A temporary conversation is
 * removed at once — it never waits in an undo period.
 */
export function softDeleteConversation(conversationId: string, options: { deleteMemories?: boolean; now?: number } = {}): { deletedAt: number; undoUntil: number | null } | undefined {
  const db = getDb();
  const row = db.select().from(conversations).where(eq(conversations.id, conversationId)).get();
  if (!row) return undefined;
  const now = options.now ?? Date.now();
  if (row.temporary) {
    deleteConversationCompletely(conversationId);
    return { deletedAt: now, undoUntil: null };
  }
  getJobQueue().removePending([`summarize:${conversationId}`, `extract:${conversationId}`]);
  const deletedAt = row.deletedAt ?? now;
  db.update(conversations).set({ deletedAt, purgeMemories: options.deleteMemories === true }).where(eq(conversations.id, conversationId)).run();
  return { deletedAt, undoUntil: deletedAt + CONVERSATION_UNDO_MS };
}

/** Undoes `softDeleteConversation`. False when the conversation is not waiting in the undo period. */
export function restoreConversation(conversationId: string): boolean {
  const db = getDb();
  const row = db.select().from(conversations).where(eq(conversations.id, conversationId)).get();
  if (!row || row.deletedAt == null) return false;
  db.update(conversations).set({ deletedAt: null, purgeMemories: false }).where(eq(conversations.id, conversationId)).run();
  return true;
}

/** Removes one conversation for good, with the memories that came only from it when the user asked for that. */
export function purgeConversation(conversationId: string, options: { deleteMemories?: boolean } = {}): number {
  const row = getDb().select().from(conversations).where(eq(conversations.id, conversationId)).get();
  if (!row) return 0;
  let memories = 0;
  if (options.deleteMemories ?? row.purgeMemories) {
    const store = getMemoryStore();
    for (const id of memoriesOfConversation(conversationId).onlyHere) if (store.delete(id, { by: 'user' })) memories++;
  }
  deleteConversationCompletely(conversationId);
  return memories;
}

/** Removes the deleted conversations whose undo period has passed. */
export function purgeDeletedConversations(now: number = Date.now()): number {
  const due = getDb()
    .select({ id: conversations.id })
    .from(conversations)
    .where(sql`${conversations.deletedAt} IS NOT NULL AND ${conversations.deletedAt} <= ${now - CONVERSATION_UNDO_MS}`)
    .all();
  for (const row of due) purgeConversation(row.id);
  return due.length;
}

/** Removes a conversation with everything derived from it that is not a memory the user saved by hand. */
export function deleteConversationCompletely(conversationId: string): void {
  const db = getDb();
  const store = getMemoryStore();
  const derived = db
    .select({ id: memoryItems.id, createdBy: memoryItems.createdBy })
    .from(memoryItems)
    .where(eq(memoryItems.conversationId, conversationId))
    .all();
  // The conversation's own summary copy is derived from it and goes with it.
  for (const row of derived) if (row.createdBy === 'system') store.delete(row.id, { by: 'user' });
  // Work queued about this conversation must not run after it is gone.
  getJobQueue().removePending([`summarize:${conversationId}`, `extract:${conversationId}`]);
  // Agent tasks of the conversation are stopped and removed with their steps, approvals and permissions.
  removeTasksOfConversation(conversationId);
  // Attached files (with their extracted text, index entries and previews) and generated files go with it.
  removeFilesOfConversation(conversationId);
  db.delete(conversations).where(eq(conversations.id, conversationId)).run();
}

export interface MaintenanceStatus {
  /** One row per kind of background memory work. */
  jobs: Array<{ type: string; label: string; pending: number; running: number; failed: number; nextRunAt: number | null; lastError: string | null }>;
  /** Background work was paused by the user (Settings → Hardware and performance). */
  paused: boolean;
}

const JOB_LABELS: Record<string, string> = {
  [JOB_SUMMARIZE]: 'Summarizing long conversations',
  [JOB_EMBED]: 'Indexing memories for meaning search',
  [JOB_EXTRACT]: 'Learning from conversations',
  [JOB_CONSOLIDATE]: 'Tidying memory (duplicates, contradictions, project summaries)',
};

/** What background memory work is waiting, running or has failed. Error text is what the job handler reported, shortened. */
export function maintenanceStatus(): MaintenanceStatus {
  const all = getJobQueue().list();
  return {
    jobs: Object.entries(JOB_LABELS).map(([type, label]) => {
      const mine = all.filter((j) => j.type === type);
      const pending = mine.filter((j) => j.status === 'pending');
      const failed = mine.filter((j) => j.status === 'failed');
      const withError = [...failed, ...pending].find((j) => j.lastError);
      return {
        type,
        label,
        pending: pending.length,
        running: mine.filter((j) => j.status === 'running').length,
        failed: failed.length,
        nextRunAt: pending.length > 0 ? Math.min(...pending.map((j) => j.runAfter)) : null,
        lastError: withError?.lastError ? withError.lastError.slice(0, 300) : null,
      };
    }),
    paused: getSettings().backgroundPaused,
  };
}

/** Gives failed memory jobs another set of attempts. */
export function retryFailedMemoryJobs(): number {
  const n = getJobQueue().retryFailed(Object.keys(JOB_LABELS));
  if (n > 0) kickJobs();
  return n;
}

function getRunner(): JobRunner {
  if (!jobs.runner) {
    jobs.runner = new JobRunner(
      getJobQueue(),
      { [JOB_SUMMARIZE]: summarizeConversation, [JOB_EMBED]: embedMemories, [JOB_EXTRACT]: extractMemories, [JOB_CONSOLIDATE]: consolidate, [JOB_BACKUP]: scheduledBackup, [JOB_SYNC_FOLDER]: syncFolderJob, [JOB_GENERATE_IMAGE]: generateImageJob },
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

/** A picture job: generated through the scheduler and the resource guard, stored as a picture in the artifact store. */
function generateImageJob(job: Job): Promise<void> {
  return runImageJob(job, {
    generate: generateImage,
    store: getArtifactStore(),
    conversationGone: (conversationId) => !getDb().select({ id: conversations.id }).from(conversations).where(eq(conversations.id, conversationId)).get(),
  });
}

/** Queues one picture. Returns the job's id, which the stored picture will carry too. */
export function enqueueImageGeneration(payload: ImageJobPayload): string {
  const job = getJobQueue().enqueue({ type: JOB_GENERATE_IMAGE, payload, maxAttempts: 3 });
  kickJobs();
  return job.id;
}

export function enqueueSummarization(payload: SummarizePayload): void {
  getJobQueue().enqueue({ type: JOB_SUMMARIZE, dedupeKey: `summarize:${payload.conversationId}`, payload });
  kickJobs();
}

export function enqueueExtraction(payload: ExtractPayload): void {
  getJobQueue().enqueue({ type: JOB_EXTRACT, dedupeKey: `extract:${payload.conversationId}`, payload, runAfter: Date.now() + EXTRACT_DELAY_MS });
  kickJobs();
}

export function enqueueConsolidation(delayMs = 0): void {
  getJobQueue().enqueue({ type: JOB_CONSOLIDATE, dedupeKey: JOB_CONSOLIDATE, runAfter: Date.now() + delayMs });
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
  // A temporary conversation does not outlive the session it was opened in.
  try {
    removeExpiredTemporaryConversations(0);
  } catch (error) {
    console.warn('[jobs] could not remove temporary conversations:', error instanceof Error ? error.message : error);
  }
  enqueueEmbedding();
  enqueueConsolidation(60_000);
  scheduleBackups();
  startFolderWatching({ enqueue: enqueueFolderSync, removePending: removePendingFolderSyncs });
}
