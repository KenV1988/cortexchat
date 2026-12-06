import { sql } from 'drizzle-orm';
import { blob, index, integer, primaryKey, real, sqliteTable, text, uniqueIndex } from 'drizzle-orm/sqlite-core';

/**
 * Every row that belongs to a person carries `owner_id`. A local install has
 * exactly one owner, `local`; the column is the seam for accounts, tenants and
 * synchronisation later, without a data migration.
 */
export const LOCAL_OWNER = 'local';

/** A folder the user sorts conversations into. Deleting a folder never deletes its conversations. */
export const folders = sqliteTable('folders', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  createdAt: integer('created_at').notNull(),
  ownerId: text('owner_id').notNull().default(LOCAL_OWNER),
  /** Order in the sidebar, smallest first. */
  position: integer('position').notNull().default(0),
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
    /**
     * Confidential (Phase 8A-0): the project's memories, summaries, documents,
     * messages and instructions reach only conversations and tasks inside it,
     * and a device only with a grant for it. Existing projects start not
     * confidential — the owner switches it on (docs/PHASE8A0.md, migration policy).
     */
    confidential: integer('confidential', { mode: 'boolean' }).notNull().default(false),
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
  /** Set when the user archived the conversation: out of the ordinary list, still searchable and readable. */
  archivedAt: integer('archived_at'),
  /**
   * Set when the user deleted the conversation and the undo period has not
   * passed. From this moment it is hidden from every list, search, recall
   * and prompt; it is removed for good by the purge.
   */
  deletedAt: integer('deleted_at'),
  /** With `deletedAt`: also delete the memories that came only from this conversation when it is purged. */
  purgeMemories: integer('purge_memories', { mode: 'boolean' }).notNull().default(false),
  /** The user named the conversation; an automatic title never replaces it. */
  titleManual: integer('title_manual', { mode: 'boolean' }).notNull().default(false),
  /** For a branch: the conversation and message it was copied from (plain references, kept if the original is deleted). */
  forkedFromConversationId: text('forked_from_conversation_id'),
  forkedFromMessageId: text('forked_from_message_id'),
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
  /**
   * The message this one follows. Messages of a conversation form a tree:
   * editing a message or asking for another reply adds a sibling (same
   * parent) instead of changing what is stored. Null for the first message.
   */
  parentId: text('parent_id'),
  /**
   * True for the messages on the path the conversation currently shows —
   * one unbroken chain from the first message to the latest. Prompts,
   * summaries, memory extraction, recall and search read only these.
   */
  active: integer('active', { mode: 'boolean' }).notNull().default(true),
}, (t) => ({
  byConversation: index('messages_conversation_idx').on(t.conversationId, t.createdAt),
  byParent: index('messages_parent_idx').on(t.conversationId, t.parentId),
}));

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
  /** Embedding of the forgotten statement, copied from the deleted memory when it had one; used for a bounded meaning check. */
  vector: blob('vector', { mode: 'buffer' }),
  /** `provider:model` that produced `vector`; vectors are never compared across models. */
  vectorModel: text('vector_model'),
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

// ---------------------------------------------------------------------------
// Phase 4: workspaces, agent tasks, tool calls, approvals, grants, MCP servers
// ---------------------------------------------------------------------------

/** A local directory the user approved for agent tools. Nothing outside an approved workspace is reachable. */
export const workspaces = sqliteTable(
  'workspaces',
  {
    id: text('id').primaryKey(),
    ownerId: text('owner_id').notNull().default(LOCAL_OWNER),
    projectId: text('project_id').references(() => projects.id, { onDelete: 'set null' }),
    name: text('name').notNull(),
    /** Canonical absolute path (symbolic links resolved) at the time of approval. */
    rootPath: text('root_path').notNull(),
    /** JSON string[]: executables the user allowed agents to run here without asking each time (exact program names). */
    allowedCommands: text('allowed_commands').notNull().default('[]'),
    readOnly: integer('read_only', { mode: 'boolean' }).notNull().default(false),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
  },
  (t) => ({
    byOwner: index('workspaces_owner_idx').on(t.ownerId),
    byProject: index('workspaces_project_idx').on(t.projectId),
  }),
);

