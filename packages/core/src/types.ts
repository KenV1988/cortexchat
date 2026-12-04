/**
 * Core provider-agnostic types shared by every subsystem. Nothing in this
 * file may import from a concrete provider, storage, or UI package — that
 * boundary is what keeps every subsystem swappable through configuration.
 */

export type Role = 'system' | 'user' | 'assistant' | 'tool';

/** A function call requested by the model. `arguments` is the parsed JSON object. */
export interface ToolCall {
  id?: string;
  name: string;
  arguments: Record<string, unknown>;
}

/** A function the model may call, described by a JSON Schema for its parameters. */
export interface ToolDefinition {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

export interface Message {
  role: Role;
  content: string;
  name?: string;
  toolCallId?: string;
  /** Base64-encoded images attached to this message (only sent to models with the `vision` feature). */
  images?: string[];
  /** Tool calls the assistant made in this message. */
  toolCalls?: ToolCall[];
}

/**
 * The full set of request categories the router can classify a turn into.
 * Kept as a union (not an open string) so the classifier and the model
 * registry's capability tags stay in lockstep at compile time.
 */
export type Category =
  | 'greeting'
  | 'small_talk'
  | 'simple_question'
  | 'complex_reasoning'
  | 'programming'
  | 'math'
  | 'image_understanding'
  | 'ocr'
  | 'audio'
  | 'research'
  | 'translation'
  | 'planning'
  | 'writing'
  | 'document_analysis'
  | 'long_context'
  | 'multi_agent_task';

export type Tier = 'tiny_local' | 'medium_local' | 'open_cloud' | 'premium' | 'moe';

export const TIER_ORDER: readonly Tier[] = [
  'tiny_local',
  'medium_local',
  'open_cloud',
  'premium',
  'moe',
];

export interface Classification {
  category: Category;
  /** 0..1 confidence in the category assignment. Low confidence triggers escalation. */
  confidence: number;
  /** Human-readable signals that drove the decision, surfaced in the UI for transparency. */
  signals: string[];
  /**
   * Rough token estimate of the latest user message (the part of a request that
   * cannot be trimmed). Conversation history is bounded separately by the
   * context assembler and never drives routing.
   */
  estimatedTokens: number;
  /** Language of the latest user message, when it could be told. */
  language?: 'et' | 'en' | 'unknown';
}

/** How the user wants the assistant to trade speed, quality and privacy. */
export type IntelligenceMode = 'auto' | 'fast' | 'balanced' | 'deep' | 'coding' | 'private';

export const INTELLIGENCE_MODES: readonly IntelligenceMode[] = ['auto', 'fast', 'balanced', 'deep', 'coding', 'private'];

/** What a model can technically do, as reported by its runtime or its catalog entry. */
export type ModelFeature = 'tools' | 'vision' | 'thinking' | 'embedding' | 'structured_output';

/** Relative suitability (0..1) for kinds of work. Curated in the catalog, or inferred — never measured intelligence. */
export interface ModelSuitability {
  general?: number;
  reasoning?: number;
  coding?: number;
  /** How well the model handles Estonian. */
  estonian?: number;
}

export interface ModelInfo {
  id: string;
  provider: string;
  tier: Tier;
  /** Context window (tokens) this model is actually run with. For local models this is sized to the hardware. */
  contextWindow: number;
  capabilities: Category[];
  /**
   * True only when inference happens on this machine. A model served
   * through a locally installed runtime but executed elsewhere (for example
   * an Ollama cloud model) is NOT local.
   */
  local: boolean;
  /** USD per million input/output tokens. 0 for local models (electricity cost is out of scope for $ routing). */
  costPerMTokIn: number;
  costPerMTokOut: number;
  /** Env var that must be set for this model to be usable, if any (local models typically have none). */
  requiresEnv?: string;

