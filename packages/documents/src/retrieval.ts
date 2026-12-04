import { describeLocator, estimateTokens, extractIdentifiers, foldText, identifierTokens, significantStems, stemSearchVariants, tokenizeWords, verbalNounStem, type EvidenceSource, type SourceLocator } from '@cortexchat/core';
import type { Chunk } from './chunker.js';
import { bufferToVector, type DocumentStore } from './store.js';

/**
 * Where a search may look. A search with no scope finds nothing: every
 * caller says which collections, documents or conversation it means, so a
 * project's documents never leak into another project's answers.
 */
export interface DocumentScope {
  collectionIds?: string[];
  documentIds?: string[];
  /** Attachments of this conversation. */
  conversationId?: string;
}

export interface DocumentSearchOptions {
  limit?: number;
  /** Vector of the query and the "provider:model" that produced it. Only chunks embedded by the same model are compared. */
  queryEmbedding?: ArrayLike<number>;
  embeddingModel?: string;
  /** Restrict to documents of these kinds ('pdf', 'xlsx', …) or whose file name contains this text. */
  kinds?: string[];
  filename?: string;
  /** Total estimated tokens of evidence to return (after adding neighbours and trimming). */
  tokenBudget?: number;
  /** Add the chunk before and after a hit when they fit, so a hit is not read out of context. */
  expand?: boolean;
}

export interface RetrievedChunk {
  chunkId: number;
  documentId: string;
  filename: string;
  title: string;
  documentKind: string;
  seq: number;
  kind: Chunk['kind'];
  heading: string;
  /** The text to supply (may include neighbouring chunks, or be trimmed to the relevant part). */
  text: string;
  locator: SourceLocator;
  score: number;
  /** Which searches found it. */
  matched: Array<'keyword' | 'vector' | 'identifier' | 'phrase'>;
  /** True when `text` is a shortened version of the chunk. */
  trimmed: boolean;
}

export interface DocumentSearchResult {
  chunks: RetrievedChunk[];
  /** What was searched: counts only, for the status line and diagnostics. */
  stats: { documents: number; keywordHits: number; vectorHits: number; identifierHits: number; vectorsCompared: number; ms: number };
}

interface Row {
  id: number;
  documentId: string;
  seq: number;
  kind: string;
  heading: string;
  text: string;
  tokens: number;
  locator: string;
  filename: string;
  title: string | null;
  documentKind: string;
}

const CHUNK_COLUMNS = `c.id, c.document_id AS documentId, c.seq, c.kind, c.heading, c.text, c.tokens, c.locator, d.filename, d.title, d.kind AS documentKind`;

function cosine(a: ArrayLike<number>, b: ArrayLike<number>): number {
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i += 1) {
    const x = a[i]!;
    const y = b[i]!;
    dot += x * y;
    na += x * x;
    nb += y * y;
  }
  return na && nb ? dot / Math.sqrt(na * nb) : 0;
}

