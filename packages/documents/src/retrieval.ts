import { analyzeQueryTerms, describeLocator, estimateTokens, extractIdentifiers, foldText, identifierTokens, regularStem, tokenizeWords, type EvidenceSource, type QueryTerm, type SourceLocator } from '@cortexchat/core';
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
  /** `false` returns the best-ranked passages whatever their relevance (measurement and tests only). Default: the relevance bar applies. */
  relevanceBar?: boolean;
  /** Lowest cosine similarity at which a vector hit alone makes a passage relevant, for this embedding model. Default: `RELEVANCE.vectorFloor`. */
  vectorFloor?: number;
}

/**
 * The relevance bar. A passage is supplied only when it is about the
 * question, not merely the best of what there is.
 *
 * Each significant word of the question has a weight: rare words weigh
 * more than common ones (inverse document frequency over the index), and
 * question words ("how many", "kui pikk") weigh little.
 *
 *  - `minQuestionCoverage`: the share of the question's weight carried by
 *    words that occur somewhere in the searched documents. Below it, the
 *    question is about something the documents do not mention, and nothing
 *    is supplied.
 *  - `minPassageCoverage`: the share of the question's weight a single
 *    passage must hold.
 *  - Exceptions that always pass: an exact identifier or a quoted phrase
 *    of the question found in the passage, and a vector hit at or above
 *    the floor that also stands out from the other passages of the search
 *    (`vectorSigmas` standard deviations above their mean).
 *
 * The two coverage figures were calibrated on the document benchmark
 * (`packages/documents/src/benchmark`); the vector figures were not
 * measured with a real embedding model.
 */
export const RELEVANCE = {
  minQuestionCoverage: 0.4,
  minPassageCoverage: 0.3,
  /**
   * The most a word that occurs nowhere in the searched documents can
   * weigh. Such a word is the sign of a question about something else, and
   * also, sometimes, a verb the documents phrase differently. On the
   * benchmark an uncapped weight gave the best balance, so the cap is
   * above any weight that occurs.
   */
  absentWeightCap: 99,
  /**
   * A passage must also hold at least this share of what the best passage
   * of the search holds: when one passage answers, the near-misses beside
   * it are not supplied as well.
   */
  relativeToBest: 0.6,
  /**
   * A question whose every subject word occurs in the documents and that
   * names several things at once ("forklift speed, fire assembly point,
   * opening hours") is answered by several passages, each holding a part.
   * For such a question a passage is also kept when it holds a subject
   * word that no passage kept before it holds — at most one passage per
   * word.
   */
  listQuestionCoverage: 0.95,
  /** Weight of a question word against an ordinary word. */
  genericWeight: 0.2,
  /** How much a match in the other consonant grade counts. */
  gradedMatch: 0.7,
  /** How much a word counts when the passage only holds a longer compound that begins with it ("kauba" in "kaubaaluste"). */
  compoundMatch: 0.5,
  /** Passages are ordered by the share of the question they hold, in this many steps, before the fused score. */
  coverageSteps: 10,
  vectorFloor: 0.5,
  vectorSigmas: 2.5,
};
/** The longest ending after a stem that is still the same word and not a compound (as in `stemMatches`). */
const MAX_ENDING = 5;
/** Longer tails that are still endings: Estonian verb forms and stacked case endings ("kontroll-itakse", "tagast-amiseks"). */
const LONG_ENDING = /^[\p{L}]{0,4}(?:takse|dakse|tavad|davad|miseks|misel|misest|mise|mine|mist|tud|dud|nud|tega|dega|tele|dele)$/u;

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
  /** Share of the question's weighted words this passage holds (0–1). */
  coverage: number;
  /** The question's words found in this passage (as written in the question, folded). */
  found: string[];
}

