import { sql } from 'drizzle-orm';
import { blob, index, integer, primaryKey, real, sqliteTable, text, uniqueIndex } from 'drizzle-orm/sqlite-core';

/**
 * Every row that belongs to a person carries `owner_id`. A local install has
 * exactly one owner, `local`; the column is the seam for accounts, tenants and
 * synchronisation later, without a data migration.
 */
export const LOCAL_OWNER = 'local';

export const folders = sqliteTable('folders', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  createdAt: integer('created_at').notNull(),
});

/**
 * A project workspace: its own conversations, instructions and memories.
 */
export const projects = sqliteTable(
  'projects',
  {
    id: text('id').primaryKey(),
    ownerId: text('owner_id').notNull().default(LOCAL_OWNER),
    name: text('name').notNull(),
    /** Lower-cased, diacritics folded; used to recognise the project when it is mentioned. */
    normalizedName: text('normalized_name').notNull(),
    /** JSON string[]: other names the project is known by (a domain, a repository name). */
    aliases: text('aliases').notNull().default('[]'),
    description: text('description').notNull().default(''),
    /** Instructions the user wrote for this project; added to prompts of its conversations. */
    instructions: text('instructions').notNull().default(''),
    status: text('status').notNull().default('active'), // 'active' | 'paused' | 'done' | 'archived'
    repository: text('repository'),
    /** JSON string[] */
    urls: text('urls').notNull().default('[]'),
    /** Compiled from the project's memories by the consolidation job. */
    summary: text('summary').notNull().default(''),
    summaryUpdatedAt: integer('summary_updated_at'),
    /** False for a project created automatically from a conversation until the user accepts it. */
    confirmed: integer('confirmed', { mode: 'boolean' }).notNull().default(true),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
  },
  (t) => ({
    byOwner: index('projects_owner_idx').on(t.ownerId, t.status),
  }),
);

