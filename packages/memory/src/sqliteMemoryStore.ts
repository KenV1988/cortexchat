import type { Db } from '@cortexchat/db';
import { memoryItems } from '@cortexchat/db';
import type { MemoryItem, MemoryQuery, MemoryStore } from '@cortexchat/core';
import { and, eq, inArray, isNull, lt, ne, or, sql } from 'drizzle-orm';
import { decayedScore } from './scoring.js';

/** Common function words (English and Estonian) that carry no retrieval signal. */
const KEYWORD_STOPWORDS = new Set([
  'the', 'and', 'but', 'for', 'with', 'about', 'this', 'that', 'these', 'those',
  'was', 'were', 'are', 'have', 'has', 'had', 'does', 'did', 'can', 'could',
  'will', 'would', 'should', 'you', 'your', 'yours', 'not', 'what', 'when',
  'where', 'which', 'how', 'why', 'who', 'remember', 'know', 'tell', 'please',
  'mis', 'kes', 'kus', 'kas', 'kui', 'kuidas', 'miks', 'millal', 'see', 'seda',
  'selle', 'need', 'oli', 'olid', 'ole', 'olen', 'oled', 'ning', 'aga', 'või',
  'ega', 'mul', 'sul', 'mina', 'sina', 'tema', 'meie', 'teie', 'palun', 'mäletad',
  'minu', 'sinu', 'mulle', 'sulle', 'mind', 'sind', 'oma', 'mida', 'kelle', 'pole', 'her', 'his', 'our', 'their',
]);

/** Items that failed to embed this many times in a row are left to keyword search until reindexed. */
export const MAX_EMBEDDING_ATTEMPTS = 5;