export interface DocumentSearchResult {
  chunks: RetrievedChunk[];
  /** What was searched: counts only, for the status line and diagnostics. */
  stats: { documents: number; keywordHits: number; vectorHits: number; identifierHits: number; vectorsCompared: number; ms: number };
  /**
   * True when documents were searched and none of their passages is about
   * the question: the available evidence is insufficient. Distinct from
   * "nothing in scope" (`stats.documents === 0`).
   */
  insufficient: boolean;
  /** How the relevance bar judged this search: counts and shares only. */
  relevance: { applied: boolean; questionCoverage: number; considered: number; rejected: number; best: number; terms: Array<{ word: string; weight: number; present: boolean; generic: boolean }> };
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
    const empty = (documents = 0, insufficient = false): DocumentSearchResult => ({ chunks: [], stats: { documents, keywordHits: 0, vectorHits: 0, identifierHits: 0, vectorsCompared: 0, ms: Date.now() - started }, insufficient, relevance: { applied: options.relevanceBar !== false, questionCoverage: 0, considered: 0, rejected: 0, best: 0, terms: [] } });
    const docIds = this.documentsInScope(scope, options);
    if (!docIds.length || !query.trim()) return empty(docIds.length);
    const inDocs = `c.document_id IN (${docIds.map(() => '?').join(',')})`;
    const pool = Math.max(limit * 4, 24);
    // Keyword candidates are re-ranked by how much of the question they hold, so more of them are read than are returned.
    const keywordPool = Math.max(pool, 120);

    // 1. Query analysis.
    const terms: SearchTerm[] = analyzeQueryTerms(query)
      .slice(0, 24)
      .map((t) => ({ ...t, parts: [], inside: [] }));
    const stems = terms.map((t) => t.stem);
    const identifiers = extractIdentifiers(query).slice(0, 8);
    const phrases = quotedPhrases(query).slice(0, 4);
    const numbers = [...new Set(query.match(/\d[\d.,:/-]*\d|\d/g) ?? [])].slice(0, 8);
    this.compounds(terms);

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

