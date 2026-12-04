import { sql } from 'drizzle-orm';
import { index, integer, real, sqliteTable, text } from 'drizzle-orm/sqlite-core';

export const folders = sqliteTable('folders', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  createdAt: integer('created_at').notNull(),
});

export const conversations = sqliteTable('conversations', {
  id: text('id').primaryKey(),
  title: text('title').notNull().default('New chat'),
  folderId: text('folder_id').references(() => folders.id, { onDelete: 'set null' }),
  pinned: integer('pinned', { mode: 'boolean' }).notNull().default(false),
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
});

export const messages = sqliteTable('messages', {
  id: text('id').primaryKey(),
  conversationId: text('conversation_id')
    .notNull()
    .references(() => conversations.id, { onDelete: 'cascade' }),
  role: text('role').notNull(), // 'system' | 'user' | 'assistant' | 'tool'
  content: text('content').notNull(),
  // Routing metadata, populated for assistant messages so the UI can show
  // "answered by qwen2.5:14b (medium_local) — classified as programming".
  model: text('model'),
  provider: text('provider'),
  category: text('category'),
  tier: text('tier'),
  escalated: integer('escalated', { mode: 'boolean' }),
  // null = a complete message. 'partial' = generation was stopped by the user
  // or the stream was interrupted; 'error' = the provider failed mid-reply.
  // In both cases `content` holds whatever text had arrived, so it is kept.
  status: text('status'),
  createdAt: integer('created_at').notNull(),
});

export const memoryItems = sqliteTable('memory_items', {
  id: text('id').primaryKey(),
  kind: text('kind').notNull(), // MemoryKind
  content: text('content').notNull(),
  // JSON-encoded number[] embedding, null when no EmbeddingProvider was configured at write time.
  embedding: text('embedding'),
  // `provider:model` that produced `embedding`. Vectors from different models
  // are not comparable, so a change of embedding model makes existing vectors
  // stale; stale and missing vectors are (re)built by the embedding job.
  embeddingModel: text('embedding_model'),
  // Consecutive failed attempts to embed this item; reset when it succeeds or
  // the content changes. Stops one unembeddable item from being retried forever.
  embeddingAttempts: integer('embedding_attempts').notNull().default(0),
  createdAt: integer('created_at').notNull(),
  lastAccessedAt: integer('last_accessed_at').notNull(),
  score: real('score').notNull().default(sql`0.5`),
  conversationId: text('conversation_id').references(() => conversations.id, { onDelete: 'set null' }),
});

/**
 * Hierarchical conversation summaries.
 *
 * Level 0 rows each summarize one bounded chunk of consecutive messages (or
 * one part of a single oversized message). When enough rows accumulate at a
 * level they are rolled up into one row at the next level and marked with
 * `parentId`. The "active" rows (parentId IS NULL), in `seq` order, together
 * cover every summarized message exactly once.
 *
 * Each inserted level-0 row is a durable checkpoint: summarization resumes
 * after the last one, so an interrupted or failed run never redoes or loses
 * work. `firstMessageId`/`lastMessageId` are the source references.
 */
export const conversationSummaries = sqliteTable(
  'conversation_summaries',
  {
    id: text('id').primaryKey(),
    conversationId: text('conversation_id')
      .notNull()
      .references(() => conversations.id, { onDelete: 'cascade' }),
    level: integer('level').notNull(),
    /** Position of this row's first source chunk within the conversation; orders rows chronologically. */
    seq: integer('seq').notNull(),
    content: text('content').notNull(),
    firstMessageId: text('first_message_id').notNull(),
    lastMessageId: text('last_message_id').notNull(),
    /** created_at of the last covered message — lets the checkpoint survive deletion of that message. */
    lastMessageCreatedAt: integer('last_message_created_at').notNull(),
    messageCount: integer('message_count').notNull(),
    /** For a level-0 row covering part of one oversized message: 1-based part index and total parts. */
    partIndex: integer('part_index'),
    partCount: integer('part_count'),
    /** Set when this row has been folded into a higher-level summary. */
    parentId: text('parent_id'),
    model: text('model'),
    createdAt: integer('created_at').notNull(),
  },
  (t) => ({
    byConversation: index('conversation_summaries_conversation_idx').on(t.conversationId, t.level, t.seq),
  }),
);

/**
 * Durable local job queue for work that must not block a chat reply and must
 * survive restarts: conversation summarization and memory embedding.
 */
export const jobs = sqliteTable(
  'jobs',
  {
    id: text('id').primaryKey(),
    type: text('type').notNull(),
    /** Jobs with the same non-null key are coalesced while one is still pending. */
    dedupeKey: text('dedupe_key'),
    payload: text('payload').notNull().default('{}'),
    status: text('status').notNull().default('pending'), // 'pending' | 'running' | 'done' | 'failed'
    attempts: integer('attempts').notNull().default(0),
    maxAttempts: integer('max_attempts').notNull().default(6),
    runAfter: integer('run_after').notNull(),
    lastError: text('last_error'),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
  },
  (t) => ({
    byStatus: index('jobs_status_run_after_idx').on(t.status, t.runAfter),
  }),
);

/**
 * App settings the user changes at run time (mode, default model, resource
 * limits, per-model overrides). One JSON value per key. Secrets never go
 * here: API keys live in `.env` only.
 */
export const settings = sqliteTable('settings', {
  key: text('key').primaryKey(),
  value: text('value').notNull(),
  updatedAt: integer('updated_at').notNull(),
});

/**
 * What was observed when a model actually ran on this machine: speed,
 * memory, failures. Keyed by `provider:model`. These are measurements, kept
 * apart from the catalog's estimates.
 */
export const modelStats = sqliteTable('model_stats', {
  key: text('key').primaryKey(),
  calls: integer('calls').notNull().default(0),
  failures: integer('failures').notNull().default(0),
  /** Failures since the last success; drives the cool-down that stops repeated load attempts. */
  consecutiveFailures: integer('consecutive_failures').notNull().default(0),
  lastErrorKind: text('last_error_kind'),
  lastError: text('last_error'),
  lastFailureAt: integer('last_failure_at'),
  lastSuccessAt: integer('last_success_at'),
  /** Moving averages over recent calls. */
  tokensPerSecond: real('tokens_per_second'),
  ttftMs: real('ttft_ms'),
  loadMs: real('load_ms'),
  /** Real prompt tokens divided by our estimate, for this model's tokenizer. */
  tokenRatio: real('token_ratio'),
  /** Footprint the runtime reported after a load, and the context window it was loaded with. */
  memoryMb: real('memory_mb'),
  vramMb: real('vram_mb'),
  memoryContextTokens: integer('memory_context_tokens'),
  updatedAt: integer('updated_at').notNull(),
});
