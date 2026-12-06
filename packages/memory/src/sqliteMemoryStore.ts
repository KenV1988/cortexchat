import { createHash, randomUUID } from 'node:crypto';
import type { Db } from '@cortexchat/db';
import { LOCAL_OWNER, memoryEvents, memoryItems, memorySources, memorySuppressions, memoryVersions, messageMemories } from '@cortexchat/db';
import {
  MEMORY_STOPWORDS,
  normalizeForHash,
  significantStems,
  significantStemVariants,
  stemSearchVariants,
  analyzeQueryTerms,
  stemJaccard,
  tokenizeWords,
  type MemoryConfirmation,
  type MemoryCreatedBy,
  type MemoryItem,
  type MemoryKind,
  type MemoryLayer,
  type MemoryLongevity,
  type MemoryProvenance,
  type MemoryQuery,
  type MemoryRecord,
  type MemorySensitivity,
  type MemoryStatus,
  type MemoryStore,
  type TaskState,
} from '@cortexchat/core';
import { and, desc, eq, inArray, isNull, lt, ne, or, sql, type SQL } from 'drizzle-orm';
import { decayedScore, scoreMemoryItem } from './scoring.js';

type Row = typeof memoryItems.$inferSelect;

/** Items that failed to embed this many times in a row are left to keyword search until reindexed. */
export const MAX_EMBEDDING_ATTEMPTS = 5;

/** Vectors kept in memory for meaning search. Beyond this, the most important and most recently used are kept. */
export const MAX_CACHED_VECTORS = 60_000;

function cosineSimilarity(a: ArrayLike<number>, b: ArrayLike<number>): number {
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i++) {
    const ai = a[i] ?? 0;
    const bi = b[i] ?? 0;
    dot += ai * bi;
    normA += ai * ai;
    normB += bi * bi;
  }
  if (normA === 0 || normB === 0) return 0;
  return dot / (Math.sqrt(normA) * Math.sqrt(normB));
}

function parseEmbedding(raw: string | null): number[] | undefined {
  if (!raw) return undefined;
  try {
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? (parsed as number[]) : undefined;
  } catch {
    return undefined;
  }
}

function vectorToBuffer(vector: number[]): Buffer {
  const floats = Float32Array.from(vector);
  return Buffer.from(floats.buffer, floats.byteOffset, floats.byteLength);
}

function bufferToVector(buffer: Buffer): Float32Array {
  // Copy: the buffer may be a view into a pooled allocation that is not 4-byte aligned.
  const copy = new Uint8Array(buffer.byteLength);
  copy.set(buffer);
  return new Float32Array(copy.buffer, 0, Math.floor(copy.byteLength / 4));
}

/** The vector stored for a row, whichever column holds it. */
function rowVector(row: Pick<Row, 'vector' | 'embedding'>): Float32Array | undefined {
  if (row.vector && row.vector.byteLength >= 4) return bufferToVector(row.vector);
  const legacy = parseEmbedding(row.embedding);
  return legacy && legacy.length > 0 ? Float32Array.from(legacy) : undefined;
}

function rowToItem(row: Row): MemoryItem {
  const vector = rowVector(row);
  return {
    id: row.id,
    kind: row.kind as MemoryItem['kind'],
    content: row.content,
    ...(vector ? { embedding: Array.from(vector) } : {}),
    ...(row.embeddingModel ? { embeddingModel: row.embeddingModel } : {}),
    createdAt: row.createdAt,
    lastAccessedAt: row.lastAccessedAt,
    score: row.score,
    ...(row.conversationId ? { conversationId: row.conversationId } : {}),
  };
}

function rowToRecord(row: Row, modelKey?: string): MemoryRecord {
  const hasVector = Boolean(row.vector || row.embedding);
  const embeddingStatus: MemoryRecord['embeddingStatus'] =
    hasVector && (!modelKey || row.embeddingModel === modelKey || !row.embeddingModel)
      ? 'indexed'
      : row.embeddingAttempts >= MAX_EMBEDDING_ATTEMPTS
        ? 'failed'
        : 'pending';
  return {
    id: row.id,
    ownerId: row.ownerId,
    kind: row.kind as MemoryKind,
    layer: row.layer as MemoryLayer,
    ...(row.subject ? { subject: row.subject } : {}),
    ...(row.attribute ? { attribute: row.attribute } : {}),
    content: row.content,
    ...(row.projectId ? { projectId: row.projectId } : {}),
    ...(row.conversationId ? { conversationId: row.conversationId } : {}),
    ...(row.sourceMessageId ? { sourceMessageId: row.sourceMessageId } : {}),
    provenance: row.provenance as MemoryProvenance,
    createdBy: row.createdBy as MemoryCreatedBy,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt ?? row.createdAt,
    ...(row.verifiedAt ? { verifiedAt: row.verifiedAt } : {}),
    lastAccessedAt: row.lastAccessedAt,
    confidence: row.confidence,
    importance: row.score,
    sensitivity: row.sensitivity as MemorySensitivity,
    longevity: row.longevity as MemoryLongevity,
    confirmation: row.confirmation as MemoryConfirmation,
    status: row.status as MemoryStatus,
    ...(row.replacedBy ? { replacedBy: row.replacedBy } : {}),
    ...(row.validFrom ? { validFrom: row.validFrom } : {}),
    ...(row.validTo ? { validTo: row.validTo } : {}),
    pinned: row.pinned,
    allowInIsolated: row.allowInIsolated,
    version: row.version,
    ...(row.taskState ? { taskState: row.taskState as TaskState } : {}),
    ...(row.conflictWith ? { conflictWith: row.conflictWith } : {}),
    embeddingStatus,
    useCount: row.useCount,
  };
}

/** Significant words of a free-text query, lower-cased, de-duplicated, stopwords removed. */
export function extractKeywords(query: string): string[] {
  return [...new Set(query.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? [])].filter((w) => !MEMORY_STOPWORDS.has(w));
}

/** Hash of a statement's normalised words: equal for texts that differ only in case, accents and punctuation. */
export function contentHash(text: string): string {
  return createHash('sha256').update(normalizeForHash(text)).digest('hex').slice(0, 32);
}

const SUPPRESSION_SALT = 'cortexchat-suppression-v1:';
/** Cosine similarity at or above which a new memory counts as a rewording of a forgotten one. */
export const SUPPRESSION_SIMILARITY = 0.93;
function wordHash(stemmed: string): string {
  return createHash('sha256').update(SUPPRESSION_SALT + stemmed).digest('hex').slice(0, 16);
}

export interface EmbeddingIndexStatus {
  total: number;
  /** Items whose vector matches the current embedding model. */
  indexed: number;
  /** Items with no vector, or a vector from a different model, that will still be attempted. */
  pending: number;
  /** Items that hit the attempt limit; searchable by keyword only until a reindex. */
  failed: number;
}

export interface NewMemory {
  id?: string;
  kind: MemoryKind;
  content: string;
  layer?: MemoryLayer;
  subject?: string;
  attribute?: string;
  projectId?: string;
  conversationId?: string;
  sourceMessageId?: string;
  /** The words in the source message the memory was taken from. */
  quote?: string;
  provenance?: MemoryProvenance;
  createdBy?: MemoryCreatedBy;
  confidence?: number;
  importance?: number;
  sensitivity?: MemorySensitivity;
  longevity?: MemoryLongevity;
  confirmation?: MemoryConfirmation;
  pinned?: boolean;
  allowInIsolated?: boolean;
  taskState?: TaskState;
  validFrom?: number;
  createdAt?: number;
}