    // 2. Keyword search: every significant word under each of its forms — the stem, the verb stem of an
    // Estonian verbal noun ("tagastamine" also finds "tagastada") and the stem under a plural ending, as
    // prefixes; listed irregular forms ("õde" also finds "õe") and compounds holding the word, as exact words.
    const numberTerms = numbers.map((n) => tokenizeWords(n).filter((t) => ftsTerm(t))).filter((t) => t.length).map((t) => `"${t.join(' ')}"`);
    const main = [...terms.flatMap((t) => strongForms(t)), ...numberTerms];
    const keywordIds = main.length ? fts(main.join(' OR '), keywordPool) : [];
    if (keywordIds.length) ranks.push({ name: 'keyword', ids: keywordIds, weight: 1 });
    // The other consonant grade ("kauba" also finds "kaupa") and the parts of a compound the documents
    // do not hold as one word: weaker signs, ranked in a list of their own.
    const weak = terms.flatMap((t) => weakForms(t));
    const weakIds = weak.length ? fts([...main, ...weak].join(' OR '), keywordPool) : [];
    if (weakIds.length) ranks.push({ name: 'keyword', ids: weakIds, weight: 0.6 });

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
    const vectorRelevant = new Set<number>();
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
      const mean = scored.reduce((sum, v) => sum + v.value, 0) / Math.max(1, scored.length);
      const sigma = Math.sqrt(scored.reduce((sum, v) => sum + (v.value - mean) ** 2, 0) / Math.max(1, scored.length));
      // With few passages there is no distribution to stand out from; the floor alone decides.
      const standsOut = scored.length >= 20 ? mean + RELEVANCE.vectorSigmas * sigma : 0;
      const floor = Math.max(options.vectorFloor ?? RELEVANCE.vectorFloor, standsOut);
      for (const v of scored) if (v.value >= floor) vectorRelevant.add(v.id);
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
    // 5b. Relevance: how much of the question each candidate holds, by weighted words.
    const weights = this.termWeights(terms, numbers, inDocs, docIds);
    const total = weights.reduce((sum, w) => sum + w.weight, 0);
    const questionCoverage = total ? weights.filter((w) => w.present).reduce((sum, w) => sum + w.weight, 0) / total : 0;
    const coverage = new Map<number, number>();
    const foundWords = new Map<number, string[]>();
    for (const [id, entry] of fused) {
      const row = rows.get(id);
      if (!row) continue;
      const words: string[] = [];
      const covered = total ? passageCoverage(row, weights, words) / total : 0;
      foundWords.set(id, words);
      coverage.set(id, covered);
      entry.score *= 8 ** covered;
    }
    const applied = options.relevanceBar !== false;
    const exactIds = new Set<number>([...identifierIds, ...phraseIds]);
    const considered = fused.size;
    let best = 0;
    for (const value of coverage.values()) best = Math.max(best, value);
    const subjects = new Set(weights.filter((w) => w.term && !w.term.generic).map((w) => w.term!.word));
    const relevant = (id: number): boolean => {
      if (exactIds.has(id) || vectorRelevant.has(id)) return true;
      const covered = coverage.get(id) ?? 0;
      return questionCoverage >= RELEVANCE.minQuestionCoverage && covered >= RELEVANCE.minPassageCoverage && covered >= RELEVANCE.relativeToBest * best;
    };
    let kept = [...fused.entries()];
    if (applied) {
      const byScore = [...kept].sort((a, b) => b[1].score - a[1].score || a[0] - b[0]);
      const keep = new Set(byScore.filter(([id]) => relevant(id)).map(([id]) => id));
      if (questionCoverage >= RELEVANCE.listQuestionCoverage) {
        // Complementary passages: each adds a subject word of the question that the kept ones lack.
        const held = new Set([...keep].flatMap((id) => (foundWords.get(id) ?? []).filter((w) => subjects.has(w))));
        for (const [id] of byScore) {
          if (keep.has(id)) continue;
          const adds = (foundWords.get(id) ?? []).filter((w) => subjects.has(w) && !held.has(w));
          if (!adds.length) continue;
          keep.add(id);
          for (const w of adds) held.add(w);
        }
      }
      kept = kept.filter(([id]) => keep.has(id));
    }
    const relevance = { applied, questionCoverage: Math.round(questionCoverage * 1000) / 1000, considered, rejected: considered - kept.length, best: Math.round(best * 1000) / 1000, terms: weights.map((w) => ({ word: w.term?.word ?? w.number ?? '', weight: Math.round(w.weight * 100) / 100, present: w.present, generic: w.term?.generic ?? false })) };
    // Order by how much of the question a passage holds, in steps of a tenth, then by the fused score. A passage
    // that holds the question's words as words ranks above many that hold them only as parts of compounds, however
    // often those match ("kaupa … tagastada" above a thousand memos on "kaubaaluste" and "tagastuste"). A passage
    // that passes on its own (exact identifier, quoted phrase, strong vector match) is in the first step.
    const step = (id: number) => (exactIds.has(id) || vectorRelevant.has(id) ? RELEVANCE.coverageSteps : Math.floor((coverage.get(id) ?? 0) * RELEVANCE.coverageSteps + 1e-9));
    const ordered = kept.sort((a, b) => step(b[0]) - step(a[0]) || b[1].score - a[1].score || a[0] - b[0]);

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
        coverage: Math.round((coverage.get(hit.row.id) ?? 0) * 1000) / 1000,
        found: foundWords.get(hit.row.id) ?? [],
      });
    }
    return { chunks, stats: { documents: docIds.length, keywordHits: keywordIds.length, vectorHits: vectorIds.length, identifierHits: identifierIds.length + phraseIds.length, vectorsCompared, ms: Date.now() - started }, insufficient: applied && chunks.length === 0, relevance };
  }

  /** The index's own word list (a temporary view of the full-text index; nothing is stored). */
  private vocabulary(): boolean {
    if (this.vocabularyReady === undefined) {
      try {
        this.store.sqlite.prepare("CREATE VIRTUAL TABLE IF NOT EXISTS temp.document_fts_words USING fts5vocab('main', 'document_fts', 'row')").run();
        this.vocabularyReady = true;
      } catch {
        this.vocabularyReady = false; // compounds are then not taken apart; everything else works
      }
    }
    return this.vocabularyReady;
  }
  private vocabularyReady: boolean | undefined;

  private knownPrefix(prefix: string): boolean {
    return !!this.store.sqlite.prepare('SELECT 1 FROM temp.document_fts_words WHERE term >= ? AND term < ? LIMIT 1').get(prefix, `${prefix}\u{10ffff}`);
  }

  /**
   * Compounds, in both directions, from the words the index actually holds
   * (no word list of our own):
   *  - a long question word that occurs nowhere is split into two parts
   *    that both begin indexed words ("koolituseelarve" → koolitus + eelarve);
   *  - indexed words that end with a question word are searched as well
   *    ("kustuti" also finds "tulekustuti").
   */
  private compounds(terms: SearchTerm[]): void {
    if (!terms.length || !this.vocabulary()) return;
    try {
      for (const term of terms) {
        if (/\d/.test(term.word)) continue;
        // The shortest form of the word that is still five letters: "kustutite" is looked for as "kustut".
        const core = term.prefixes.filter((p) => p.length >= 5).sort((x, y) => x.length - y.length)[0];
        if (core) {
          const found = this.store.sqlite
            .prepare("SELECT term FROM temp.document_fts_words WHERE term LIKE ? ESCAPE '\\' AND length(term) <= ? LIMIT 6")
            .all(`%_${core.replace(/[\\%_]/g, (c) => `\\${c}`)}%`, core.length + 24) as Array<{ term: string }>;
          term.inside = found.map((f) => f.term).filter((t) => !!ftsTerm(t));
        }
        if (term.word.length < 8 || term.prefixes.some((p) => this.knownPrefix(p))) continue;
        let bestSplit: [string, string] | undefined;
        for (let i = 4; i <= term.word.length - 4; i += 1) {
          const head = regularStem(term.word.slice(0, i));
          const tail = regularStem(term.word.slice(i));
          if (head.length < 4 || tail.length < 4 || !this.knownPrefix(head) || !this.knownPrefix(tail)) continue;
          // The most even split: the least likely to be an ending mistaken for a word.
          if (!bestSplit || Math.min(head.length, tail.length) > Math.min(bestSplit[0].length, bestSplit[1].length)) bestSplit = [head, tail];
        }
        if (bestSplit) term.parts = bestSplit;
      }
    } catch {
      // the word list is an aid; a failure here must never break a search
    }
  }

  /** Weight of each question word, and whether it occurs anywhere in the searched documents. */
  private termWeights(terms: SearchTerm[], numbers: string[], inDocs: string, docIds: string[]): WeightedTerm[] {
    const sqlite = this.store.sqlite;
    let chunksTotal = 1;
    try {
      // In a small index every word is "rare" and frequency says nothing; counting as if there were at least
      // 1000 passages makes the words that were found weigh about as much as a word that was not.
      chunksTotal = Math.max(1000, (sqlite.prepare('SELECT count(*) AS n FROM document_chunks').get() as { n: number }).n);
    } catch {
      /* keep 1 */
    }
    const count = (match: string): number => {
      try {
        return (sqlite.prepare('SELECT count(*) AS n FROM document_fts WHERE document_fts MATCH ?').get(match) as { n: number }).n;
      } catch {
        return 0;
      }
    };
    const present = (match: string): boolean => {
      try {
        return !!sqlite.prepare(`SELECT 1 FROM document_fts JOIN document_chunks c ON c.id = document_fts.rowid WHERE document_fts MATCH ? AND ${inDocs} LIMIT 1`).get(match, ...docIds);
      } catch {
        return false;
      }
    };
    const out: WeightedTerm[] = [];
    for (const term of terms) {
      const forms = [...strongForms(term), ...weakForms(term)];
      if (!forms.length) continue;
      const match = forms.join(' OR ');
      const frequency = count(match);
      const idf = Math.log(1 + chunksTotal / (1 + frequency));
      const here = frequency > 0 && present(match);
      // A question word that occurs nowhere says nothing about the subject: it is left out of the sum.
      if (term.generic && !here) continue;
      out.push({ term, weight: (here ? idf : Math.min(idf, RELEVANCE.absentWeightCap)) * (term.generic ? RELEVANCE.genericWeight : 1), present: here });
    }
    for (const number of numbers) {
      const tokens = tokenizeWords(number).filter((t) => ftsTerm(t));
      if (!tokens.length) continue;
      const match = `"${tokens.join(' ')}"`;
      const frequency = count(match);
      const here = frequency > 0 && present(match);
      out.push({ number: tokens.join(' '), weight: here ? Math.log(1 + chunksTotal / (1 + frequency)) : RELEVANCE.absentWeightCap, present: here });
    }
    return out;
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
        out.push({ chunkId: chunk.id, documentId, filename: doc.filename, title: doc.title ?? doc.filename, documentKind: doc.kind, seq: chunk.seq, kind: chunk.kind, heading: chunk.heading, text, locator: chunk.locator, score: 0, matched: [], trimmed, coverage: 0, found: [] });
      }
    }
    return out;
  }
}