/** One agent task: an objective carried out in bounded steps, with durable state. */
export const agentTasks = sqliteTable(
  'agent_tasks',
  {
    id: text('id').primaryKey(),
    ownerId: text('owner_id').notNull().default(LOCAL_OWNER),
    conversationId: text('conversation_id').references(() => conversations.id, { onDelete: 'cascade' }),
    projectId: text('project_id').references(() => projects.id, { onDelete: 'set null' }),
    workspaceId: text('workspace_id').references(() => workspaces.id, { onDelete: 'set null' }),
    profile: text('profile').notNull().default('auto'),
    objective: text('objective').notNull(),
    /** CREATED | CLASSIFYING | PLANNING | WAITING_FOR_PERMISSION | RUNNING | VERIFYING | PAUSED | COMPLETED | FAILED | CANCELLED | INTERRUPTED */
    state: text('state').notNull().default('CREATED'),
    /** State to return to after PAUSED / WAITING_FOR_PERMISSION / INTERRUPTED. */
    resumeState: text('resume_state'),
    priority: integer('priority').notNull().default(0),
    /** JSON: the plan (steps with status). */
    plan: text('plan').notNull().default('[]'),
    /** JSON: limits for this task (model calls, tool calls, tokens, duration). */
    budget: text('budget').notNull().default('{}'),
    /** JSON: what has been spent so far. */
    usage: text('usage').notNull().default('{}'),
    /** JSON: the model-facing transcript checkpoint (messages), bounded. */
    checkpoint: text('checkpoint').notNull().default('[]'),
    /** JSON: verification results (deterministic checks and their evidence). */
    verification: text('verification').notNull().default('[]'),
    /** JSON: the final factual report, set when the task ends. */
    outcome: text('outcome'),
    error: text('error'),
    /** True for a task started in a temporary conversation: deleted with it, never written to memory. */
    temporary: integer('temporary', { mode: 'boolean' }).notNull().default(false),
    /** Hosted models may be used only when the user allowed it for this task. */
    allowCloud: integer('allow_cloud', { mode: 'boolean' }).notNull().default(false),
    model: text('model'),
    /** 'agent' (model-driven tool loop) | 'research' | 'deep_research' (bounded research pipeline). */
    kind: text('kind').notNull().default('agent'),
    /** JSON: per-task switches the user set — internet access, knowledge collections, research limits. */
    options: text('options').notNull().default('{}'),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
    startedAt: integer('started_at'),
    finishedAt: integer('finished_at'),
  },
  (t) => ({
    byState: index('agent_tasks_state_idx').on(t.ownerId, t.state, t.updatedAt),
    byConversation: index('agent_tasks_conversation_idx').on(t.conversationId),
    byProject: index('agent_tasks_project_idx').on(t.projectId),
  }),
);

/** Everything that happened in a task, in order: model turns, tool calls, approvals, state changes, notes. */
export const agentSteps = sqliteTable(
  'agent_steps',
  {
    id: text('id').primaryKey(),
    taskId: text('task_id')
      .notNull()
      .references(() => agentTasks.id, { onDelete: 'cascade' }),
    seq: integer('seq').notNull(),
    /** 'state' | 'plan' | 'model' | 'tool' | 'approval' | 'verification' | 'note' | 'error' */
    kind: text('kind').notNull(),
    /** Planner, executor, reviewer or verifier, when the step belongs to a role. */
    role: text('role'),
    toolId: text('tool_id'),
    /** JSON: validated tool arguments. */
    args: text('args'),
    /** sha256 of tool id + canonical arguments; an approval is bound to it. */
    argsHash: text('args_hash'),
    /** 'pending' | 'running' | 'ok' | 'error' | 'denied' | 'unknown' (started, outcome not recorded — never replayed automatically) */
    status: text('status').notNull().default('ok'),
    /** 'none' | 'read' | 'write' | 'execute' | 'external' | 'destructive' */
    sideEffect: text('side_effect'),
    /** Short human-readable description of the step. */
    summary: text('summary').notNull().default(''),
    /** JSON or text: bounded result or detail. */
    result: text('result'),
    durationMs: integer('duration_ms'),
    createdAt: integer('created_at').notNull(),
    finishedAt: integer('finished_at'),
  },
  (t) => ({
    byTask: uniqueIndex('agent_steps_task_seq_idx').on(t.taskId, t.seq),
  }),
);