export interface MemoryPatch {
  content?: string;
  kind?: MemoryKind;
  layer?: MemoryLayer;
  subject?: string | null;
  attribute?: string | null;
  projectId?: string | null;
  confidence?: number;
  importance?: number;
  sensitivity?: MemorySensitivity;
  longevity?: MemoryLongevity;
  confirmation?: MemoryConfirmation;
  provenance?: MemoryProvenance;
  pinned?: boolean;
  allowInIsolated?: boolean;
  taskState?: TaskState | null;
  status?: MemoryStatus;
  replacedBy?: string | null;
  validTo?: number | null;
  conflictWith?: string | null;
  verifiedAt?: number;
}

export type ChangeAuthor = 'user' | 'command' | 'extraction' | 'consolidation' | 'import';

export interface MemoryListFilter {
  /** Free text; matched through the full-text index (stems, both languages). */
  query?: string;
  kinds?: MemoryKind[];
  layers?: MemoryLayer[];
  /** A project id, or `null` for memories that belong to no project. */
  projectId?: string | null;
  statuses?: MemoryStatus[];
  confirmations?: MemoryConfirmation[];
  provenances?: MemoryProvenance[];
  pinned?: boolean;
  /** Only memories flagged as disagreeing with another one. */
  conflictsOnly?: boolean;
  conversationId?: string;
  limit?: number;
  offset?: number;
}

export interface MemorySource {
  id: string;
  memoryId: string;
  conversationId?: string;
  messageId?: string;
  quote?: string;
  createdAt: number;
}

export interface MemoryVersion {
  version: number;
  snapshot: Record<string, unknown>;
  changedAt: number;
  changedBy: string;
  reason?: string;
}

export interface MemoryEvent {
  id: string;
  type: string;
  memoryId?: string;
  relatedId?: string;
  detail: Record<string, unknown>;
  createdAt: number;
}

interface VectorCache {
  modelKey: string;
  ids: string[];
  vectors: Float32Array[];
  position: Map<string, number>;
  /** True when more vectors exist than the cache holds. */
  truncated: boolean;
}

const SNAPSHOT_FIELDS = [
  'kind',
  'layer',
  'subject',
  'attribute',
  'content',
  'projectId',
  'confidence',
  'score',
  'sensitivity',
  'longevity',
  'confirmation',
  'provenance',
  'status',
  'replacedBy',
  'validFrom',
  'validTo',
  'pinned',
  'allowInIsolated',
  'taskState',
  'conflictWith',
] as const;

/** Builds a full-text MATCH expression: any of the stems as a prefix, any of the phrases exactly. */
export function buildFtsQuery(stems: string[], phrases: string[][] = []): string {
  const parts: string[] = [];
  for (const s of stems) if (/^[\p{L}\p{N}]+$/u.test(s)) parts.push(`"${s}"*`);
  for (const phrase of phrases) {
    const words = phrase.filter((w) => /^[\p{L}\p{N}]+$/u.test(w));
    if (words.length > 0) parts.push(`"${words.join(' ')}"`);
  }
  return parts.join(' OR ');
}

/**
 * Long-term memory in SQLite: structured records with provenance, history
 * and sources; a full-text index for keyword and identifier search; vectors
 * for meaning search, compared in process.
 *
 * Writing never depends on embedding: a memory is stored (and found by
 * keyword) immediately, and its vector is added later by the embedding
 * indexer. A failed or missing embedding backend cannot lose or hide one.
 *
 * Every query is limited to one owner. A local install has a single owner;
 * the parameter is the boundary a multi-user deployment would build on.
 */
export class SqliteMemoryStore implements MemoryStore {
  private vectorCache: VectorCache | undefined;
  /** Bumped on every write; lets callers cache retrieval results safely. */
  private writeEpoch = 0;

  constructor(
    private readonly db: Db,
    readonly ownerId: string = LOCAL_OWNER,
    private readonly now: () => number = Date.now,
  ) {}

  /** A number that changes whenever any memory is written, edited or removed. */
  get epoch(): number {
    return this.writeEpoch;
  }

  private touchEpoch(): void {
    this.writeEpoch++;
  }

  private owned(...conditions: Array<SQL | undefined>): SQL {
    return and(eq(memoryItems.ownerId, this.ownerId), ...conditions.filter((c): c is SQL => Boolean(c))) as SQL;
  }

  // -------------------------------------------------------------------------
  // Legacy MemoryStore interface (kept: summaries and older callers use it)
  // -------------------------------------------------------------------------

  async upsert(item: MemoryItem, extra: { projectId?: string | null } = {}): Promise<void> {
    const vector = item.embedding ? vectorToBuffer(item.embedding) : null;
    const embeddingModel = item.embedding ? (item.embeddingModel ?? null) : null;
    const now = this.now();
    const isSummary = item.kind === 'summary';
    this.db
      .insert(memoryItems)
      .values({
        id: item.id,
        ownerId: this.ownerId,
        kind: item.kind,
        content: item.content,
        embedding: null,
        vector,
        embeddingModel,
        embeddingAttempts: 0,
        createdAt: item.createdAt,
        updatedAt: now,
        lastAccessedAt: item.lastAccessedAt,
        score: item.score,
        conversationId: item.conversationId ?? null,
        projectId: extra.projectId ?? null,
        contentHash: contentHash(item.content),
        layer: isSummary ? 'episodic' : item.kind === 'preference' || item.kind === 'goal' ? 'personal' : item.kind === 'project' ? 'project' : 'semantic',
        provenance: isSummary ? 'system' : 'user_explicit',
        createdBy: isSummary ? 'system' : 'manual',
        confirmation: isSummary ? 'unconfirmed' : 'confirmed',
      })
      .onConflictDoUpdate({
        target: memoryItems.id,
        set: {
          kind: item.kind,
          content: item.content,
          // Content may have changed, so a vector that was not supplied with
          // this write is no longer trustworthy: clear it and let the indexer rebuild it.
          embedding: null,
          vector,
          embeddingModel,
          embeddingAttempts: 0,
          lastAccessedAt: item.lastAccessedAt,
          updatedAt: now,
          score: item.score,
          ...(extra.projectId !== undefined ? { projectId: extra.projectId } : {}),
          contentHash: contentHash(item.content),
        },
      })
      .run();
    this.vectorCacheSet(item.id, vector ? Float32Array.from(item.embedding ?? []) : undefined, embeddingModel);
    this.touchEpoch();
  }