  // ---- Optional metadata (catalog, runtime discovery, user overrides) ----
  family?: string;
  /** Parameter count in billions. */
  parametersB?: number;
  /**
   * Largest context window this machine can give the model (memory and user
   * limits applied). Set by the host for local models; `contextWindow` is
   * then the window normally used, and this is how far it may grow for a
   * long request.
   */
  usableContextWindow?: number;
  quantization?: string;
  /** Size of the weights on disk (or to download), in bytes. */
  sizeBytes?: number;
  /** Largest context the model supports, as opposed to `contextWindow`, what it is run with. */
  maxContextWindow?: number;
  features?: ModelFeature[];
  suitability?: ModelSuitability;
  license?: string;
  /** Official page the metadata was taken from. */
  source?: string;
  /** Date (YYYY-MM-DD) the catalog metadata was last checked against `source`. */
  verifiedAt?: string;
  /** Where this entry came from: the shipped catalog, live discovery from a runtime, or both. */
  origin?: 'catalog' | 'discovered' | 'catalog+discovered';
  /** Short human note shown in the model manager (e.g. what the model is good for). */
  note?: string;
}

export interface ChatOptions {
  temperature?: number;
  maxTokens?: number;
  signal?: AbortSignal;
  /**
   * Context window (in tokens) the runtime should allocate for this call.
   * Only meaningful for runtimes that size the window per request (Ollama's
   * `num_ctx`); hosted APIs ignore it.
   */
  contextWindow?: number;
  /** Constrain the reply to JSON: `'json'` for any JSON, or a JSON Schema object. Ignored by adapters that cannot enforce it. */
  format?: 'json' | Record<string, unknown>;
  /** Functions the model may call. Only sent by adapters whose runtime supports tool calling. */
  tools?: ToolDefinition[];
  /** How long the runtime keeps the model in memory after this call (seconds). 0 unloads right away. Local runtimes only. */
  keepAliveSeconds?: number;
  /** CPU threads the runtime may use for this call. Local runtimes only. */
  threads?: number;
  /** Ask a reasoning-capable model to think before answering (its thinking is reported separately from the answer). */
  think?: boolean;
}

/** Durations reported by the runtime itself for one call, in milliseconds. */
export interface StreamTiming {
  /** Time spent loading the model into memory (0 when it was already loaded). */
  loadMs?: number;
  promptEvalMs?: number;
  evalMs?: number;
  totalMs?: number;
}

export interface StreamChunk {
  delta: string;
  done: boolean;
  finishReason?: 'stop' | 'length' | 'error';
  /** Populated on the terminal chunk when the provider reports usage. */
  usage?: { promptTokens: number; completionTokens: number };
  /** Reasoning text a thinking model produced, kept apart from the answer. */
  thinking?: string;
  toolCalls?: ToolCall[];
  /** Populated on the terminal chunk by runtimes that report their own timings. */
  timing?: StreamTiming;
}

export interface ChatParams {
  model: string;
  messages: Message[];
  options?: ChatOptions;
}

/**
 * The single interface every LLM backend must implement. Adding a new
 * provider (a new frontier API, a new local runtime) means writing one
 * class that satisfies this contract — nothing else in the system changes.
 */
export interface ProviderAdapter {
  readonly id: string;
  /** Whether this adapter is currently usable (key present / endpoint reachable). Cheap, sync, no network call. */
  isConfigured(): boolean;
  /**
   * Live discovery of model IDs actually reachable at this endpoint right
   * now (e.g. Ollama's locally-pulled models, or a provider's /models
   * list). Used for connection-testing and the settings UI — routing
   * decisions always use the static config/models.yaml registry, never
   * this, so routing stays deterministic and testable without network I/O.
   */
  discoverModels(): Promise<string[]>;
  chat(params: ChatParams): AsyncIterable<StreamChunk>;
  /** What this adapter genuinely supports. Absent means: streaming chat only. */
  readonly supports?: ProviderSupport;
  /** Cheap live check that the endpoint answers. Never throws. */
  health?(): Promise<ProviderHealth>;
}

/** Capabilities an adapter actually implements against its backend — not what the backend might do in theory. */
export interface ProviderSupport {
  structuredOutput: boolean;
  tools: boolean;
  images: boolean;
  /** The runtime sizes its context window per request. */
  contextControl: boolean;
  /** Models can be loaded, unloaded, pulled and removed through this adapter's runtime. */
  modelManagement: boolean;
  embeddings: boolean;
}

export interface ProviderHealth {
  ok: boolean;
  /** Round-trip time of the health probe. */
  latencyMs?: number;
  version?: string;
  /** Why the endpoint is not usable, in plain words. */
  detail?: string;
}

/** Pluggable embedding backend for semantic memory and RAG. */
export interface EmbeddingProvider {
  readonly id: string;
  /** Embedding model name. Vectors from different models are not comparable, so this is stored with every vector. */
  readonly model: string;
  readonly dimensions: number;
  isConfigured(): boolean;
  embed(texts: string[]): Promise<number[][]>;
}

export interface RoutingDecision {
  model: ModelInfo;
  category: Category;
  confidence: number;
  tier: Tier;
  escalated: boolean;
  reasoning: string[];
  /** The mode the decision was made under. */
  mode?: IntelligenceMode;
  /** Language detected in the latest user message. */
  language?: 'et' | 'en' | 'unknown';
  /** True when the user picked this model explicitly. */
  explicit?: boolean;
  /** Something the user must be told, e.g. that their explicit model choice could not be honoured. */
  notice?: string;
}

/**
 * Why no model could be chosen:
 *  - `none`: nothing capable is installed/configured.
 *  - `resources`: capable models exist, but none fits this machine's memory budget.
 *  - `unhealthy`: capable models exist, but each one recently failed repeatedly and is in a cool-down.
 *  - `privacy`: capable models exist, but only hosted ones, and local-only mode is on.
 */
export type NoModelReason = 'none' | 'resources' | 'unhealthy' | 'privacy';

export class NoCapableModelError extends Error {
  readonly reason: NoModelReason;
  readonly category: Category;
  /** Models that were ruled out by `reason` (empty for `none`). */
  readonly blocked: string[];