/** A request for the user's permission for one exact operation. */
export const agentApprovals = sqliteTable(
  'agent_approvals',
  {
    id: text('id').primaryKey(),
    ownerId: text('owner_id').notNull().default(LOCAL_OWNER),
    taskId: text('task_id')
      .notNull()
      .references(() => agentTasks.id, { onDelete: 'cascade' }),
    stepId: text('step_id'),
    toolId: text('tool_id').notNull(),
    /** JSON: the exact arguments that would be executed. */
    args: text('args').notNull(),
    argsHash: text('args_hash').notNull(),
    category: text('category').notNull(),
    /** JSON: what is shown to the user (action, resource, command or diff, side effects). */
    preview: text('preview').notNull(),
    /** 'pending' | 'approved' | 'denied' | 'expired' | 'used' */
    status: text('status').notNull().default('pending'),
    /** 'once' | 'task' | 'workspace' — what the user chose when approving. */
    scope: text('scope'),
    createdAt: integer('created_at').notNull(),
    decidedAt: integer('decided_at'),
  },
  (t) => ({
    byTask: index('agent_approvals_task_idx').on(t.taskId, t.status),
  }),
);

/** A standing permission the user gave: for one task, or for safe actions in one workspace. Revocable. */
export const permissionGrants = sqliteTable(
  'permission_grants',
  {
    id: text('id').primaryKey(),
    ownerId: text('owner_id').notNull().default(LOCAL_OWNER),
    /** 'task' | 'workspace' */
    scope: text('scope').notNull(),
    taskId: text('task_id').references(() => agentTasks.id, { onDelete: 'cascade' }),
    workspaceId: text('workspace_id').references(() => workspaces.id, { onDelete: 'cascade' }),
    toolId: text('tool_id').notNull(),
    /** For command tools: the exact program the grant covers. Null covers the tool as a whole (never for high-impact tools). */
    command: text('command'),
    category: text('category').notNull(),
    createdAt: integer('created_at').notNull(),
    revokedAt: integer('revoked_at'),
  },
  (t) => ({
    byScope: index('permission_grants_scope_idx').on(t.ownerId, t.scope, t.taskId, t.workspaceId),
  }),
);

/** A Model Context Protocol server the user registered. Its tools are untrusted and go through the same permission engine. */
export const mcpServers = sqliteTable('mcp_servers', {
  id: text('id').primaryKey(),
  ownerId: text('owner_id').notNull().default(LOCAL_OWNER),
  name: text('name').notNull(),
  /** 'stdio' (a local program). Remote transports are not implemented. */
  transport: text('transport').notNull().default('stdio'),
  command: text('command').notNull(),
  /** JSON string[] */
  args: text('args').notNull().default('[]'),
  /** The user must approve a server before it is ever started. */
  approved: integer('approved', { mode: 'boolean' }).notNull().default(false),
  enabled: integer('enabled', { mode: 'boolean' }).notNull().default(true),
  /** JSON: tools and resources seen at the last successful connection (untrusted text). */
  discovered: text('discovered'),
  lastError: text('last_error'),
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
});

// ---------------------------------------------------------------------------
// Phase 5: knowledge collections, documents, chunks, citations, artifacts, research sources
// ---------------------------------------------------------------------------