  /**
   * Simple hybrid lookup (keyword + vector, rank fusion) over memories that
   * hold now. The chat pipeline uses the richer `MemoryRetriever`; this
   * stays for callers that only need "what matches this text".
   */
  async retrieve(query: MemoryQuery): Promise<MemoryItem[]> {
    const rows = this.db
      .select()
      .from(memoryItems)
      .where(this.owned(eq(memoryItems.status, 'current'), ne(memoryItems.confirmation, 'pending')))
      .all();
    const keywords = extractKeywords(query.text);
    const queryEmbedding = query.embedding && query.embedding.length > 0 ? query.embedding : undefined;

    const semantic: Array<{ row: Row; value: number }> = [];
    const keyword: Array<{ row: Row; value: number }> = [];

    for (const row of rows) {
      if (queryEmbedding) {
        // Only compare vectors from the same embedding space. Vectors written
        // before the model was tracked (embeddingModel NULL) are accepted when
        // their dimensions match, so existing data keeps working until reindexed.
        const comparable = !row.embeddingModel || !query.embeddingModel || row.embeddingModel === query.embeddingModel;
        const vector = comparable ? rowVector(row) : undefined;
        if (vector && vector.length === queryEmbedding.length) {
          semantic.push({ row, value: cosineSimilarity(queryEmbedding, vector) });
        }
      }
      if (keywords.length > 0) {
        const content = row.content.toLowerCase();
        const hits = keywords.filter((w) => content.includes(w)).length;
        if (hits > 0) keyword.push({ row, value: hits / keywords.length });
      }
    }

    // Reciprocal rank fusion: similarity and keyword overlap are on different
    // scales, so ranks — not raw scores — are combined.
    const RRF_K = 60;
    const fused = new Map<string, { row: Row; score: number }>();
    for (const ranking of [semantic, keyword]) {
      ranking
        .sort((a, b) => b.value - a.value || b.row.score - a.row.score)
        .forEach(({ row }, rank) => {
          const entry = fused.get(row.id) ?? { row, score: 0 };
          entry.score += 1 / (RRF_K + rank + 1);
          fused.set(row.id, entry);
        });
    }

    const top = [...fused.values()].sort((a, b) => b.score - a.score || b.row.score - a.row.score).slice(0, query.limit);
    this.touch(top.map((s) => s.row.id));
    return top.map((s) => rowToItem(s.row));
  }

  async search(queryEmbedding: number[], limit: number): Promise<MemoryItem[]> {
    const rows = this.db.select().from(memoryItems).where(this.owned()).all();
    const scored = rows
      .map((row) => ({ row, vector: rowVector(row) }))
      .filter((r): r is { row: Row; vector: Float32Array } => r.vector?.length === queryEmbedding.length)
      .map(({ row, vector }) => ({ row, similarity: cosineSimilarity(queryEmbedding, vector) }))
      .sort((a, b) => b.similarity - a.similarity)
      .slice(0, limit);
    this.touch(scored.map((s) => s.row.id));
    return scored.map((s) => rowToItem(s.row));
  }

  async searchByKeyword(query: string, limit: number): Promise<MemoryItem[]> {
    return this.retrieve({ text: query, limit });
  }

  async get(id: string): Promise<MemoryItem | undefined> {
    const row = this.row(id);
    return row ? rowToItem(row) : undefined;
  }

  async all(): Promise<MemoryItem[]> {
    return this.db.select().from(memoryItems).where(this.owned()).all().map(rowToItem);
  }

  /** Removes a memory outright. Prefer `delete`, which also records the event and can stop it being relearned. */
  async remove(id: string): Promise<void> {
    this.delete(id);
  }

  /**
   * Archives memories whose importance has decayed below the threshold.
   * Nothing is deleted: an archived memory can be restored. Pinned,
   * explicitly saved and confirmed memories are never archived this way.
   */
  async prune(minScore: number): Promise<number> {
    const now = this.now();
    const rows = this.db
      .select()
      .from(memoryItems)
      .where(this.owned(eq(memoryItems.status, 'current'), eq(memoryItems.pinned, false)))
      .all()
      .filter((r) => r.provenance !== 'user_explicit' && r.provenance !== 'user_confirmed' && r.confirmation !== 'confirmed')
      .filter((r) => decayedScore(r.score, r.lastAccessedAt, now) < minScore);
    for (const row of rows) this.archive(row.id, 'low value and unused', 'consolidation');
    return rows.length;
  }

  // -------------------------------------------------------------------------
  // Structured records
  // -------------------------------------------------------------------------

  private row(id: string): Row | undefined {
    return this.db.select().from(memoryItems).where(this.owned(eq(memoryItems.id, id))).get();
  }

  getRecord(id: string, modelKey?: string): MemoryRecord | undefined {
    const row = this.row(id);
    return row ? rowToRecord(row, modelKey) : undefined;
  }

  getMany(ids: string[], modelKey?: string): MemoryRecord[] {
    if (ids.length === 0) return [];
    const out: MemoryRecord[] = [];
    for (let i = 0; i < ids.length; i += 400) {
      const rows = this.db
        .select()
        .from(memoryItems)
        .where(this.owned(inArray(memoryItems.id, ids.slice(i, i + 400))))
        .all();
      out.push(...rows.map((r) => rowToRecord(r, modelKey)));
    }
    return out;
  }

  /** Stores a new memory together with its source reference. Never embeds: the indexer does that later. */
  create(input: NewMemory): MemoryRecord {
    const now = input.createdAt ?? this.now();
    const id = input.id ?? randomUUID();
    const content = input.content.trim();
    this.db.transaction((tx) => {
      tx.insert(memoryItems)
        .values({
          id,
          ownerId: this.ownerId,
          kind: input.kind,
          layer: input.layer ?? 'semantic',
          subject: input.subject?.trim() || null,
          attribute: input.attribute?.trim() || null,
          content,
          projectId: input.projectId ?? null,
          conversationId: input.conversationId ?? null,
          sourceMessageId: input.sourceMessageId ?? null,
          provenance: input.provenance ?? 'user_explicit',
          createdBy: input.createdBy ?? 'manual',
          confidence: clamp01(input.confidence ?? 1),
          score: clamp01(input.importance ?? scoreMemoryItem(input.kind, content)),
          sensitivity: input.sensitivity ?? 'normal',
          longevity: input.longevity ?? 'long',
          confirmation: input.confirmation ?? 'confirmed',
          status: 'current',
          pinned: input.pinned ?? false,
          allowInIsolated: input.allowInIsolated ?? false,
          taskState: input.taskState ?? null,
          validFrom: input.validFrom ?? now,
          version: 1,
          createdAt: now,
          updatedAt: now,
          verifiedAt: now,
          lastAccessedAt: now,
          contentHash: contentHash(content),
        })
        .run();
      if (input.conversationId || input.sourceMessageId || input.quote) {
        tx.insert(memorySources)
          .values({
            id: randomUUID(),
            memoryId: id,
            conversationId: input.conversationId ?? null,
            messageId: input.sourceMessageId ?? null,
            quote: input.quote?.slice(0, 1000) ?? null,
            createdAt: now,
          })
          .run();
      }
    });
    this.touchEpoch();
    return this.getRecord(id)!;
  }