  constructor(category: Category, reason: NoModelReason = 'none', blocked: string[] = []) {
    super(
      reason === 'none'
        ? `No configured provider has a model capable of handling category "${category}".`
        : `No usable model for category "${category}" (${reason}): ${blocked.join(', ')}`,
    );
    this.name = 'NoCapableModelError';
    this.reason = reason;
    this.category = category;
    this.blocked = blocked;
  }
}

export const MEMORY_KINDS = ['fact', 'preference', 'project', 'goal', 'summary', 'entity_relation', 'decision', 'task', 'event', 'procedure'] as const;
export type MemoryKind = (typeof MEMORY_KINDS)[number];

/**
 * The stored memory layers. Working memory — recent messages, current
 * instructions, task progress — is the assembled prompt and is never stored.
 */
export const MEMORY_LAYERS = ['episodic', 'semantic', 'procedural', 'project', 'personal'] as const;
export type MemoryLayer = (typeof MEMORY_LAYERS)[number];

/**
 * Who a memory's content comes from.
 *
 *  - `user_explicit`  the user asked for it to be remembered (a command, the Memory Center) or stated a standing rule in their own words;
 *  - `user_confirmed` the user confirmed it (in the Memory Center, or by agreeing to a question the assistant asked);
 *  - `user_stated`    the words are in a message the user wrote, but nobody asked for them to be kept — observed, not confirmed;
 *  - `tool_verified`  established by the application from the result of a tool it ran (a file hash, an exit code, a commit);
 *  - `inferred`       a conclusion a model drew from what the user said;
 *  - `assistant`      something only the assistant said;
 *  - `external`       from a file, an import or another program;
 *  - `system`         compiled by the application from other memories.
 *
 * Only the first two are confirmed. See docs/MEMORY.md, "Confirmation policy".
 */
export const MEMORY_PROVENANCES = ['user_explicit', 'user_confirmed', 'user_stated', 'tool_verified', 'inferred', 'assistant', 'external', 'system'] as const;
export type MemoryProvenance = (typeof MEMORY_PROVENANCES)[number];

export type MemoryCreatedBy = 'manual' | 'command' | 'extraction' | 'import' | 'system';
export type MemorySensitivity = 'normal' | 'personal' | 'sensitive';
export type MemoryLongevity = 'short' | 'medium' | 'long' | 'permanent';
/** `pending` waits for the user's approval and is never placed in a prompt. */
export type MemoryConfirmation = 'confirmed' | 'unconfirmed' | 'pending';
/** Only `current` is presented as true now; the others are history. */
export type MemoryStatus = 'current' | 'superseded' | 'archived' | 'merged';
export type TaskState = 'open' | 'in_progress' | 'blocked' | 'done';

/** A stored memory with everything known about where it came from and whether it still holds. */
export interface MemoryRecord {
  id: string;
  ownerId: string;
  kind: MemoryKind;
  layer: MemoryLayer;
  subject?: string;
  /** The property of the subject this states; subject + attribute identify a slot that holds one current value. */
  attribute?: string;
  content: string;
  projectId?: string;
  conversationId?: string;
  sourceMessageId?: string;
  provenance: MemoryProvenance;
  createdBy: MemoryCreatedBy;
  createdAt: number;
  updatedAt: number;
  verifiedAt?: number;
  lastAccessedAt: number;
  confidence: number;
  /** Importance in [0,1]. */
  importance: number;
  sensitivity: MemorySensitivity;
  longevity: MemoryLongevity;
  confirmation: MemoryConfirmation;
  status: MemoryStatus;
  replacedBy?: string;
  validFrom?: number;
  validTo?: number;
  pinned: boolean;
  allowInIsolated: boolean;
  version: number;
  taskState?: TaskState;
  conflictWith?: string;
  /** 'indexed' for the current embedding model, 'pending', or 'failed' (keyword search still finds it). */
  embeddingStatus: 'indexed' | 'pending' | 'failed';
  useCount: number;
}

export interface MemoryItem {
  id: string;
  kind: MemoryKind;
  content: string;
  /** Embedding vector, absent when no EmbeddingProvider is configured (degraded mode). */
  embedding?: number[];
  /** `provider:model` that produced `embedding`. Absent on vectors written before this was tracked. */
  embeddingModel?: string;
  createdAt: number;
  lastAccessedAt: number;
  /** Automatic importance score in [0,1], used for pruning low-value memories. */
  score: number;
  conversationId?: string;
}

/**
 * Long-term memory storage, pluggable independent of which vector index or
 * database backs it. The default implementation (packages/memory) uses
 * SQLite with brute-force cosine similarity, which is genuinely fast enough
 * for a single user's memory store up to tens of thousands of items — no
 * external vector DB required to run locally.
 */
export interface MemoryQuery {
  /** The text being searched for (normally the latest user message). */
  text: string;
  /** Embedding of `text`, when an embedding provider is available. */
  embedding?: number[];
  /** `provider:model` that produced `embedding`; only vectors from the same model are compared against it. */
  embeddingModel?: string;
  limit: number;
}

export interface MemoryStore {
  upsert(item: MemoryItem): Promise<void>;
  /**
   * Hybrid retrieval: semantic search over items that have a comparable
   * vector, combined with keyword search over every item. Items without an
   * embedding (not indexed yet, or indexing failed) therefore stay
   * discoverable, and retrieval still works with no embedding provider at all.
   */
  retrieve(query: MemoryQuery): Promise<MemoryItem[]>;
  /** Semantic search by a precomputed query embedding. Returns items sorted by similarity. */
  search(queryEmbedding: number[], limit: number): Promise<MemoryItem[]>;
  /** Keyword search; works with no EmbeddingProvider configured. */
  searchByKeyword(query: string, limit: number): Promise<MemoryItem[]>;
  get(id: string): Promise<MemoryItem | undefined>;
  all(): Promise<MemoryItem[]>;
  remove(id: string): Promise<void>;
  /** Deletes items scoring below the retention threshold; returns count removed. */
  prune(minScore: number): Promise<number>;
}