/** A named set of documents the user put together. Independent of personal memory. */
export const knowledgeCollections = sqliteTable(
  'knowledge_collections',
  {
    id: text('id').primaryKey(),
    ownerId: text('owner_id').notNull().default(LOCAL_OWNER),
    /** Optional: the project whose conversations search this collection by default. */
    projectId: text('project_id').references(() => projects.id, { onDelete: 'set null' }),
    name: text('name').notNull(),
    description: text('description').notNull().default(''),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
  },
  (t) => ({ byOwner: index('knowledge_collections_owner_idx').on(t.ownerId, t.projectId) }),
);

/** A local folder the user approved as a source for one collection. Nothing outside it is read. */
export const collectionFolders = sqliteTable(
  'collection_folders',
  {
    id: text('id').primaryKey(),
    ownerId: text('owner_id').notNull().default(LOCAL_OWNER),
    collectionId: text('collection_id')
      .notNull()
      .references(() => knowledgeCollections.id, { onDelete: 'cascade' }),
    /** Canonical absolute path at the time of approval. */
    rootPath: text('root_path').notNull(),
    /** True: re-scanned when the user asks or the application starts. False: imported once. */
    sync: integer('sync', { mode: 'boolean' }).notNull().default(false),
    lastSyncedAt: integer('last_synced_at'),
    /** JSON: counts from the last scan (added, updated, removed, skipped, refused). */
    lastResult: text('last_result'),
    lastError: text('last_error'),
    createdAt: integer('created_at').notNull(),
  },
  (t) => ({ byCollection: index('collection_folders_collection_idx').on(t.collectionId) }),
);

/** One stored file (or retrieved web page) and the state of its processing. */
export const documents = sqliteTable(
  'documents',
  {
    id: text('id').primaryKey(),
    ownerId: text('owner_id').notNull().default(LOCAL_OWNER),
    collectionId: text('collection_id').references(() => knowledgeCollections.id, { onDelete: 'cascade' }),
    projectId: text('project_id').references(() => projects.id, { onDelete: 'set null' }),
    /** Set for a chat attachment: the conversation it was attached in. */
    conversationId: text('conversation_id').references(() => conversations.id, { onDelete: 'cascade' }),
    /** Attached in a temporary conversation: removed, file included, with that conversation. */
    temporary: integer('temporary', { mode: 'boolean' }).notNull().default(false),
    /** 'upload' | 'folder' | 'attachment' | 'web' */
    source: text('source').notNull().default('upload'),
    /** For source 'folder': the folder row and the path relative to its root. */
    folderId: text('folder_id').references(() => collectionFolders.id, { onDelete: 'set null' }),
    sourcePath: text('source_path'),
    sourceUrl: text('source_url'),
    filename: text('filename').notNull(),
    /** Detected from the content, not the name: 'pdf' | 'docx' | 'xlsx' | … */
    kind: text('kind').notNull(),
    mime: text('mime').notNull(),
    sizeBytes: integer('size_bytes').notNull(),
    sha256: text('sha256').notNull(),
    /** Path of the stored original, relative to the application's data directory. */
    storagePath: text('storage_path').notNull(),
    title: text('title'),
    author: text('author'),
    /** JSON: DocumentMetadata plus parser warnings. */
    meta: text('meta').notNull().default('{}'),
    /** 'queued' | 'processing' | 'ready' | 'failed' | 'cancelled' */
    status: text('status').notNull().default('queued'),
    /** 'pending' | 'done' | 'failed' | 'ocr_unavailable' */
    extractionStatus: text('extraction_status').notNull().default('pending'),
    /** 'none' | 'text' (full-text only) | 'embedded' (full-text and vectors) */
    indexStatus: text('index_status').notNull().default('none'),
    parserVersion: text('parser_version'),
    ocrUsed: integer('ocr_used', { mode: 'boolean' }).notNull().default(false),
    error: text('error'),
    /** Counts up when a document is replaced by a newer file. */
    version: integer('version').notNull().default(1),
    /** The first version's id; all versions of one document share it. */
    lineageId: text('lineage_id'),
    /** True for an older version kept as history: not searched, not cited. */
    superseded: integer('superseded', { mode: 'boolean' }).notNull().default(false),
    chunkCount: integer('chunk_count').notNull().default(0),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
    processedAt: integer('processed_at'),
  },
  (t) => ({
    byCollection: index('documents_collection_idx').on(t.ownerId, t.collectionId, t.superseded),
    byConversation: index('documents_conversation_idx').on(t.conversationId),
    byHash: index('documents_hash_idx').on(t.ownerId, t.sha256),
    byLineage: index('documents_lineage_idx').on(t.lineageId, t.version),
    byStatus: index('documents_status_idx').on(t.status),
  }),
);