export const conversations = sqliteTable('conversations', {
  id: text('id').primaryKey(),
  title: text('title').notNull().default('New chat'),
  folderId: text('folder_id').references(() => folders.id, { onDelete: 'set null' }),
  pinned: integer('pinned', { mode: 'boolean' }).notNull().default(false),
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
  ownerId: text('owner_id').notNull().default(LOCAL_OWNER),
  projectId: text('project_id').references(() => projects.id, { onDelete: 'set null' }),
  /** 'normal' | 'read_only' | 'disabled'; null follows the app setting. */
  memoryMode: text('memory_mode'),
  /** Only this project's memories (and global ones the user allowed) may be used. */
  isolated: integer('isolated', { mode: 'boolean' }).notNull().default(false),
  /** Deleted, with everything derived from it, when it is ended, at the next start, or after a day idle. */
  temporary: integer('temporary', { mode: 'boolean' }).notNull().default(false),
  /** The user asked that nothing be remembered from this conversation. */
  noMemory: integer('no_memory', { mode: 'boolean' }).notNull().default(false),
  /** Extraction checkpoint: messages up to this one (by created_at, then id) were already examined. */
  extractedThroughAt: integer('extracted_through_at'),
  extractedThroughId: text('extracted_through_id'),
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

export const memoryItems = sqliteTable(
  'memory_items',
  {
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

  // ---- Phase 3: structured memory. Every column is optional or defaulted so existing rows stay valid. ----
  ownerId: text('owner_id').notNull().default(LOCAL_OWNER),
  /** 'episodic' | 'semantic' | 'procedural' | 'project' | 'personal' (working memory is the assembled prompt, never stored). */
  layer: text('layer').notNull().default('semantic'),
  /** What the memory is about ("example.ee website"). */
  subject: text('subject'),
  /** The property of the subject this memory states ("platform"). Same subject + attribute = same slot. */
  attribute: text('attribute'),
  projectId: text('project_id').references(() => projects.id, { onDelete: 'set null' }),
  sourceMessageId: text('source_message_id'),
  /** Who said it: 'user_explicit' | 'user_confirmed' | 'inferred' | 'assistant' | 'external' | 'system'. */
  provenance: text('provenance').notNull().default('user_explicit'),
  /** How it got here: 'manual' | 'command' | 'extraction' | 'import' | 'system'. */
  createdBy: text('created_by').notNull().default('manual'),
  confidence: real('confidence').notNull().default(sql`1`),
  sensitivity: text('sensitivity').notNull().default('normal'), // 'normal' | 'personal' | 'sensitive'
  longevity: text('longevity').notNull().default('long'), // 'short' | 'medium' | 'long' | 'permanent'
  /** 'confirmed' | 'unconfirmed' | 'pending' (waits for the user's approval; not used in prompts). */
  confirmation: text('confirmation').notNull().default('confirmed'),
  /** 'current' | 'superseded' | 'archived' | 'merged'. Only 'current' is presented as true now. */
  status: text('status').notNull().default('current'),
  /** The memory that replaced this one (superseded) or absorbed it (merged). */
  replacedBy: text('replaced_by'),
  validFrom: integer('valid_from'),
  validTo: integer('valid_to'),
  pinned: integer('pinned', { mode: 'boolean' }).notNull().default(false),
  /** A global memory the user allowed inside project-isolated conversations. */
  allowInIsolated: integer('allow_in_isolated', { mode: 'boolean' }).notNull().default(false),
  version: integer('version').notNull().default(1),
  updatedAt: integer('updated_at'),
  verifiedAt: integer('verified_at'),
  /** For kind 'task': 'open' | 'in_progress' | 'blocked' | 'done'. */
  taskState: text('task_state'),
  /** Hash of the normalised content, for duplicate detection. */
  contentHash: text('content_hash'),
  /** A current memory that states something different for the same slot. */
  conflictWith: text('conflict_with'),
  /** Float32 vector (little-endian). Replaces the JSON `embedding` column for new writes. */
  vector: blob('vector', { mode: 'buffer' }),
  /** How many replies this memory was supplied to. */
  useCount: integer('use_count').notNull().default(0),
  },
  (t) => ({
    byStatus: index('memory_items_owner_status_idx').on(t.ownerId, t.status),
    byProject: index('memory_items_project_idx').on(t.projectId),
    byHash: index('memory_items_hash_idx').on(t.contentHash),
    bySlot: index('memory_items_slot_idx').on(t.subject, t.attribute),
    byConversation: index('memory_items_conversation_idx').on(t.conversationId),
  }),
);

/** Where a memory came from. Several rows per memory after duplicates are merged; never dropped by consolidation. */
export const memorySources = sqliteTable(
  'memory_sources',
  {
    id: text('id').primaryKey(),
    memoryId: text('memory_id')
      .notNull()
      .references(() => memoryItems.id, { onDelete: 'cascade' }),
    conversationId: text('conversation_id').references(() => conversations.id, { onDelete: 'set null' }),
    /** Not a foreign key: the reference is kept (and shown as gone) if the message is deleted. */
    messageId: text('message_id'),
    /** The words the memory was taken from. */
    quote: text('quote'),
    createdAt: integer('created_at').notNull(),
  },
  (t) => ({ byMemory: index('memory_sources_memory_idx').on(t.memoryId) }),
);

/** Earlier states of a memory. A row is written before every change. */
export const memoryVersions = sqliteTable(
  'memory_versions',
  {
    id: text('id').primaryKey(),
    memoryId: text('memory_id')
      .notNull()
      .references(() => memoryItems.id, { onDelete: 'cascade' }),
    version: integer('version').notNull(),
    /** JSON of the fields a person can change, as they were. */
    snapshot: text('snapshot').notNull(),
    changedAt: integer('changed_at').notNull(),
    changedBy: text('changed_by').notNull(), // 'user' | 'command' | 'extraction' | 'consolidation' | 'import'
    reason: text('reason'),
  },
  (t) => ({ byMemory: index('memory_versions_memory_idx').on(t.memoryId, t.version) }),
);

/**
 * Audit trail of what happened to memories (merge, supersede, archive,
 * restore, delete, conflict). A delete event records the id only — never
 * the forgotten text.
 */
export const memoryEvents = sqliteTable(
  'memory_events',
  {
    id: text('id').primaryKey(),
    ownerId: text('owner_id').notNull().default(LOCAL_OWNER),
    type: text('type').notNull(),
    memoryId: text('memory_id'),
    relatedId: text('related_id'),
    detail: text('detail').notNull().default('{}'),
    createdAt: integer('created_at').notNull(),
  },
  (t) => ({ byMemory: index('memory_events_memory_idx').on(t.memoryId), byTime: index('memory_events_time_idx').on(t.createdAt) }),
);

/**
 * Things the user asked to be forgotten and not learned again. Holds only
 * salted hashes of the significant words, so the forgotten text itself is
 * not kept anywhere.
 */
export const memorySuppressions = sqliteTable('memory_suppressions', {
  id: text('id').primaryKey(),
  ownerId: text('owner_id').notNull().default(LOCAL_OWNER),
  /** JSON string[] of word hashes. A candidate containing most of them is not stored. */
  signature: text('signature').notNull(),
  conversationId: text('conversation_id').references(() => conversations.id, { onDelete: 'cascade' }),
  createdAt: integer('created_at').notNull(),
});

/** Which memories were actually placed in the prompt of a reply. */
export const messageMemories = sqliteTable(
  'message_memories',
  {
    messageId: text('message_id')
      .notNull()
      .references(() => messages.id, { onDelete: 'cascade' }),
    memoryId: text('memory_id')
      .notNull()
      .references(() => memoryItems.id, { onDelete: 'cascade' }),
    rank: integer('rank').notNull(),
    /** Why it was chosen: 'keyword', 'meaning', 'entity', 'project', 'time', 'standing'. JSON string[]. */
    reasons: text('reasons').notNull().default('[]'),
  },
  (t) => ({ pk: primaryKey({ columns: [t.messageId, t.memoryId] }) }),
);

/** Knowledge graph: things the memories talk about. */
export const entities = sqliteTable(
  'entities',
  {
    id: text('id').primaryKey(),
    ownerId: text('owner_id').notNull().default(LOCAL_OWNER),
    /** 'person' | 'company' | 'project' | 'website' | 'repository' | 'technology' | 'product' | 'task' | 'decision' | 'event' | 'environment' | 'other' */
    type: text('type').notNull(),
    name: text('name').notNull(),
    normalizedName: text('normalized_name').notNull(),
    /** JSON string[] of normalised alternative names. */
    aliases: text('aliases').notNull().default('[]'),
    projectId: text('project_id').references(() => projects.id, { onDelete: 'set null' }),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
  },
  (t) => ({ byName: uniqueIndex('entities_owner_type_name_idx').on(t.ownerId, t.type, t.normalizedName) }),
);

/** Typed, dated links between entities. Each one points at the memory that is its evidence. */
export const relations = sqliteTable(
  'relations',
  {
    id: text('id').primaryKey(),
    ownerId: text('owner_id').notNull().default(LOCAL_OWNER),
    subjectId: text('subject_id')
      .notNull()
      .references(() => entities.id, { onDelete: 'cascade' }),
    predicate: text('predicate').notNull(),
    objectId: text('object_id')
      .notNull()
      .references(() => entities.id, { onDelete: 'cascade' }),
    memoryId: text('memory_id').references(() => memoryItems.id, { onDelete: 'cascade' }),
    projectId: text('project_id').references(() => projects.id, { onDelete: 'set null' }),
    status: text('status').notNull().default('current'), // 'current' | 'superseded'
    validFrom: integer('valid_from'),
    validTo: integer('valid_to'),
    confidence: real('confidence').notNull().default(sql`1`),
    createdAt: integer('created_at').notNull(),
  },
  (t) => ({
    bySubject: index('relations_subject_idx').on(t.subjectId, t.predicate),
    byObject: index('relations_object_idx').on(t.objectId),
    byMemory: index('relations_memory_idx').on(t.memoryId),
  }),
);

export const memoryEntities = sqliteTable(
  'memory_entities',
  {
    memoryId: text('memory_id')
      .notNull()
      .references(() => memoryItems.id, { onDelete: 'cascade' }),
    entityId: text('entity_id')
      .notNull()
      .references(() => entities.id, { onDelete: 'cascade' }),
  },
  (t) => ({ pk: primaryKey({ columns: [t.memoryId, t.entityId] }), byEntity: index('memory_entities_entity_idx').on(t.entityId) }),
);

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