interface SearchTerm extends QueryTerm {
  /** Two word beginnings a compound was split into, when the documents do not hold it as one word. */
  parts: string[];
  /** Indexed compounds that end with or contain this word. */
  inside: string[];
}

interface WeightedTerm {
  term?: SearchTerm;
  number?: string;
  weight: number;
  present: boolean;
}

function strongForms(term: SearchTerm): string[] {
  return [...term.prefixes.filter((p) => ftsTerm(p)).map((p) => `"${p}"*`), ...[...term.exact, ...term.inside].filter((e) => ftsTerm(e)).map((e) => `"${e}"`)];
}

function weakForms(term: SearchTerm): string[] {
  const out = [...term.graded, ...term.parts].filter((p) => ftsTerm(p)).map((p) => `"${p}"*`);
  // A particle written together with its verb ("ülesütlemise"): the text must hold every part ("üles … öelda").
  const groups = term.components.map((c) => [...c.prefixes.filter((p) => ftsTerm(p)).map((p) => `"${p}"*`), ...c.exact.filter((e) => ftsTerm(e)).map((e) => `"${e}"`)]);
  if (groups.length && groups.every((g) => g.length)) out.push(`(${groups.map((g) => `(${g.join(' OR ')})`).join(' AND ')})`);
  return out;
}