/** A retrievable piece of a document with its exact source location. `id` is also the full-text index rowid. */
export const documentChunks = sqliteTable(
  'document_chunks',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    ownerId: text('owner_id').notNull().default(LOCAL_OWNER),
    documentId: text('document_id')
      .notNull()
      .references(() => documents.id, { onDelete: 'cascade' }),
    seq: integer('seq').notNull(),
    /** The section chunk this one belongs to (parent–child), when the document has sections. */
    parentSeq: integer('parent_seq'),
    /** 'text' | 'table' | 'code' | 'sheet' | 'slide' | 'data' | 'profile' (statistics computed by the application) | 'ocr' */
    kind: text('kind').notNull().default('text'),
    /** Headings above the chunk, joined with " › ". */
    heading: text('heading').notNull().default(''),
    text: text('text').notNull(),
    tokens: integer('tokens').notNull(),
    /** JSON: SourceLocator. */
    locator: text('locator').notNull().default('{}'),
    /** Float32 vector, when embedded. */
    embedding: blob('embedding', { mode: 'buffer' }),
    /** "provider:model" that produced the vector; vectors of different models are never compared. */
    embeddingModel: text('embedding_model'),
  },
  (t) => ({
    byDocument: uniqueIndex('document_chunks_doc_seq_idx').on(t.documentId, t.seq),
    byEmbedding: index('document_chunks_embedding_idx').on(t.embeddingModel),
  }),
);

/** Typed tables (sheets, CSV) kept for deterministic analysis. */
export const documentTables = sqliteTable(
  'document_tables',
  {
    id: text('id').primaryKey(),
    documentId: text('document_id')
      .notNull()
      .references(() => documents.id, { onDelete: 'cascade' }),
    seq: integer('seq').notNull(),
    name: text('name').notNull(),
    /** JSON: DataTable (bounded number of rows). */
    data: text('data').notNull(),
    rowCount: integer('row_count').notNull(),
  },
  (t) => ({ byDocument: index('document_tables_doc_idx').on(t.documentId, t.seq) }),
);

/** Files derived from a document: thumbnail, downscaled image for a vision model. Deleted with it. */
export const documentAssets = sqliteTable(
  'document_assets',
  {
    id: text('id').primaryKey(),
    documentId: text('document_id')
      .notNull()
      .references(() => documents.id, { onDelete: 'cascade' }),
    /** 'thumbnail' | 'model_image' */
    kind: text('kind').notNull(),
    storagePath: text('storage_path').notNull(),
    mime: text('mime').notNull(),
    createdAt: integer('created_at').notNull(),
  },
  (t) => ({ byDocument: index('document_assets_doc_idx').on(t.documentId, t.kind) }),
);

/** Which documents were attached to which message. */
export const messageDocuments = sqliteTable(
  'message_documents',
  {
    messageId: text('message_id')
      .notNull()
      .references(() => messages.id, { onDelete: 'cascade' }),
    documentId: text('document_id')
      .notNull()
      .references(() => documents.id, { onDelete: 'cascade' }),
  },
  (t) => ({ pk: primaryKey({ columns: [t.messageId, t.documentId] }) }),
);

/**
 * Evidence that was supplied to a reply under a citation marker, and
 * whether the reply cited it. The snippet is a copy: it stays readable as
 * long as the message exists, but is removed when its document is deleted.
 */
