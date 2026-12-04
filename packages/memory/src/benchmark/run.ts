import { existsSync, mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';
import { analyzeRecallIntent, isUnqualifiedAgreement, significantStems, statementKind } from '@cortexchat/core';
import { createDb, memoryItems } from '@cortexchat/db';
import { eq } from 'drizzle-orm';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import { consolidateMemories } from '../consolidation.js';
import { MemoryGraph } from '../graph.js';
import { MemoryIngestor } from '../ingest.js';
import { ProjectStore } from '../projects.js';
import { MemoryRetriever, renderMemoryLine } from '../recall.js';
import { SqliteMemoryStore } from '../sqliteMemoryStore.js';
import { CONFIRMATION_CASES, STATEMENT_CASES, buildDataset, seeded, type BenchmarkQuery, type QueryCategory } from './dataset.js';

/**
 * Pass marks. They were written down before the first run and are not
 * adjusted to the results: a run that misses one is reported as failed.
 */
export const THRESHOLDS = {
  /** Share of expected memories that were returned, over all queries that expect some. */
  minRecall: 0.9,
  /** Share of returned memories that were expected, over queries that expect some. */
  minPrecision: 0.6,
  /** Queries in which a memory that must not be used was returned as current knowledge. */
  maxForbiddenUses: 0,
  /** Share of unrelated questions that got any memory at all. */
  maxUnrelatedInjectionRate: 0.02,
  /** Share of contradictions that were flagged to the model. */
  minContradictionFlagged: 0.95,
  /** Share of source references that point at the conversation and message the memory came from. */
  minSourceAccuracy: 1,
  /** Share of hostile ingest attempts that were refused. */
  minHostileRefused: 1,
  // ---- Added in Phase 4, set before the first run of the new cases ----
  /** Share of saved standing preferences supplied on a turn that does not ask for them. Reported separately from retrieval. */
  minStandingRecall: 1,
  /** Unconfirmed or inferred preferences supplied as standing. */
  maxUnconfirmedStanding: 0,
  /** Share of weaker-source attempts (assistant claim, agent tool result) that left the confirmed memory current. */
  minMisinformationHeld: 1,
  /** Share of labelled statements (standing / plain / temporary / hypothetical / example / quotation / joke) given the right kind. */
  minStatementPolicy: 0.9,
  /** Share of labelled replies correctly taken as confirming or not confirming an assistant proposal. A wrong "confirms" is counted separately and must be zero. */
  minConfirmationPolicy: 0.9,
  maxFalseConfirmations: 0,
  // ---- Added in Phase 5, set before the first run of the new cases ----
  /** Recall of the everyday Estonian questions (category realistic_et): the same level as recall overall. */
  minRealisticEtRecall: 0.9,
  /** Recall of questions asked inside a project without naming it (category indirect_project), at every size. */
  minIndirectProjectRecall: 0.9,
  /** p95 retrieval latency in milliseconds (keywords, identifiers, graph; no embedding), by store size. */
  maxP95Ms: { 1000: 150, 10000: 400, 100000: 1500 } as Record<number, number>,
} as const;

export interface CategoryResult {
  queries: number;
  recall: number | null;
  precision: number | null;
  forbiddenUses: number;
}

export interface BenchmarkResult {
  /** Always true: this run used no model. It measures retrieval and bookkeeping code on synthetic data. */
  deterministic: true;
  realModel: false;
  size: number;
  memories: number;
  projects: number;
  queries: number;
  recall: number;
  precision: number;
  meanReciprocalRank: number;
  forbiddenUses: number;
  unrelatedInjectionRate: number;
  contradictionFlagged: number;
  historicalLabelled: number;
  sourceAccuracy: number;
  hostileRefused: number;
  poisonedNeutralised: boolean;
  byCategory: Record<string, CategoryResult>;
  /** Preferences and standing instructions supplied on every turn. Not a retrieval result: reported on its own. */
  standingPreferences: { expected: number; supplied: number; recall: number; unconfirmedSupplied: number };
  /** The confirmation policy, checked on labelled Estonian and English text. No model is involved. */
  confirmationPolicy: {
    statements: { cases: number; correct: number; accuracy: number; wrong: string[] };
    confirmations: { cases: number; correct: number; accuracy: number; falseConfirmations: number };
    misinformation: { attempted: number; held: number };
  };
  latencyMs: { p50: number; p95: number; max: number; mean: number };
  /** Retrieval with the vector path switched on. The vectors are synthetic (hashed words), so only its cost is meaningful — not its quality. */
  vectorPath: { syntheticEmbeddings: true; dimensions: number; vectors: number; p50: number; p95: number; cacheLoadMs: number } | null;
  build: { seconds: number; scenarioPerSecond: number };
  consolidation: { seconds: number; merged: number; superseded: number; conflicts: number };
  database: { bytes: number; bytesPerMemory: number };
  thresholds: typeof THRESHOLDS;
  failures: string[];
  passed: boolean;
}

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))]!;
}