/** Quoted phrases in a question: "…" or «…». */
function quotedPhrases(text: string): string[] {
  return [...text.matchAll(/["“«]([^"”»]{3,120})["”»]/g)].map((m) => m[1]!.trim());
}

function ftsTerm(word: string): string | undefined {
  return /^[\p{L}\p{N}]+$/u.test(word) ? word : undefined;
}

/**
 * Hybrid search over document chunks: full-text (stemmed, Estonian and
 * English), vectors when the chunks have them, exact identifiers and quoted
 * phrases; the result lists are fused by rank, duplicates removed,
 * neighbours added and long chunks trimmed to the part that matched.
 *
 * It reads `document_chunks` only. Personal memories are a different store
 * with a different retriever, and nothing here writes to them.
 */
export class DocumentRetriever {
  constructor(private readonly store: DocumentStore) {}

  /** The ids of current, ready documents a scope covers. */
  documentsInScope(scope: DocumentScope, options: Pick<DocumentSearchOptions, 'kinds' | 'filename'> = {}): string[] {
    const clauses: string[] = [];
    const params: unknown[] = [];
    const list = (ids: string[]) => ids.map(() => '?').join(',');
    if (scope.collectionIds?.length) {
      clauses.push(`collection_id IN (${list(scope.collectionIds)})`);
      params.push(...scope.collectionIds);
    }
    if (scope.documentIds?.length) {
      clauses.push(`id IN (${list(scope.documentIds)})`);
      params.push(...scope.documentIds);
    }
    if (scope.conversationId) {
      clauses.push('conversation_id = ?');
      params.push(scope.conversationId);
    }
    if (!clauses.length) return [];
    let query = `SELECT id FROM documents WHERE owner_id = ? AND superseded = 0 AND status = 'ready' AND (${clauses.join(' OR ')})`;
    const all: unknown[] = [this.store.ownerId, ...params];
    if (options.kinds?.length) {
      query += ` AND kind IN (${list(options.kinds)})`;
      all.push(...options.kinds);
    }
    if (options.filename) {
      query += " AND lower(filename) LIKE ? ESCAPE '\\'";
      all.push(`%${options.filename.toLowerCase().replace(/[\\%_]/g, (c) => `\\${c}`)}%`);
    }
    return (this.store.sqlite.prepare(query).all(...all) as Array<{ id: string }>).map((r) => r.id);
  }

  search(query: string, scope: DocumentScope, options: DocumentSearchOptions = {}): DocumentSearchResult {
    const started = Date.now();
    const limit = options.limit ?? 8;
    const empty = (documents = 0): DocumentSearchResult => ({ chunks: [], stats: { documents, keywordHits: 0, vectorHits: 0, identifierHits: 0, vectorsCompared: 0, ms: Date.now() - started } });
    const docIds = this.documentsInScope(scope, options);
    if (!docIds.length || !query.trim()) return empty(docIds.length);
    const inDocs = `c.document_id IN (${docIds.map(() => '?').join(',')})`;
    const pool = Math.max(limit * 4, 24);

    // 1. Query analysis.
    const stems = significantStems(query).slice(0, 24);
    const identifiers = extractIdentifiers(query).slice(0, 8);
    const phrases = quotedPhrases(query).slice(0, 4);
    const numbers = [...new Set(query.match(/\d[\d.,:/-]*\d|\d/g) ?? [])].slice(0, 8);

    const rows = new Map<number, Row>();
    const ranks: Array<{ name: RetrievedChunk['matched'][number]; ids: number[]; weight: number }> = [];
    const fts = (match: string, n: number): number[] => {
      try {
        const found = this.store.sqlite
          .prepare(`SELECT ${CHUNK_COLUMNS} FROM document_fts JOIN document_chunks c ON c.id = document_fts.rowid JOIN documents d ON d.id = c.document_id WHERE document_fts MATCH ? AND ${inDocs} ORDER BY bm25(document_fts, 1.0, 2.0, 1.5) LIMIT ?`)
          .all(match, ...docIds, n) as Row[];
        for (const row of found) rows.set(row.id, row);
        return found.map((r) => r.id);
      } catch {
        return []; // a malformed MATCH expression must never break a reply
      }
    };

    // 2. Keyword search: every significant word as a stem prefix.
    // Beside the stems: the verb stem of an Estonian verbal noun ("tagastamine" also finds "tagastada"), as a prefix,
    // and the listed irregular forms of a word ("õde" also finds "õe"), as exact words.
    const verbStems = [...new Set(tokenizeWords(query).map((w) => verbalNounStem(w)).filter((s): s is string => !!s && !!ftsTerm(s) && !stems.includes(s)))].slice(0, 12);
    const irregular = [...new Set(stems.flatMap((s) => stemSearchVariants(s)).filter((s) => !!ftsTerm(s)))].slice(0, 40);
    const terms = [...[...stems, ...verbStems].map((s) => ftsTerm(s)).filter((s): s is string => !!s).map((s) => `"${s}"*`), ...irregular.map((s) => `"${s}"`), ...numbers.map((n) => tokenizeWords(n).filter((t) => ftsTerm(t))).filter((t) => t.length).map((t) => `"${t.join(' ')}"`)];
    const keywordIds = terms.length ? fts(terms.join(' OR '), pool) : [];
    if (keywordIds.length) ranks.push({ name: 'keyword', ids: keywordIds, weight: 1 });

    // 3. Exact identifiers and quoted phrases.
    const exact = (values: string[]): number[] => {
      const parts = values.map((v) => identifierTokens(v).filter((t) => ftsTerm(t))).filter((t) => t.length).map((t) => `"${t.join(' ')}"`);
      return parts.length ? fts(parts.join(' OR '), pool) : [];
    };
    const identifierIds = exact(identifiers);
    if (identifierIds.length) ranks.push({ name: 'identifier', ids: identifierIds, weight: 1.3 });
    const phraseIds = exact(phrases);
    if (phraseIds.length) ranks.push({ name: 'phrase', ids: phraseIds, weight: 1.3 });

    // 4. Vector search, only against chunks embedded by the same model.
    let vectorsCompared = 0;
    let vectorIds: number[] = [];
    if (options.queryEmbedding && options.embeddingModel) {
      const candidates = this.store.sqlite.prepare(`SELECT c.id, c.embedding FROM document_chunks c WHERE ${inDocs} AND c.embedding_model = ? AND c.embedding IS NOT NULL`).all(...docIds, options.embeddingModel) as Array<{
        id: number;
        embedding: Buffer;
      }>;
      const scored: Array<{ id: number; value: number }> = [];
      for (const candidate of candidates) {
        const vector = bufferToVector(candidate.embedding);
        if (vector.length !== options.queryEmbedding.length) continue;
        vectorsCompared += 1;
        scored.push({ id: candidate.id, value: cosine(options.queryEmbedding, vector) });
      }
      scored.sort((a, b) => b.value - a.value);
      vectorIds = scored
        .filter((s) => s.value > 0.2)
        .slice(0, pool)
        .map((s) => s.id);
      const missing = vectorIds.filter((id) => !rows.has(id));
      if (missing.length) {
        const found = this.store.sqlite.prepare(`SELECT ${CHUNK_COLUMNS} FROM document_chunks c JOIN documents d ON d.id = c.document_id WHERE c.id IN (${missing.map(() => '?').join(',')})`).all(...missing) as Row[];
        for (const row of found) rows.set(row.id, row);
      }
      if (vectorIds.length) ranks.push({ name: 'vector', ids: vectorIds, weight: 1 });
    }

    // 5. Rank fusion (reciprocal rank), with a small bonus for covering more of the question's words.
    const fused = new Map<number, { score: number; matched: Set<RetrievedChunk['matched'][number]> }>();
    for (const list of ranks) {
      list.ids.forEach((id, index) => {
        const entry = fused.get(id) ?? { score: 0, matched: new Set() };
        entry.score += list.weight / (60 + index);
        entry.matched.add(list.name);
        fused.set(id, entry);
      });
    }
    for (const [id, entry] of fused) {
      const row = rows.get(id);
      if (!row || !stems.length) continue;
      const haystack = foldText(`${row.heading} ${row.text}`);
      const covered = stems.filter((s) => haystack.includes(s)).length / stems.length;
      entry.score *= 1 + 0.5 * covered;
    }
    const ordered = [...fused.entries()].sort((a, b) => b[1].score - a[1].score || a[0] - b[0]);

    // 6. Duplicate elimination: the same text in two documents (or two versions of a page) is supplied once.
    const seenText = new Set<string>();
    const picked: Array<{ row: Row; score: number; matched: RetrievedChunk['matched'] }> = [];
    for (const [id, entry] of ordered) {
      const row = rows.get(id);
      if (!row) continue;
      const key = foldText(row.text).replace(/\s+/g, ' ').slice(0, 600);
      if (seenText.has(key)) continue;
      seenText.add(key);
      picked.push({ row, score: entry.score, matched: [...entry.matched] });
      if (picked.length >= limit) break;
    }

    // 7. Neighbours and trimming, inside the token budget.
    const budget = options.tokenBudget ?? 2400;
    const perChunk = Math.max(160, Math.floor(budget / Math.max(1, picked.length)));
    const pickedIds = new Set(picked.map((p) => `${p.row.documentId}:${p.row.seq}`));
    const chunks: RetrievedChunk[] = [];
    let used = 0;
    for (const hit of picked) {
      let text = hit.row.text;
      let trimmed = false;
      let tokens = hit.row.tokens;
      if (tokens > perChunk) {
        text = trimToRelevant(text, stems, perChunk);
        trimmed = true;
        tokens = estimateTokens(text);
      } else if (options.expand !== false && hit.row.kind !== 'profile') {
        for (const offset of [-1, 1]) {
          const seq = hit.row.seq + offset;
          if (seq < 0 || pickedIds.has(`${hit.row.documentId}:${seq}`)) continue;
          const neighbour = this.store.chunks(hit.row.documentId, { from: seq, to: seq })[0];
          if (!neighbour || neighbour.kind !== hit.row.kind || neighbour.heading !== hit.row.heading) continue;
          if (tokens + neighbour.tokens > perChunk) continue;
          text = offset < 0 ? `${neighbour.text}\n\n${text}` : `${text}\n\n${neighbour.text}`;
          tokens += neighbour.tokens;
          pickedIds.add(`${hit.row.documentId}:${seq}`);
        }
      }
      if (used + tokens > budget && chunks.length) break;
      used += tokens;
      chunks.push({
        chunkId: hit.row.id,
        documentId: hit.row.documentId,
        filename: hit.row.filename,
        title: hit.row.title ?? hit.row.filename,
        documentKind: hit.row.documentKind,
        seq: hit.row.seq,
        kind: hit.row.kind as Chunk['kind'],
        heading: hit.row.heading,
        text,
        locator: safeLocator(hit.row.locator),
        score: hit.score,
        matched: hit.matched,
        trimmed,
      });
    }
    return { chunks, stats: { documents: docIds.length, keywordHits: keywordIds.length, vectorHits: vectorIds.length, identifierHits: identifierIds.length + phraseIds.length, vectorsCompared, ms: Date.now() - started } };
  }

  /**
   * The opening chunks of each document in scope, in reading order. Used
   * when a question is about the documents as a whole ("summarise this",
   * "compare these") and a keyword search would return nothing useful.
   */
  overview(scope: DocumentScope, options: { tokenBudget?: number; perDocument?: number } = {}): RetrievedChunk[] {
    const docIds = this.documentsInScope(scope);
    if (!docIds.length) return [];
    const budget = options.tokenBudget ?? 2400;
    const share = Math.max(200, Math.floor(budget / docIds.length));
    const out: RetrievedChunk[] = [];
    for (const documentId of docIds) {
      const doc = this.store.getDocument(documentId);
      if (!doc) continue;
      let used = 0;
      let count = 0;
      for (const chunk of this.store.chunks(documentId)) {
        if (count >= (options.perDocument ?? 12)) break;
        let text = chunk.text;
        let trimmed = false;
        if (used + chunk.tokens > share) {
          if (count > 0) break;
          text = trimToRelevant(text, [], share);
          trimmed = true;
        }
        used += estimateTokens(text);
        count += 1;
        out.push({ chunkId: chunk.id, documentId, filename: doc.filename, title: doc.title ?? doc.filename, documentKind: doc.kind, seq: chunk.seq, kind: chunk.kind, heading: chunk.heading, text, locator: chunk.locator, score: 0, matched: [], trimmed });
      }
    }
    return out;
  }
}

function safeLocator(text: string): SourceLocator {
  try {
    return JSON.parse(text) as SourceLocator;
  } catch {
    return {};
  }
}

/**
 * Shortens a long chunk to the lines that contain the question's words
 * (with one line of context either side), keeping the original order and
 * marking every cut. With no matching line it keeps the beginning.
 */
export function trimToRelevant(text: string, stems: string[], maxTokens: number): string {
  const lines = text.split('\n');
  const keep = new Set<number>();
  if (lines.length > 1 && stems.length) {
    keep.add(0); // a table's header row, a section's heading
    lines.forEach((line, i) => {
      const folded = foldText(line);
      if (stems.some((s) => folded.includes(s))) {
        keep.add(i);
        if (i > 0) keep.add(i - 1);
        if (i < lines.length - 1) keep.add(i + 1);
      }
    });
  }
  let out = '';
  if (keep.size > 1) {
    let previous = -1;
    for (const i of [...keep].sort((a, b) => a - b)) {
      const piece = (previous >= 0 && i > previous + 1 ? '[…]\n' : '') + lines[i] + '\n';
      if (estimateTokens(out + piece) > maxTokens) break;
      out += piece;
      previous = i;
    }
    if (previous < lines.length - 1) out += '[…]';
    return out.trim();
  }
  const maxChars = maxTokens * 3;
  return text.length > maxChars ? `${text.slice(0, maxChars).trimEnd()} […]` : text;
}

/**
 * Turns retrieved chunks into numbered evidence. The numbers are assigned
 * here, by the application; a reply can only cite numbers that exist.
 */
export function buildEvidence(chunks: RetrievedChunk[], startAt = 1): EvidenceSource[] {
  return chunks.map((chunk, index) => ({
    n: startAt + index,
    kind: 'document' as const,
    refId: String(chunk.chunkId),
    title: chunk.title && chunk.title !== chunk.filename ? `${chunk.filename} — ${chunk.title}` : chunk.filename,
    locator: chunk.locator,
    snippet: chunk.text,
    documentId: chunk.documentId,
  }));
}

/** One evidence entry as it is written into a prompt: marker, where it comes from, then the text. */
export function renderEvidence(source: EvidenceSource): string {
  const where = source.locator ? describeLocator(source.locator) : '';
  const origin = source.kind === 'web' ? (source.url ?? source.title) : source.title;
  const dates = [source.publishedAt ? `published ${source.publishedAt.slice(0, 10)}` : '', source.retrievedAt ? `retrieved ${source.retrievedAt.slice(0, 10)}` : ''].filter(Boolean).join(', ');
  return `[S${source.n}] ${origin}${where ? ` (${where})` : ''}${dates ? ` — ${dates}` : ''}\n${source.snippet}`;
}