export const messageSources = sqliteTable(
  'message_sources',
  {
    id: text('id').primaryKey(),
    messageId: text('message_id')
      .notNull()
      .references(() => messages.id, { onDelete: 'cascade' }),
    n: integer('n').notNull(),
    /** 'document' | 'web' | 'memory' | 'message' | 'repository' | 'tool' */
    kind: text('kind').notNull(),
    refId: text('ref_id').notNull(),
    documentId: text('document_id').references(() => documents.id, { onDelete: 'cascade' }),
    title: text('title').notNull(),
    /** JSON: SourceLocator. */
    locator: text('locator').notNull().default('{}'),
    snippet: text('snippet').notNull(),
    url: text('url'),
    publishedAt: text('published_at'),
    retrievedAt: text('retrieved_at'),
    /** True when the reply's text contains this marker. */
    cited: integer('cited', { mode: 'boolean' }).notNull().default(false),
  },
  (t) => ({ byMessage: uniqueIndex('message_sources_message_n_idx').on(t.messageId, t.n) }),
);

/** A file cortexchat generated: Word, Excel, PowerPoint, PDF, text formats, ZIP. */
export const artifacts = sqliteTable(
  'artifacts',
  {
    id: text('id').primaryKey(),
    ownerId: text('owner_id').notNull().default(LOCAL_OWNER),
    conversationId: text('conversation_id').references(() => conversations.id, { onDelete: 'cascade' }),
    projectId: text('project_id').references(() => projects.id, { onDelete: 'set null' }),
    taskId: text('task_id').references(() => agentTasks.id, { onDelete: 'set null' }),
    temporary: integer('temporary', { mode: 'boolean' }).notNull().default(false),
    filename: text('filename').notNull(),
    /** 'docx' | 'xlsx' | 'pptx' | 'pdf' | 'md' | 'txt' | 'csv' | 'json' | 'html' | 'code' | 'zip' | 'svg' | 'png' */
    kind: text('kind').notNull(),
    mime: text('mime').notNull(),
    sizeBytes: integer('size_bytes').notNull().default(0),
    sha256: text('sha256'),
    storagePath: text('storage_path'),
    /** JSON: the specification the file was generated from; regenerating and editing start here. */
    spec: text('spec').notNull(),
    /** 'generating' | 'ready' | 'failed' */
    status: text('status').notNull().default('generating'),
    /** JSON: { ok, checks: [{ name, ok, detail }] } from reopening the generated file. */
    validation: text('validation'),
    error: text('error'),
    version: integer('version').notNull().default(1),
    /** The first version's id; all versions of one artifact share it. */
    lineageId: text('lineage_id'),
    createdAt: integer('created_at').notNull(),
  },
  (t) => ({
    byConversation: index('artifacts_conversation_idx').on(t.conversationId),
    byOwner: index('artifacts_owner_idx').on(t.ownerId, t.createdAt),
    byLineage: index('artifacts_lineage_idx').on(t.lineageId, t.version),
  }),
);

/** A web page or public file retrieved during a research task, with what the page says about its own dates. */
export const researchSources = sqliteTable(
  'research_sources',
  {
    id: text('id').primaryKey(),
    ownerId: text('owner_id').notNull().default(LOCAL_OWNER),
    taskId: text('task_id')
      .notNull()
      .references(() => agentTasks.id, { onDelete: 'cascade' }),
    n: integer('n').notNull(),
    url: text('url').notNull(),
    finalUrl: text('final_url').notNull(),
    canonicalUrl: text('canonical_url'),
    title: text('title').notNull().default(''),
    author: text('author'),
    publishedAt: text('published_at'),
    modifiedAt: text('modified_at'),
    retrievedAt: text('retrieved_at').notNull(),
    contentHash: text('content_hash').notNull(),
    /** Extracted main text, bounded. Untrusted. */
    text: text('text').notNull().default(''),
    /** JSON: { tier, reasons[] } — how the source was classified, by rules. */
    reliability: text('reliability').notNull().default('{}'),
    /** JSON string[]: instruction-like passages found in the page (a warning, not a filter). */
    flags: text('flags').notNull().default('[]'),
    /** The search query that led here, if any. */
    query: text('query'),
  },
  (t) => ({ byTask: uniqueIndex('research_sources_task_n_idx').on(t.taskId, t.n) }),
);