function cosineSimilarity(a: number[], b: number[]): number {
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

function rowToItem(row: typeof memoryItems.$inferSelect): MemoryItem {
  const embedding = parseEmbedding(row.embedding);
  return {
    id: row.id,
    kind: row.kind as MemoryItem['kind'],
    content: row.content,
    ...(embedding ? { embedding } : {}),
    ...(row.embeddingModel ? { embeddingModel: row.embeddingModel } : {}),
    createdAt: row.createdAt,
    lastAccessedAt: row.lastAccessedAt,
    score: row.score,
    ...(row.conversationId ? { conversationId: row.conversationId } : {}),
  };
}

/** Significant words of a free-text query, lower-cased, de-duplicated, stopwords removed. */
export function extractKeywords(query: string): string[] {
  return [...new Set(query.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? [])].filter((w) => !KEYWORD_STOPWORDS.has(w));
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

/**
 * MemoryStore backed by SQLite with brute-force in-process cosine
 * similarity — fast enough for a single user's memory (tens of thousands of
 * items score in low single-digit milliseconds on commodity hardware). A
 * dedicated vector index (sqlite-vec, pgvector, Qdrant, ...) is a drop-in
 * replacement behind the same MemoryStore interface once memory volume
 * genuinely outgrows brute force; see docs/ARCHITECTURE.md.
 *
 * Writing never depends on embedding: an item is stored (and keyword-
 * searchable) immediately, and its vector is added later by the embedding
 * indexer. A failed or unavailable embedding backend therefore cannot lose
 * or hide a memory.
 */
export class SqliteMemoryStore implements MemoryStore {
  constructor(private readonly db: Db) {}

  async upsert(item: MemoryItem): Promise<void> {
    const embedding = item.embedding ? JSON.stringify(item.embedding) : null;
    const embeddingModel = item.embedding ? (item.embeddingModel ?? null) : null;
    await this.db
      .insert(memoryItems)
      .values({
        id: item.id,
        kind: item.kind,
        content: item.content,
        embedding,
        embeddingModel,
        embeddingAttempts: 0,
        createdAt: item.createdAt,
        lastAccessedAt: item.lastAccessedAt,
        score: item.score,
        conversationId: item.conversationId ?? null,
      })
      .onConflictDoUpdate({
        target: memoryItems.id,
        set: {
          kind: item.kind,
          content: item.content,
          // Content may have changed, so a vector that was not supplied with
          // this write is no longer trustworthy: clear it and let the indexer rebuild it.
          embedding,
          embeddingModel,
          embeddingAttempts: 0,
          lastAccessedAt: item.lastAccessedAt,
          score: item.score,
        },
      });
  }

  async retrieve(query: MemoryQuery): Promise<MemoryItem[]> {
    const rows = await this.db.select().from(memoryItems);
    const keywords = extractKeywords(query.text);
    const queryEmbedding = query.embedding && query.embedding.length > 0 ? query.embedding : undefined;

    const semantic: Array<{ row: typeof memoryItems.$inferSelect; value: number }> = [];
    const keyword: Array<{ row: typeof memoryItems.$inferSelect; value: number }> = [];

    for (const row of rows) {
      if (queryEmbedding) {
        // Only compare vectors from the same embedding space. Vectors written
        // before the model was tracked (embeddingModel NULL) are accepted when
        // their dimensions match, so existing data keeps working until reindexed.
        const comparable = !row.embeddingModel || !query.embeddingModel || row.embeddingModel === query.embeddingModel;
        const vector = comparable ? parseEmbedding(row.embedding) : undefined;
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

    // Reciprocal rank fusion of the two rankings. Similarity and keyword
    // overlap are on different scales, so ranks — not raw scores — are
    // combined. An item that only the keyword ranking can see (no vector yet,
    // or a stale one) competes on equal terms with semantically ranked items
    // instead of being buried under them.
    const RRF_K = 60;
    const fused = new Map<string, { row: typeof memoryItems.$inferSelect; score: number }>();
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
    await this.touch(top.map((s) => s.row.id));
    return top.map((s) => rowToItem(s.row));
  }

  async search(queryEmbedding: number[], limit: number): Promise<MemoryItem[]> {
    const rows = await this.db.select().from(memoryItems);

    const scored = rows
      .map((row) => ({ row, vector: parseEmbedding(row.embedding) }))
      .filter((r): r is { row: typeof memoryItems.$inferSelect; vector: number[] } => r.vector?.length === queryEmbedding.length)
      .map(({ row, vector }) => ({ row, similarity: cosineSimilarity(queryEmbedding, vector) }))
      .sort((a, b) => b.similarity - a.similarity)
      .slice(0, limit);

    await this.touch(scored.map((s) => s.row.id));
    return scored.map((s) => rowToItem(s.row));
  }

  async searchByKeyword(query: string, limit: number): Promise<MemoryItem[]> {
    return this.retrieve({ text: query, limit });
  }

  async get(id: string): Promise<MemoryItem | undefined> {
    const [row] = await this.db.select().from(memoryItems).where(eq(memoryItems.id, id));
    return row ? rowToItem(row) : undefined;
  }

  async all(): Promise<MemoryItem[]> {
    const rows = await this.db.select().from(memoryItems);
    return rows.map(rowToItem);
  }

  async remove(id: string): Promise<void> {
    await this.db.delete(memoryItems).where(eq(memoryItems.id, id));
  }

  async prune(minScore: number): Promise<number> {
    const now = Date.now();
    const rows = await this.db.select().from(memoryItems);
    const toRemove = rows.filter((r) => decayedScore(r.score, r.lastAccessedAt, now) < minScore);
    for (const row of toRemove) {
      await this.db.delete(memoryItems).where(eq(memoryItems.id, row.id));
    }
    return toRemove.length;
  }

  // ---- Embedding index maintenance (used by the embedding indexer) ----

  /** Items with no vector or a vector from another model, oldest first, that have not exhausted their attempts. */
  listNeedingEmbedding(modelKey: string, limit: number): Array<{ id: string; content: string }> {
    return this.db
      .select({ id: memoryItems.id, content: memoryItems.content })
      .from(memoryItems)
      .where(
        and(
          or(isNull(memoryItems.embedding), isNull(memoryItems.embeddingModel), ne(memoryItems.embeddingModel, modelKey)),
          lt(memoryItems.embeddingAttempts, MAX_EMBEDDING_ATTEMPTS),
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
      .set({ embedding: JSON.stringify(embedding), embeddingModel: modelKey, embeddingAttempts: 0 })
      .where(and(eq(memoryItems.id, id), eq(memoryItems.content, expectedContent)))
      .run();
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
    this.db.update(memoryItems).set({ embeddingAttempts: 0 }).run();
  }

  embeddingStatus(modelKey: string | undefined): EmbeddingIndexStatus {
    const rows = this.db
      .select({ embedding: memoryItems.embedding, model: memoryItems.embeddingModel, attempts: memoryItems.embeddingAttempts })
      .from(memoryItems)
      .all();
    const status: EmbeddingIndexStatus = { total: rows.length, indexed: 0, pending: 0, failed: 0 };
    for (const row of rows) {
      if (modelKey && row.embedding && row.model === modelKey) status.indexed++;
      else if (row.attempts >= MAX_EMBEDDING_ATTEMPTS) status.failed++;
      else status.pending++;
    }
    return status;
  }

  private async touch(ids: string[]): Promise<void> {
    if (ids.length === 0) return;
    await this.db.update(memoryItems).set({ lastAccessedAt: Date.now() }).where(inArray(memoryItems.id, ids));
  }
}