  /**
   * Changes a memory. The state before the change is kept as a version, so
   * every edit — by the user or by a background job — can be inspected and
   * undone.
   */
  update(id: string, patch: MemoryPatch, by: ChangeAuthor, reason?: string): MemoryRecord | undefined {
    const before = this.row(id);
    if (!before) return undefined;
    const now = this.now();
    const set: Partial<typeof memoryItems.$inferInsert> = { updatedAt: now };
    const contentChanged = patch.content !== undefined && patch.content.trim() !== before.content;
    if (patch.content !== undefined) set.content = patch.content.trim();
    if (patch.kind !== undefined) set.kind = patch.kind;
    if (patch.layer !== undefined) set.layer = patch.layer;
    if (patch.subject !== undefined) set.subject = patch.subject?.trim() || null;
    if (patch.attribute !== undefined) set.attribute = patch.attribute?.trim() || null;
    if (patch.projectId !== undefined) set.projectId = patch.projectId;
    if (patch.confidence !== undefined) set.confidence = clamp01(patch.confidence);
    if (patch.importance !== undefined) set.score = clamp01(patch.importance);
    if (patch.sensitivity !== undefined) set.sensitivity = patch.sensitivity;
    if (patch.longevity !== undefined) set.longevity = patch.longevity;
    if (patch.confirmation !== undefined) set.confirmation = patch.confirmation;
    if (patch.provenance !== undefined) set.provenance = patch.provenance;
    if (patch.pinned !== undefined) set.pinned = patch.pinned;
    if (patch.allowInIsolated !== undefined) set.allowInIsolated = patch.allowInIsolated;
    if (patch.taskState !== undefined) set.taskState = patch.taskState;
    if (patch.status !== undefined) set.status = patch.status;
    if (patch.replacedBy !== undefined) set.replacedBy = patch.replacedBy;
    if (patch.validTo !== undefined) set.validTo = patch.validTo;
    if (patch.conflictWith !== undefined) set.conflictWith = patch.conflictWith;
    if (patch.verifiedAt !== undefined) set.verifiedAt = patch.verifiedAt;
    if (contentChanged) {
      set.contentHash = contentHash(patch.content!);
      // The old vector describes the old text.
      set.vector = null;
      set.embedding = null;
      set.embeddingModel = null;
      set.embeddingAttempts = 0;
    }
    set.version = before.version + 1;

    const snapshot: Record<string, unknown> = {};
    for (const field of SNAPSHOT_FIELDS) snapshot[field] = before[field];

    this.db.transaction((tx) => {
      tx.insert(memoryVersions)
        .values({ id: randomUUID(), memoryId: id, version: before.version, snapshot: JSON.stringify(snapshot), changedAt: now, changedBy: by, reason: reason ?? null })
        .run();
      tx.update(memoryItems).set(set).where(eq(memoryItems.id, id)).run();
    });
    if (contentChanged || (patch.status !== undefined && patch.status !== before.status)) this.vectorCacheSet(id, undefined, null);
    if (patch.status === 'current' && !contentChanged) this.vectorCache = undefined;
    this.touchEpoch();
    return this.getRecord(id);
  }

  /**
   * Deletes a memory with everything derived from it: its vector, its entry
   * in the full-text index, its versions, sources and graph links. The audit
   * trail keeps the fact that something was deleted, not what it said.
   *
   * With `suppress`, a signature of the text is kept (hashes only) so the
   * same information is not learned again from conversations that are still
   * stored.
   */
  delete(id: string, options: { suppress?: boolean; by?: ChangeAuthor } = {}): boolean {
    const row = this.row(id);
    if (!row) return false;
    const now = this.now();
    this.db.transaction((tx) => {
      if (options.suppress) {
        // The forgotten text itself is not kept: word hashes for the deterministic check, and — when the memory
        // had one — its vector, so that a reworded version can be recognised later (see suppressedBySimilarity).
        const vector = rowVector(row);
        tx.insert(memorySuppressions)
          .values({
            id: randomUUID(),
            ownerId: this.ownerId,
            signature: JSON.stringify(suppressionSignature(row.content)),
            conversationId: null,
            createdAt: now,
            ...(vector && row.embeddingModel ? { vector: Buffer.from(vector.buffer, vector.byteOffset, vector.byteLength), vectorModel: row.embeddingModel } : {}),
          })
          .run();
      }
      // Memories that pointed at this one as their replacement lose the pointer, not their content.
      tx.update(memoryItems).set({ replacedBy: null }).where(eq(memoryItems.replacedBy, id)).run();
      tx.update(memoryItems).set({ conflictWith: null }).where(eq(memoryItems.conflictWith, id)).run();
      tx.delete(memoryItems).where(eq(memoryItems.id, id)).run();
      tx.insert(memoryEvents)
        .values({
          id: randomUUID(),
          ownerId: this.ownerId,
          type: 'delete',
          memoryId: id,
          detail: JSON.stringify({ by: options.by ?? 'user', kind: row.kind, suppressed: Boolean(options.suppress) }),
          createdAt: now,
        })
        .run();
    });
    this.vectorCacheSet(id, undefined, null);
    this.touchEpoch();
    return true;
  }

  /** Remembers (as word hashes only) that this information must not be stored again. */
  addSuppression(text: string, conversationId?: string): void {
    const signature = suppressionSignature(text);
    if (signature.length === 0) return;
    this.db
      .insert(memorySuppressions)
      .values({ id: randomUUID(), ownerId: this.ownerId, signature: JSON.stringify(signature), conversationId: conversationId ?? null, createdAt: this.now() })
      .run();
  }

  /** Whether the user asked for this information (or something that says the same) to be forgotten. */
  isSuppressed(text: string): boolean {
    // Both the current stems and the ending-rule stems: a signature stored before a word was added to the irregular-form table still matches.
    const hashes = new Set(significantStemVariants(text).map(wordHash));
    if (hashes.size === 0) return false;
    const rows = this.db.select({ signature: memorySuppressions.signature }).from(memorySuppressions).where(eq(memorySuppressions.ownerId, this.ownerId)).all();
    for (const row of rows) {
      let signature: string[];
      try {
        signature = JSON.parse(row.signature) as string[];
      } catch {
        continue;
      }
      if (signature.length === 0) continue;
      const hits = signature.filter((h) => hashes.has(h)).length;
      // Most of the forgotten statement's words are present: it is the same information, perhaps rephrased.
      if (hits / signature.length >= 0.7 && hits >= Math.min(2, signature.length)) return true;
    }
    return false;
  }

  /**
   * Whether a vector is close enough to the vector of something the user
   * asked to forget to count as the same information in other words.
   *
   * Bounded on purpose: only vectors from the same embedding model are
   * compared, only forgotten memories that had a vector take part, and the
   * threshold is high. It catches close rewordings; it does not and cannot
   * recognise every paraphrase.
   */
  suppressedBySimilarity(vector: ArrayLike<number>, modelKey: string, threshold = SUPPRESSION_SIMILARITY): boolean {
    const rows = this.db
      .select({ vector: memorySuppressions.vector })
      .from(memorySuppressions)
      .where(and(eq(memorySuppressions.ownerId, this.ownerId), eq(memorySuppressions.vectorModel, modelKey)))
      .all();
    for (const row of rows) {
      if (!row.vector) continue;
      const stored = bufferToVector(row.vector as Buffer);
      if (stored.length === vector.length && cosineSimilarity(vector, stored) >= threshold) return true;
    }
    return false;
  }

  suppressionCount(): number {
    return this.db.select({ n: sql<number>`count(*)` }).from(memorySuppressions).where(eq(memorySuppressions.ownerId, this.ownerId)).get()?.n ?? 0;
  }

  clearSuppressions(): number {
    return this.db.delete(memorySuppressions).where(eq(memorySuppressions.ownerId, this.ownerId)).run().changes;
  }

  // ---- Status changes: each one is recorded and reversible ----

  /** Marks `oldId` as no longer true, replaced by `newId`. The old memory stays as history. */
  supersede(oldId: string, newId: string, by: ChangeAuthor, reason?: string): void {
    const at = this.now();
    this.update(oldId, { status: 'superseded', replacedBy: newId, validTo: at, conflictWith: null }, by, reason ?? 'replaced by newer information');
    this.logEvent('supersede', oldId, newId, { by, ...(reason ? { reason } : {}) });
  }