/**
 * A device paired for remote access (Phase 8A). Nothing creates one yet:
 * remote access is not implemented and stays off. The table exists so the
 * access decision (core `decideAccess`) and its tests work on the real
 * schema. A device row never holds a secret: only its public keys.
 */
export const devices = sqliteTable(
  'devices',
  {
    id: text('id').primaryKey(),
    ownerId: text('owner_id').notNull().default(LOCAL_OWNER),
    name: text('name').notNull(),
    /** Public signing key (Ed25519, base64). The private key never leaves the device. */
    signingKey: text('signing_key'),
    /** Public key-agreement key (X25519, base64). */
    agreementKey: text('agreement_key'),
    /** WebAuthn credential id (base64url) of the device's passkey. */
    credentialId: text('credential_id'),
    createdAt: integer('created_at').notNull(),
    lastSeenAt: integer('last_seen_at'),
    /** Authorization ends here; the device must be confirmed again at the PC. */
    expiresAt: integer('expires_at'),
    revokedAt: integer('revoked_at'),
    revokedReason: text('revoked_reason'),
    /** JSON DeviceAgentPermissions; all false by default. */
    agent: text('agent').notNull().default('{}'),
    /**
     * What kind of client the device is (Phase 8A): 'native' (bundled code), 'pwa' (code served by a
     * web host, lower assurance) or 'test' (local test client). Unknown values are treated as 'pwa'.
     */
    clientKind: text('client_kind').notNull().default('pwa'),
  },
  (t) => ({
    byOwner: index('devices_owner_idx').on(t.ownerId),
    /** One device record per key: a key cannot be enrolled twice or substituted into another record. */
    byAgreementKey: uniqueIndex('devices_agreement_key_idx').on(t.ownerId, t.agreementKey),
  }),
);

/** What one device may do with one project's data (project_id null: data that belongs to no project). Default deny: no row, no access. */
export const deviceGrants = sqliteTable(
  'device_grants',
  {
    id: text('id').primaryKey(),
    ownerId: text('owner_id').notNull().default(LOCAL_OWNER),
    deviceId: text('device_id')
      .notNull()
      .references(() => devices.id, { onDelete: 'cascade' }),
    projectId: text('project_id').references(() => projects.id, { onDelete: 'cascade' }),
    canRead: integer('can_read', { mode: 'boolean' }).notNull().default(false),
    canWrite: integer('can_write', { mode: 'boolean' }).notNull().default(false),
    memory: integer('memory', { mode: 'boolean' }).notNull().default(false),
    documents: integer('documents', { mode: 'boolean' }).notNull().default(false),
    uploads: integer('uploads', { mode: 'boolean' }).notNull().default(false),
    createdAt: integer('created_at').notNull(),
  },
  (t) => ({ byDevice: index('device_grants_device_idx').on(t.deviceId) }),
);

/**
 * Local record of access-control events: confidentiality switched, devices
 * added, changed or revoked, and every device decision. Never content: ids,
 * kinds and reasons only. Kept on this computer.
 */
export const accessAudit = sqliteTable(
  'access_audit',
  {
    id: text('id').primaryKey(),
    ownerId: text('owner_id').notNull().default(LOCAL_OWNER),
    at: integer('at').notNull(),
    /** 'local' or 'device:<id>'. */
    actor: text('actor').notNull(),
    event: text('event').notNull(),
    projectId: text('project_id'),
    allowed: integer('allowed', { mode: 'boolean' }),
    reason: text('reason'),
    /** JSON object of ids and kinds; no text the user wrote. */
    detail: text('detail').notNull().default('{}'),
  },
  (t) => ({ byTime: index('access_audit_time_idx').on(t.ownerId, t.at) }),
);