/** The weight of the question's words this passage holds. */
function passageCoverage(row: Row, weights: WeightedTerm[], found?: string[]): number {
  const words = new Set(tokenizeWords(`${row.title ?? ''} ${row.heading} ${row.text}`));
  const list = [...words];
  // 1 when a word of the passage is this word with an ending; less when it is only the beginning of a compound.
  const starts = (prefix: string): number => {
    let best = 0;
    for (const w of list) {
      if (!w.startsWith(prefix)) continue;
      if (w.length - prefix.length <= MAX_ENDING || LONG_ENDING.test(w.slice(prefix.length))) return 1;
      best = RELEVANCE.compoundMatch;
    }
    return best;
  };
  const sequence = ` ${tokenizeWords(`${row.heading} ${row.text}`).join(' ')} `;
  let sum = 0;
  for (const w of weights) {
    if (w.number !== undefined) {
      if (sequence.includes(` ${w.number} `)) {
        sum += w.weight;
        found?.push(w.number);
      }
      continue;
    }
    const term = w.term!;
    let factor = Math.max(0, ...term.prefixes.map(starts));
    if (term.exact.some((e) => words.has(e)) || term.inside.some((e) => words.has(e))) factor = 1;
    if (factor < 1 && term.parts.length && term.parts.every((p) => starts(p) > 0)) factor = 1;
    if (factor < 1 && term.components.length && term.components.every((c) => c.exact.some((e) => words.has(e)) || c.prefixes.some((p) => starts(p) === 1))) factor = 1;
    if (factor < RELEVANCE.gradedMatch && term.graded.some((g) => starts(g) === 1)) factor = RELEVANCE.gradedMatch;
    if (factor === 0) continue;
    sum += w.weight * factor;
    found?.push(term.word);
  }
  return sum;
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