  /** Folds a duplicate into the memory that stays. Its sources move across; the duplicate is kept, marked merged. */
  merge(duplicateId: string, keepId: string, by: ChangeAuthor): void {
    if (duplicateId === keepId) return;
    const moved = this.sources(duplicateId).map((s) => s.id);
    this.db.update(memorySources).set({ memoryId: keepId }).where(eq(memorySources.memoryId, duplicateId)).run();
    this.update(duplicateId, { status: 'merged', replacedBy: keepId }, by, 'duplicate');
    this.logEvent('merge', duplicateId, keepId, { by, movedSources: moved });
  }

  archive(id: string, reason: string, by: ChangeAuthor): void {
    this.update(id, { status: 'archived' }, by, reason);
    this.logEvent('archive', id, undefined, { by, reason });
  }

  /** Makes a superseded, archived or merged memory current again. */
  restore(id: string, by: ChangeAuthor): MemoryRecord | undefined {
    const row = this.row(id);
    if (!row) return undefined;
    if (row.status === 'merged') {
      // Give back the sources that moved to the surviving memory when this one was merged.
      const merges = this.db
        .select({ detail: memoryEvents.detail })
        .from(memoryEvents)
        .where(and(eq(memoryEvents.memoryId, id), eq(memoryEvents.type, 'merge')))
        .all();
      const ids = merges.flatMap((m) => {
        const moved = safeJson(m.detail).movedSources;
        return Array.isArray(moved) ? moved.filter((v): v is string => typeof v === 'string') : [];
      });
      if (ids.length > 0) this.db.update(memorySources).set({ memoryId: id }).where(inArray(memorySources.id, ids)).run();
    }
    const record = this.update(id, { status: 'current', replacedBy: null, validTo: null }, by, 'restored');
    this.logEvent('restore', id, undefined, { by, from: row.status });
    return record;
  }

  markConflict(a: string, b: string): void {
    this.db.update(memoryItems).set({ conflictWith: b }).where(this.owned(eq(memoryItems.id, a))).run();
    this.db.update(memoryItems).set({ conflictWith: a }).where(this.owned(eq(memoryItems.id, b))).run();
    this.logEvent('conflict', a, b, {});
    this.touchEpoch();
  }

  // ---- Sources, versions, events ----

  addSource(memoryId: string, source: { conversationId?: string; messageId?: string; quote?: string }): void {
    const existing = this.sources(memoryId);
    if (existing.some((s) => s.messageId === source.messageId && s.conversationId === source.conversationId && (s.quote ?? '') === (source.quote ?? ''))) return;
    this.db
      .insert(memorySources)
      .values({
        id: randomUUID(),
        memoryId,
        conversationId: source.conversationId ?? null,
        messageId: source.messageId ?? null,
        quote: source.quote?.slice(0, 1000) ?? null,
        createdAt: this.now(),
      })
      .run();
  }

  sources(memoryId: string): MemorySource[] {
    return this.db
      .select()
      .from(memorySources)
      .where(eq(memorySources.memoryId, memoryId))
      .orderBy(memorySources.createdAt)
      .all()
      .map((s) => ({
        id: s.id,
        memoryId: s.memoryId,
        ...(s.conversationId ? { conversationId: s.conversationId } : {}),
        ...(s.messageId ? { messageId: s.messageId } : {}),
        ...(s.quote ? { quote: s.quote } : {}),
        createdAt: s.createdAt,
      }));
  }

  versions(memoryId: string): MemoryVersion[] {
    return this.db
      .select()
      .from(memoryVersions)
      .where(eq(memoryVersions.memoryId, memoryId))
      .orderBy(desc(memoryVersions.version))
      .all()
      .map((v) => ({
        version: v.version,
        snapshot: safeJson(v.snapshot),
        changedAt: v.changedAt,
        changedBy: v.changedBy,
        ...(v.reason ? { reason: v.reason } : {}),
      }));
  }

  /** Puts a memory back the way it was at `version`. The current state becomes a version itself. */
  restoreVersion(memoryId: string, version: number, by: ChangeAuthor): MemoryRecord | undefined {
    const target = this.versions(memoryId).find((v) => v.version === version);
    if (!target) return undefined;
    const s = target.snapshot;
    return this.update(
      memoryId,
      {
        content: String(s.content ?? ''),
        kind: s.kind as MemoryKind,
        layer: s.layer as MemoryLayer,
        subject: (s.subject as string | null) ?? null,
        attribute: (s.attribute as string | null) ?? null,
        projectId: (s.projectId as string | null) ?? null,
        confidence: Number(s.confidence ?? 1),
        importance: Number(s.score ?? 0.5),
        sensitivity: s.sensitivity as MemorySensitivity,
        longevity: s.longevity as MemoryLongevity,
        confirmation: s.confirmation as MemoryConfirmation,
        provenance: s.provenance as MemoryProvenance,
        pinned: Boolean(s.pinned),
        allowInIsolated: Boolean(s.allowInIsolated),
        taskState: (s.taskState as TaskState | null) ?? null,
        status: s.status as MemoryStatus,
        replacedBy: (s.replacedBy as string | null) ?? null,
        validTo: (s.validTo as number | null) ?? null,
      },
      by,
      `restored version ${version}`,
    );
  }

  logEvent(type: string, memoryId: string | undefined, relatedId: string | undefined, detail: Record<string, unknown>): void {
    this.db
      .insert(memoryEvents)
      .values({ id: randomUUID(), ownerId: this.ownerId, type, memoryId: memoryId ?? null, relatedId: relatedId ?? null, detail: JSON.stringify(detail), createdAt: this.now() })
      .run();
  }

  events(filter: { memoryId?: string; limit?: number } = {}): MemoryEvent[] {
    return this.db
      .select()
      .from(memoryEvents)
      .where(
        and(
          eq(memoryEvents.ownerId, this.ownerId),
          filter.memoryId ? or(eq(memoryEvents.memoryId, filter.memoryId), eq(memoryEvents.relatedId, filter.memoryId)) : undefined,
        ),
      )
      .orderBy(desc(memoryEvents.createdAt), sql`rowid DESC`)
      .limit(filter.limit ?? 100)
      .all()
      .map((e) => ({
        id: e.id,
        type: e.type,
        ...(e.memoryId ? { memoryId: e.memoryId } : {}),
        ...(e.relatedId ? { relatedId: e.relatedId } : {}),
        detail: safeJson(e.detail),
        createdAt: e.createdAt,
      }));
  }

  // ---- Listing and lookup ----

  private filterConditions(filter: MemoryListFilter): SQL[] {
    const c: SQL[] = [];
    if (filter.kinds?.length) c.push(inArray(memoryItems.kind, filter.kinds));
    if (filter.layers?.length) c.push(inArray(memoryItems.layer, filter.layers));
    if (filter.projectId === null) c.push(isNull(memoryItems.projectId));
    else if (filter.projectId) c.push(eq(memoryItems.projectId, filter.projectId));
    if (filter.statuses?.length) c.push(inArray(memoryItems.status, filter.statuses));
    if (filter.confirmations?.length) c.push(inArray(memoryItems.confirmation, filter.confirmations));
    if (filter.provenances?.length) c.push(inArray(memoryItems.provenance, filter.provenances));
    if (filter.pinned !== undefined) c.push(eq(memoryItems.pinned, filter.pinned));
    if (filter.conflictsOnly) c.push(sql`${memoryItems.conflictWith} IS NOT NULL`);
    if (filter.conversationId) c.push(eq(memoryItems.conversationId, filter.conversationId));
    return c;
  }