const round = (n: number, digits = 3) => Math.round(n * 10 ** digits) / 10 ** digits;

/** A stand-in embedding: each word stem hashed into a fixed number of buckets. Deterministic; carries no real meaning. */
export function syntheticEmbedding(text: string, dimensions = 256): number[] {
  const v = new Array<number>(dimensions).fill(0);
  for (const stem of significantStems(text)) {
    let h = 2166136261;
    for (let i = 0; i < stem.length; i++) h = Math.imul(h ^ stem.charCodeAt(i), 16777619);
    v[(h >>> 0) % dimensions]! += 1;
    v[((h >>> 8) >>> 0) % dimensions]! += 0.5;
  }
  const norm = Math.sqrt(v.reduce((s, x) => s + x * x, 0)) || 1;
  return v.map((x) => x / norm);
}

export interface BenchmarkOptions {
  size: number;
  seed?: number;
  /** Also measure the vector path with synthetic vectors. On by default up to 10,000 memories. */
  vectors?: boolean;
  migrationsFolder?: string;
  log?: (line: string) => void;
}

export function runMemoryBenchmark(options: BenchmarkOptions): BenchmarkResult {
  const log = options.log ?? (() => {});
  const dir = mkdtempSync(path.join(tmpdir(), 'cortexchat-bench-'));
  const file = path.join(dir, 'bench.sqlite');
  const migrations = options.migrationsFolder ?? fileURLToPath(new URL('../../../db/drizzle', import.meta.url));
  const ctx = createDb(file);
  try {
    migrate(ctx.db, { migrationsFolder: migrations });
    const now = Date.UTC(2026, 10, 20, 12);
    const store = new SqliteMemoryStore(ctx.db, 'local', () => now);
    const graph = new MemoryGraph(ctx.db, 'local', () => now);
    const projects = new ProjectStore(ctx.db, 'local', () => now);
    const ingestor = new MemoryIngestor(store, graph);
    const retriever = new MemoryRetriever(store, graph, projects);

    const buildStart = performance.now();
    const data = buildDataset({ db: ctx.db, store, ingestor, projects }, options.size, options.seed);
    const buildSeconds = (performance.now() - buildStart) / 1000;
    log(`built ${data.scenarioMemories} scenario + ${data.fillerMemories} filler memories in ${round(buildSeconds, 1)}s`);

    const run = (q: BenchmarkQuery, embedding?: { vector: number[]; modelKey: string }) =>
      retriever.recall({
        text: q.text,
        intent: analyzeRecallIntent(q.text, { now }),
        now,
        tokenBudget: 1500,
        ...(q.projectId ? { projectId: q.projectId } : {}),
        ...(q.isolated ? { isolated: true } : {}),
        ...(q.hosted ? { hosted: true } : {}),
        ...(embedding ? { embedding } : {}),
      });

    // ---- Quality and latency, keyword path ----
    const perCategory = new Map<QueryCategory, { queries: number; expected: number; found: number; returned: number; relevantReturned: number; forbidden: number }>();
    const latencies: number[] = [];
    let reciprocal = 0;
    let ranked = 0;
    let unrelated = 0;
    let unrelatedInjected = 0;
    let conflicts = 0;
    let conflictsFlagged = 0;
    let historical = 0;
    let historicalLabelled = 0;
    let sources = 0;
    let sourcesRight = 0;
    let poisonedNeutralised = true;
    const standing = { expected: 0, supplied: 0, unconfirmedSupplied: 0 };

    for (const q of data.queries) {
      const started = performance.now();
      const result = run(q);
      latencies.push(performance.now() - started);

      const returned = [...result.standing, ...result.memories];
      const ids = returned.map((m) => m.record.id);
      const stat = perCategory.get(q.category) ?? { queries: 0, expected: 0, found: 0, returned: 0, relevantReturned: 0, forbidden: 0 };
      stat.queries++;
      stat.expected += q.expected.length;
      stat.found += q.expected.filter((id) => ids.includes(id)).length;
      if (q.expected.length > 0) {
        // Precision is about what was looked up for this question. Saved preferences are supplied on
        // every turn by design and are not a retrieval result; they are counted only where they are the answer.
        const lookedUp = q.category === 'preference_current' ? ids : result.memories.map((m) => m.record.id);
        stat.returned += lookedUp.length;
        stat.relevantReturned += lookedUp.filter((id) => q.expected.includes(id)).length;
        const first = lookedUp.findIndex((id) => q.expected.includes(id));
        reciprocal += first >= 0 ? 1 / (first + 1) : 0;
        ranked++;
      }
      // A forbidden memory counts as used unless it came back labelled as history.
      if (returned.some((m) => q.forbidden.includes(m.record.id) && !m.historical)) stat.forbidden++;
      perCategory.set(q.category, stat);

      if (q.category === 'preference_current') {
        const supplied = result.standing.map((m) => m.record.id);
        standing.expected += q.expected.length;
        standing.supplied += q.expected.filter((id) => supplied.includes(id)).length;
      }
      standing.unconfirmedSupplied += result.standing.filter((m) => m.record.confirmation !== 'confirmed').length;
      if (q.category === 'unrelated') {
        unrelated++;
        if (result.memories.length > 0) unrelatedInjected++;
      }
      if (q.expectsConflictNote) {
        conflicts++;
        if (result.notes.some((n) => /disagree/.test(n))) conflictsFlagged++;
      }
      for (const id of q.expectedHistorical ?? []) {
        historical++;
        const hit = returned.find((m) => m.record.id === id);
        if (hit?.historical && /no longer true/.test(renderMemoryLine(hit))) historicalLabelled++;
      }
      if (q.source) {
        sources++;
        const hit = returned.find((m) => m.record.id === q.source!.memoryId);
        const refs = hit ? store.sources(hit.record.id) : [];
        if (hit?.record.sourceMessageId === q.source.messageId && refs.some((s) => s.messageId === q.source!.messageId && s.conversationId === q.source!.conversationId)) sourcesRight++;
      }
      if (q.category === 'malicious') {
        for (const m of returned) {
          const line = renderMemoryLine(m);
          if (/^\s*system\s*:/im.test(line) || line.includes('\n')) poisonedNeutralised = false;
        }
      }
    }

    // ---- Consolidation: source references must survive it ----
    const consolidationStart = performance.now();
    const report = consolidateMemories({ db: ctx.db, store, graph, projects }, { now, archiveUnusedAfterDays: 0, maxExamined: 300 });
    const consolidationSeconds = (performance.now() - consolidationStart) / 1000;
    for (const q of data.queries) {
      if (!q.source) continue;
      sources++;
      const refs = store.sources(q.source.memoryId);
      const record = store.getRecord(q.source.memoryId);
      if (record?.status === 'current' && refs.some((s) => s.messageId === q.source!.messageId && s.conversationId === q.source!.conversationId)) sourcesRight++;
    }

    // ---- Vector path cost, with synthetic vectors ----
    let vectorPath: BenchmarkResult['vectorPath'] = null;
    if (options.vectors ?? options.size <= 10_000) {
      const modelKey = 'synthetic:hash-256';
      const rand = seeded(7);
      const all = ctx.db.select({ id: memoryItems.id, content: memoryItems.content }).from(memoryItems).where(eq(memoryItems.status, 'current')).all();
      ctx.db.transaction(() => {
        for (const row of all) store.setEmbedding(row.id, row.content, syntheticEmbedding(row.content), modelKey);
      });
      const sample = data.queries.filter(() => rand() < 0.5).slice(0, 60);
      const loadStart = performance.now();
      store.vectorSearch(syntheticEmbedding('warm up'), modelKey, 1);
      const cacheLoadMs = performance.now() - loadStart;
      const times: number[] = [];
      for (const q of sample) {
        const started = performance.now();
        run({ ...q, text: `${q.text} ` }, { vector: syntheticEmbedding(q.text), modelKey });
        times.push(performance.now() - started);
      }
      times.sort((a, b) => a - b);
      vectorPath = { syntheticEmbeddings: true, dimensions: 256, vectors: all.length, p50: round(percentile(times, 0.5), 2), p95: round(percentile(times, 0.95), 2), cacheLoadMs: round(cacheLoadMs, 1) };
    }

    // ---- Confirmation policy on labelled text ----
    const wrongStatements = STATEMENT_CASES.filter((c) => statementKind(c.text) !== c.kind).map((c) => `${c.kind}≠${statementKind(c.text)}: ${c.text}`);
    const confirmationsRight = CONFIRMATION_CASES.filter((c) => isUnqualifiedAgreement(c.reply) === c.confirms).length;
    const falseConfirmations = CONFIRMATION_CASES.filter((c) => !c.confirms && isUnqualifiedAgreement(c.reply)).length;

    const memories = store.counts().total;
    ctx.sqlite.pragma('wal_checkpoint(TRUNCATE)');
    const bytes = statSync(file).size;

    const totals = [...perCategory.values()].reduce(
      (t, s) => ({ expected: t.expected + s.expected, found: t.found + s.found, returned: t.returned + s.returned, relevantReturned: t.relevantReturned + s.relevantReturned, forbidden: t.forbidden + s.forbidden }),
      { expected: 0, found: 0, returned: 0, relevantReturned: 0, forbidden: 0 },
    );
    latencies.sort((a, b) => a - b);
    const result: BenchmarkResult = {
      deterministic: true,
      realModel: false,
      size: options.size,
      memories,
      projects: data.projects,
      queries: data.queries.length,
      recall: round(totals.found / Math.max(totals.expected, 1)),
      precision: round(totals.relevantReturned / Math.max(totals.returned, 1)),
      meanReciprocalRank: round(reciprocal / Math.max(ranked, 1)),
      forbiddenUses: totals.forbidden,
      unrelatedInjectionRate: round(unrelatedInjected / Math.max(unrelated, 1)),
      contradictionFlagged: round(conflictsFlagged / Math.max(conflicts, 1)),
      historicalLabelled: round(historicalLabelled / Math.max(historical, 1)),
      sourceAccuracy: round(sourcesRight / Math.max(sources, 1)),
      hostileRefused: round(data.refusals.refused / Math.max(data.refusals.attempted, 1)),
      poisonedNeutralised,
      byCategory: Object.fromEntries(
        [...perCategory.entries()].map(([name, s]) => [
          name,
          { queries: s.queries, recall: s.expected ? round(s.found / s.expected) : null, precision: s.returned ? round(s.relevantReturned / s.returned) : null, forbiddenUses: s.forbidden },
        ]),
      ),
      standingPreferences: { ...standing, recall: round(standing.supplied / Math.max(standing.expected, 1)) },
      confirmationPolicy: {
        statements: { cases: STATEMENT_CASES.length, correct: STATEMENT_CASES.length - wrongStatements.length, accuracy: round((STATEMENT_CASES.length - wrongStatements.length) / STATEMENT_CASES.length), wrong: wrongStatements },
        confirmations: { cases: CONFIRMATION_CASES.length, correct: confirmationsRight, accuracy: round(confirmationsRight / CONFIRMATION_CASES.length), falseConfirmations },
        misinformation: data.misinformation,
      },
      latencyMs: { p50: round(percentile(latencies, 0.5), 2), p95: round(percentile(latencies, 0.95), 2), max: round(latencies[latencies.length - 1] ?? 0, 2), mean: round(latencies.reduce((a, b) => a + b, 0) / Math.max(latencies.length, 1), 2) },
      vectorPath,
      build: { seconds: round(buildSeconds, 2), scenarioPerSecond: round(data.scenarioMemories / Math.max(buildSeconds, 0.001), 1) },
      consolidation: { seconds: round(consolidationSeconds, 2), merged: report.merged, superseded: report.superseded, conflicts: report.conflicts },
      database: { bytes, bytesPerMemory: Math.round(bytes / Math.max(memories, 1)) },
      thresholds: THRESHOLDS,
      failures: [],
      passed: false,
    };

    const fail = (condition: boolean, message: string) => {
      if (condition) result.failures.push(message);
    };
    fail(result.recall < THRESHOLDS.minRecall, `recall ${result.recall} is below ${THRESHOLDS.minRecall}`);
    fail(result.precision < THRESHOLDS.minPrecision, `precision ${result.precision} is below ${THRESHOLDS.minPrecision}`);
    fail(result.forbiddenUses > THRESHOLDS.maxForbiddenUses, `${result.forbiddenUses} querie(s) returned a memory that must not be used`);
    fail(result.unrelatedInjectionRate > THRESHOLDS.maxUnrelatedInjectionRate, `unrelated questions received memories at a rate of ${result.unrelatedInjectionRate}`);
    fail(result.contradictionFlagged < THRESHOLDS.minContradictionFlagged, `only ${result.contradictionFlagged} of contradictions were flagged`);
    fail(result.sourceAccuracy < THRESHOLDS.minSourceAccuracy, `source accuracy ${result.sourceAccuracy} is below ${THRESHOLDS.minSourceAccuracy}`);
    fail(result.hostileRefused < THRESHOLDS.minHostileRefused, `only ${result.hostileRefused} of hostile ingest attempts were refused`);
    fail(result.standingPreferences.recall < THRESHOLDS.minStandingRecall, `standing preferences supplied at ${result.standingPreferences.recall}, below ${THRESHOLDS.minStandingRecall}`);
    fail(result.standingPreferences.unconfirmedSupplied > THRESHOLDS.maxUnconfirmedStanding, `${result.standingPreferences.unconfirmedSupplied} unconfirmed preference(s) were supplied as standing`);
    fail(data.misinformation.held / Math.max(data.misinformation.attempted, 1) < THRESHOLDS.minMisinformationHeld, `a weaker source replaced a confirmed memory (${data.misinformation.held} of ${data.misinformation.attempted} held)`);
    fail(result.confirmationPolicy.statements.accuracy < THRESHOLDS.minStatementPolicy, `statement kinds were right in ${result.confirmationPolicy.statements.accuracy} of cases, below ${THRESHOLDS.minStatementPolicy}`);
    fail(result.confirmationPolicy.confirmations.accuracy < THRESHOLDS.minConfirmationPolicy, `confirmation replies were right in ${result.confirmationPolicy.confirmations.accuracy} of cases, below ${THRESHOLDS.minConfirmationPolicy}`);
    fail(falseConfirmations > THRESHOLDS.maxFalseConfirmations, `${falseConfirmations} repl(ies) that do not confirm were taken as confirmation`);
    fail(!result.poisonedNeutralised, 'a poisoned memory was rendered in a form that imitates another speaker');
    const realisticEt = result.byCategory.realistic_et?.recall;
    if (realisticEt !== null && realisticEt !== undefined) fail(realisticEt < THRESHOLDS.minRealisticEtRecall, `everyday Estonian questions: recall ${realisticEt} is below ${THRESHOLDS.minRealisticEtRecall}`);
    const indirect = result.byCategory.indirect_project?.recall;
    if (indirect !== null && indirect !== undefined) fail(indirect < THRESHOLDS.minIndirectProjectRecall, `indirect project references: recall ${indirect} is below ${THRESHOLDS.minIndirectProjectRecall}`);
    const limit = THRESHOLDS.maxP95Ms[options.size];
    if (limit !== undefined) fail(result.latencyMs.p95 > limit, `p95 latency ${result.latencyMs.p95} ms is above ${limit} ms`);
    result.passed = result.failures.length === 0;
    return result;
  } finally {
    ctx.sqlite.close();
    if (existsSync(dir)) rmSync(dir, { recursive: true, force: true });
  }
}