  list(filter: MemoryListFilter = {}, modelKey?: string): { items: MemoryRecord[]; total: number } {
    const conditions = this.filterConditions(filter);
    const limit = Math.min(Math.max(filter.limit ?? 100, 1), 1000);
    const offset = Math.max(filter.offset ?? 0, 0);

    if (filter.query?.trim()) {
      const hits = this.ftsSearch(filter.query, 2000);
      if (hits.length === 0) return { items: [], total: 0 };
      const order = new Map(hits.map((h, i) => [h.id, i]));
      const matched = this.getManyRows([...order.keys()], conditions).sort((a, b) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0));
      return { items: matched.slice(offset, offset + limit).map((r) => rowToRecord(r, modelKey)), total: matched.length };
    }

    const where = this.owned(...conditions);
    const total = this.db.select({ n: sql<number>`count(*)` }).from(memoryItems).where(where).get()?.n ?? 0;
    const rows = this.db
      .select()
      .from(memoryItems)
      .where(where)
      .orderBy(desc(memoryItems.pinned), desc(sql`coalesce(${memoryItems.updatedAt}, ${memoryItems.createdAt})`), sql`rowid DESC`)
      .limit(limit)
      .offset(offset)
      .all();
    return { items: rows.map((r) => rowToRecord(r, modelKey)), total };
  }

  /**
   * Current memories picked by attributes rather than by words: a period
   * of time, a kind, a project. Newest first.
   */
  /**
   * Moves the memories that came from one conversation — all states,
   * history included, pending ones too — from `fromProjectId` (null: no
   * project) to `toProjectId`. Used when a conversation enters a
   * confidential project, so what was learned from it is protected with it.
   * Memories already in another project are left where they are.
   */
  moveConversationMemories(conversationId: string, fromProjectId: string | null, toProjectId: string): number {
    const moved = this.db
      .update(memoryItems)
      .set({ projectId: toProjectId, updatedAt: this.now() })
      .where(this.owned(eq(memoryItems.conversationId, conversationId), fromProjectId ? eq(memoryItems.projectId, fromProjectId) : isNull(memoryItems.projectId)))
      .run().changes;
    if (moved > 0) {
      this.touchEpoch();
      this.logEvent('conversation_memories_moved', undefined, toProjectId, { conversationId, moved });
    }
    return moved;
  }

  select(options: {
    from?: number;
    to?: number;
    kinds?: MemoryKind[];
    layers?: MemoryLayer[];
    projectId?: string | null;
    openTasksOnly?: boolean;
    includeSuperseded?: boolean;
    limit?: number;
  }): MemoryRecord[] {
    const when = sql`coalesce(${memoryItems.updatedAt}, ${memoryItems.createdAt})`;
    const c: SQL[] = [options.includeSuperseded ? inArray(memoryItems.status, ['current', 'superseded']) : eq(memoryItems.status, 'current'), ne(memoryItems.confirmation, 'pending')];
    if (options.from !== undefined) c.push(sql`(${memoryItems.createdAt} >= ${options.from} OR ${when} >= ${options.from})`);
    if (options.to !== undefined) c.push(sql`${memoryItems.createdAt} < ${options.to}`);
    if (options.kinds?.length) c.push(inArray(memoryItems.kind, options.kinds));
    if (options.layers?.length) c.push(inArray(memoryItems.layer, options.layers));
    if (options.projectId === null) c.push(isNull(memoryItems.projectId));
    else if (options.projectId) c.push(eq(memoryItems.projectId, options.projectId));
    if (options.openTasksOnly) c.push(sql`coalesce(${memoryItems.taskState}, 'open') NOT IN ('done', 'cancelled')`);
    return this.db
      .select()
      .from(memoryItems)
      .where(this.owned(...c))
      .orderBy(desc(when), sql`rowid DESC`)
      .limit(Math.min(options.limit ?? 50, 500))
      .all()
      .map((r) => rowToRecord(r));
  }

  private getManyRows(ids: string[], conditions: SQL[] = []): Row[] {
    const out: Row[] = [];
    for (let i = 0; i < ids.length; i += 400) {
      out.push(
        ...this.db
          .select()
          .from(memoryItems)
          .where(this.owned(inArray(memoryItems.id, ids.slice(i, i + 400)), ...conditions))
          .all(),
      );
    }
    return out;
  }

  counts(): { total: number; current: number; pending: number; superseded: number; archived: number; conflicts: number } {
    const rows = this.db
      .select({ status: memoryItems.status, confirmation: memoryItems.confirmation, conflict: sql<number>`${memoryItems.conflictWith} IS NOT NULL`, n: sql<number>`count(*)` })
      .from(memoryItems)
      .where(this.owned())
      .groupBy(memoryItems.status, memoryItems.confirmation, sql`${memoryItems.conflictWith} IS NOT NULL`)
      .all();
    const out = { total: 0, current: 0, pending: 0, superseded: 0, archived: 0, conflicts: 0 };
    for (const r of rows) {
      out.total += r.n;
      if (r.status === 'current' && r.confirmation !== 'pending') out.current += r.n;
      if (r.confirmation === 'pending' && r.status === 'current') out.pending += r.n;
      if (r.status === 'superseded') out.superseded += r.n;
      if (r.status === 'archived') out.archived += r.n;
      if (r.conflict && r.status === 'current') out.conflicts += r.n;
    }
    return out;
  }

  /** A current memory with exactly this (normalised) text in the same project scope. */
  findByHash(hash: string, projectId: string | null, status: MemoryStatus = 'current'): MemoryRecord | undefined {
    const row = this.db
      .select()
      .from(memoryItems)
      .where(
        this.owned(eq(memoryItems.contentHash, hash), eq(memoryItems.status, status), projectId ? eq(memoryItems.projectId, projectId) : isNull(memoryItems.projectId)),
      )
      .get();
    return row ? rowToRecord(row) : undefined;
  }

  /** Current memories that fill the same slot: same subject and attribute within the same project scope. */
  findSlot(subject: string, attribute: string, projectId: string | null): MemoryRecord[] {
    const wanted = normalizeForHash(subject);
    const attr = normalizeForHash(attribute);
    if (!wanted || !attr) return [];
    // Candidates come from the full-text index (its second column holds subject and attribute),
    // so the cost does not grow with the number of stored memories.
    const words = [...new Set(tokenizeWords(`${wanted} ${attr}`))].filter((w) => /^[\p{L}\p{N}]+$/u.test(w));
    if (words.length === 0) return [];
    const hits = this.ftsMatch(`subject : (${words.map((w) => `"${w}"`).join(' AND ')})`, 200);
    if (hits.length === 0) return [];
    return this.getManyRows(
      hits.map((h) => h.id),
      [eq(memoryItems.status, 'current'), projectId ? eq(memoryItems.projectId, projectId) : isNull(memoryItems.projectId)],
    )
      .filter((r) => normalizeForHash(r.subject ?? '') === wanted && normalizeForHash(r.attribute ?? '') === attr)
      .map((r) => rowToRecord(r));
  }

  /** Current memories whose wording is close to `text`, most alike first. */
  findSimilar(text: string, options: { projectId?: string | null; kinds?: MemoryKind[]; minSimilarity?: number; limit?: number } = {}): Array<{ record: MemoryRecord; similarity: number }> {
    const hits = this.ftsSearch(text, 60);
    if (hits.length === 0) return [];
    const conditions: SQL[] = [eq(memoryItems.status, 'current')];
    if (options.projectId === null) conditions.push(isNull(memoryItems.projectId));
    else if (options.projectId) conditions.push(eq(memoryItems.projectId, options.projectId));
    if (options.kinds?.length) conditions.push(inArray(memoryItems.kind, options.kinds));
    return this.getManyRows(
      hits.map((h) => h.id),
      conditions,
    )
      .map((row) => ({ record: rowToRecord(row), similarity: stemJaccard(text, row.content) }))
      .filter((r) => r.similarity >= (options.minSimilarity ?? 0.5))
      .sort((a, b) => b.similarity - a.similarity)
      .slice(0, options.limit ?? 5);
  }

  /** Memories without a content hash (written by an older version); the consolidation job fills them in. */
  backfillHashes(limit = 500): number {
    const rows = this.db.select({ id: memoryItems.id, content: memoryItems.content }).from(memoryItems).where(this.owned(isNull(memoryItems.contentHash))).limit(limit).all();
    for (const row of rows) this.db.update(memoryItems).set({ contentHash: contentHash(row.content) }).where(eq(memoryItems.id, row.id)).run();
    return rows.length;
  }

  // -------------------------------------------------------------------------
  // Full-text search
  // -------------------------------------------------------------------------

  private get sqlite(): { prepare(sql: string): { all(...params: unknown[]): unknown[]; get(...params: unknown[]): unknown } } {
    return (this.db as unknown as { $client: { prepare(sql: string): { all(...params: unknown[]): unknown[]; get(...params: unknown[]): unknown } } }).$client;
  }

  /**
   * Keyword search through the full-text index. Each significant word of
   * the text is matched as a stem prefix, so inflected Estonian and English
   * forms find each other; `phrases` are matched exactly (identifiers).
   * Returns ids best first with the engine's relevance score (higher is better).
   */
  ftsSearch(text: string, limit: number, phrases: string[][] = [], extraStems: string[] = [], projectId?: string, questionForms = false): Array<{ id: string; score: number }> {
    const stems = [...new Set([...significantStems(text), ...extraStems])];
    // Forms the prefix search cannot reach ("tuba" stored as "toas", "linna" stored as "linn") are searched as exact words.
    const variants = stems.flatMap((s) => stemSearchVariants(s)).map((v) => [v]);
    if (questionForms) {
      // A question also searches the forms Estonian word formation gives at question time ("tagastamine" → "tagast",
      // "kauba" → "kaup", "ütlemise" → "öelda"). Only for recall: commands and filters keep the plain stems.
      for (const term of analyzeQueryTerms(text)) {
        for (const p of [...term.prefixes, ...term.graded]) if (!stems.includes(p)) stems.push(p);
        for (const e of [...term.exact, ...term.ambiguous]) variants.push([e]);
        // A particle compound ("ülesütlemise") is found through its verb part; the gate checks the particle.
        for (const c of term.components.slice(1)) {
          for (const p of c.prefixes) if (!stems.includes(p)) stems.push(p);
          for (const e of c.exact) variants.push([e]);
        }
      }
    }
    const match = buildFtsQuery(stems, [...phrases, ...variants]);
    if (!match) return [];
    return this.ftsMatch(match, limit, projectId);
  }

  /** `projectId` limits the search to one project's memories, so its best matches are found however many other projects use the same words. */
  ftsMatch(match: string, limit: number, projectId?: string): Array<{ id: string; score: number }> {
    try {
      const rows = this.sqlite
        .prepare(
          `SELECT m.memory_id AS id, -bm25(memory_fts, 1.0, 2.0) AS score
             FROM memory_fts
             JOIN memory_fts_map m ON m.id = memory_fts.rowid
             JOIN memory_items i ON i.id = m.memory_id
            WHERE memory_fts MATCH ? AND i.owner_id = ?${projectId ? ' AND i.project_id = ?' : ''}
            ORDER BY bm25(memory_fts, 1.0, 2.0)
            LIMIT ?`,
        )
        .all(...(projectId ? [match, this.ownerId, projectId, limit] : [match, this.ownerId, limit])) as Array<{ id: string; score: number }>;
      return rows;
    } catch {
      // A malformed MATCH expression must never break a chat turn.
      return [];
    }
  }

  /** Merges the full-text index's segments. Safe to call at any time; a failure only means it stays as it was. */
  optimizeIndex(): void {
    try {
      this.db.run(sql`INSERT INTO memory_fts(memory_fts) VALUES('optimize')`);
    } catch {
      // not worth failing a maintenance pass over
    }
  }

  /** Indexed words that start with `prefix`, with the number of memories containing each. */
  vocabulary(prefix: string, limit = 200): Array<{ term: string; documents: number }> {
    if (!/^[\p{L}\p{N}]+$/u.test(prefix)) return [];
    const upper = prefix.slice(0, -1) + String.fromCodePoint((prefix.codePointAt(prefix.length - 1) ?? 0) + 1);
    return this.sqlite.prepare('SELECT term, doc AS documents FROM memory_fts_vocab WHERE term >= ? AND term < ? LIMIT ?').all(prefix, upper, limit) as Array<{
      term: string;
      documents: number;
    }>;
  }

  /** How many memories contain a word starting with each stem. Used to weigh rare words above common ones. */
  documentFrequency(stems: string[]): Map<string, number> {
    const out = new Map<string, number>();
    for (const s of stems) {
      const total = this.vocabulary(s, 500).reduce((sum, v) => sum + v.documents, 0);
      out.set(s, total);
    }
    return out;
  }

  indexedCount(): number {
    return (this.sqlite.prepare('SELECT count(*) AS n FROM memory_fts_map').get() as { n: number }).n;
  }

  // -------------------------------------------------------------------------
  // Vectors
  // -------------------------------------------------------------------------

  private loadVectorCache(modelKey: string): VectorCache {
    if (this.vectorCache?.modelKey === modelKey) return this.vectorCache;
    const rows = this.db
      .select({ id: memoryItems.id, vector: memoryItems.vector, embedding: memoryItems.embedding, model: memoryItems.embeddingModel })
      .from(memoryItems)
      .where(
        this.owned(
          inArray(memoryItems.status, ['current', 'superseded']),
          ne(memoryItems.confirmation, 'pending'),
          sql`(${memoryItems.vector} IS NOT NULL OR ${memoryItems.embedding} IS NOT NULL)`,
          or(eq(memoryItems.embeddingModel, modelKey), isNull(memoryItems.embeddingModel)),
        ),
      )
      .orderBy(desc(memoryItems.pinned), desc(memoryItems.score), desc(memoryItems.lastAccessedAt))
      .limit(MAX_CACHED_VECTORS + 1)
      .all();
    const cache: VectorCache = { modelKey, ids: [], vectors: [], position: new Map(), truncated: rows.length > MAX_CACHED_VECTORS };
    for (const row of rows.slice(0, MAX_CACHED_VECTORS)) {
      const vector = rowVector(row);
      if (!vector) continue;
      cache.position.set(row.id, cache.ids.length);
      cache.ids.push(row.id);
      cache.vectors.push(vector);
    }
    this.vectorCache = cache;
    return cache;
  }

  private vectorCacheSet(id: string, vector: Float32Array | undefined, modelKey: string | null): void {
    const cache = this.vectorCache;
    if (!cache) return;
    const at = cache.position.get(id);
    if (vector && modelKey === cache.modelKey) {
      if (at !== undefined) cache.vectors[at] = vector;
      else if (cache.ids.length < MAX_CACHED_VECTORS) {
        cache.position.set(id, cache.ids.length);
        cache.ids.push(id);
        cache.vectors.push(vector);
      }
      return;
    }
    if (at !== undefined) {
      // Swap-remove keeps the arrays dense.
      const last = cache.ids.length - 1;
      const lastId = cache.ids[last]!;
      cache.ids[at] = lastId;
      cache.vectors[at] = cache.vectors[last]!;
      cache.position.set(lastId, at);
      cache.ids.pop();
      cache.vectors.pop();
      cache.position.delete(id);
    }
  }

  /**
   * Meaning search: the memories whose vectors are closest to the query's.
   * Only vectors made by the same embedding model are compared. Vectors are
   * held in memory after the first call and kept up to date as memories change.
   */
  vectorSearch(queryEmbedding: number[], modelKey: string, limit: number): Array<{ id: string; similarity: number }> {
    const cache = this.loadVectorCache(modelKey);
    const out: Array<{ id: string; similarity: number }> = [];
    for (let i = 0; i < cache.ids.length; i++) {
      const vector = cache.vectors[i]!;
      if (vector.length !== queryEmbedding.length) continue;
      out.push({ id: cache.ids[i]!, similarity: cosineSimilarity(queryEmbedding, vector) });
    }
    out.sort((a, b) => b.similarity - a.similarity);
    return out.slice(0, limit);
  }

  /** Similarity between the query and specific memories (used to score candidates other signals found). */
  vectorSimilarities(queryEmbedding: number[], modelKey: string, ids: string[]): Map<string, number> {
    const cache = this.loadVectorCache(modelKey);
    const out = new Map<string, number>();
    for (const id of ids) {
      const at = cache.position.get(id);
      const vector = at === undefined ? undefined : cache.vectors[at];
      if (vector && vector.length === queryEmbedding.length) out.set(id, cosineSimilarity(queryEmbedding, vector));
    }
    return out;
  }

  // ---- Embedding index maintenance (used by the embedding indexer) ----

  /** Items with no vector or a vector from another model, oldest first, that have not exhausted their attempts. */
  listNeedingEmbedding(modelKey: string, limit: number): Array<{ id: string; content: string }> {
    return this.db
      .select({ id: memoryItems.id, content: memoryItems.content })
      .from(memoryItems)
      .where(
        this.owned(
          or(
            and(isNull(memoryItems.vector), isNull(memoryItems.embedding)),
            isNull(memoryItems.embeddingModel),
            ne(memoryItems.embeddingModel, modelKey),
          ),
          lt(memoryItems.embeddingAttempts, MAX_EMBEDDING_ATTEMPTS),
          ne(memoryItems.status, 'merged'),
        ),
      )
      .orderBy(memoryItems.createdAt)
      .limit(limit)
      .all();
  }

  /**
   * Stores a vector — but only if the content is still what was embedded, so
   * an edit made while the embedding request was in flight is not paired
   * with a vector of the old text.
   */
  setEmbedding(id: string, expectedContent: string, embedding: number[], modelKey: string): boolean {
    const result = this.db
      .update(memoryItems)
      .set({ vector: vectorToBuffer(embedding), embedding: null, embeddingModel: modelKey, embeddingAttempts: 0 })
      .where(this.owned(eq(memoryItems.id, id), eq(memoryItems.content, expectedContent)))
      .run();
    if (result.changes > 0) {
      const row = this.row(id);
      if (row && (row.status === 'current' || row.status === 'superseded') && row.confirmation !== 'pending') {
        this.vectorCacheSet(id, Float32Array.from(embedding), modelKey);
      }
      this.touchEpoch();
    }
    return result.changes > 0;
  }

  recordEmbeddingFailure(ids: string[]): void {
    if (ids.length === 0) return;
    this.db
      .update(memoryItems)
      .set({ embeddingAttempts: sql`${memoryItems.embeddingAttempts} + 1` })
      .where(inArray(memoryItems.id, ids))
      .run();
  }

  /** Gives every item a fresh set of embedding attempts (used by an explicit reindex). */
  resetEmbeddingAttempts(): void {
    this.db.update(memoryItems).set({ embeddingAttempts: 0 }).where(this.owned()).run();
  }

  embeddingStatus(modelKey: string | undefined): EmbeddingIndexStatus {
    const rows = this.db
      .select({
        has: sql<number>`(${memoryItems.vector} IS NOT NULL OR ${memoryItems.embedding} IS NOT NULL)`,
        model: memoryItems.embeddingModel,
        exhausted: sql<number>`${memoryItems.embeddingAttempts} >= ${MAX_EMBEDDING_ATTEMPTS}`,
        n: sql<number>`count(*)`,
      })
      .from(memoryItems)
      .where(this.owned(ne(memoryItems.status, 'merged')))
      .groupBy(sql`1`, memoryItems.embeddingModel, sql`3`)
      .all();
    const status: EmbeddingIndexStatus = { total: 0, indexed: 0, pending: 0, failed: 0 };
    for (const row of rows) {
      status.total += row.n;
      if (modelKey && row.has && row.model === modelKey) status.indexed += row.n;
      else if (row.exhausted) status.failed += row.n;
      else status.pending += row.n;
    }
    return status;
  }

  // -------------------------------------------------------------------------
  // What was used
  // -------------------------------------------------------------------------

  /** Records which memories were placed in the prompt of a reply. Only what was really supplied is recorded. */
  recordUse(messageId: string, used: Array<{ id: string; reasons: string[] }>): void {
    if (used.length === 0) return;
    this.db.transaction((tx) => {
      used.forEach((u, rank) => {
        tx.insert(messageMemories).values({ messageId, memoryId: u.id, rank, reasons: JSON.stringify(u.reasons) }).onConflictDoNothing().run();
      });
      tx.update(memoryItems)
        .set({ useCount: sql`${memoryItems.useCount} + 1`, lastAccessedAt: this.now() })
        .where(
          inArray(
            memoryItems.id,
            used.map((u) => u.id),
          ),
        )
        .run();
    });
  }

  usedBy(messageId: string): Array<{ record: MemoryRecord; rank: number; reasons: string[] }> {
    const rows = this.db.select().from(messageMemories).where(eq(messageMemories.messageId, messageId)).orderBy(messageMemories.rank).all();
    const records = new Map(this.getMany(rows.map((r) => r.memoryId)).map((r) => [r.id, r]));
    return rows.flatMap((r) => {
      const record = records.get(r.memoryId);
      return record ? [{ record, rank: r.rank, reasons: safeJsonArray(r.reasons) }] : [];
    });
  }

  touch(ids: string[]): void {
    if (ids.length === 0) return;
    this.db.update(memoryItems).set({ lastAccessedAt: this.now() }).where(inArray(memoryItems.id, ids)).run();
  }
}

function clamp01(value: number): number {
  return Number.isFinite(value) ? Math.min(Math.max(value, 0), 1) : 0.5;
}

function safeJson(raw: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function safeJsonArray(raw: string): string[] {
  try {
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === 'string') : [];
  } catch {
    return [];
  }
}

/** Hashes of a statement's significant word stems. The statement cannot be read back from them. */
export function suppressionSignature(text: string): string[] {
  const stems = significantStems(text);
  // A statement made only of stopwords still needs a signature: fall back to all its words.
  const basis = stems.length > 0 ? stems : tokenizeWords(text);
  return [...new Set(basis.map(wordHash))].slice(0, 40);
}
