import {
  analyzeQueryTerms,
  canReadUnscoped,
  deniedProjectIds,
  LOCAL_OWNER_PRINCIPAL,
  detectLanguage,
  editDistance,
  estimateTokens,
  extractIdentifiers,
  identifierTokens,
  neutralizeForPrompt,
  significantStems,
  stem,
  stemMatches,
  tokenizeWords,
  typoTolerance,
  type MemoryRecord,
  type Principal,
  type QueryTerm,
  type RecallIntent,
} from '@cortexchat/core';
import type { MemoryGraph } from './graph.js';
import type { Project, ProjectStore } from './projects.js';
import type { SqliteMemoryStore } from './sqliteMemoryStore.js';

/**
 * Retrieval settings. These were fixed before the benchmark was run; the
 * benchmark reports against them and they are not tuned per data set.
 */
export const RECALL_DEFAULTS = {
  /** Most memories placed in one prompt (standing preferences are counted separately). */
  limit: 10,
  maxStanding: 8,
  /** Share of the memory token budget standing preferences may take. */
  standingShare: 0.35,
  /** Reciprocal-rank-fusion constant. */
  rrfK: 60,
  /** Share of the query's (rarity-weighted) words a memory must contain to count as relevant by keywords alone. */
  minCoverage: 0.5,
  /** Lower coverage is accepted when at least two different words match. */
  minCoverageTwoWords: 0.34,
  /** Cosine similarity at which meaning alone makes a memory relevant. */
  minSimilarity: 0.55,
  /** A looked-up memory scoring below this share of the best match is left out: weak echoes of a clear answer only dilute it. */
  minRelativeScore: 0.4,
  /** Half-life, in days, of the recency prior. */
  recencyHalfLifeDays: 180,
  candidatePool: 80,
  /** Keyword candidates taken from within the project the request is about, beside the store-wide ones. */
  scopedPool: 40,
} as const;

/** Why a memory was selected. Shown to the user next to the reply it influenced. */
export type RecallReason = 'keyword' | 'identifier' | 'meaning' | 'entity' | 'related' | 'project' | 'time' | 'topic' | 'standing' | 'conflict';

const SIGNAL_WEIGHT: Record<Exclude<RecallReason, 'standing' | 'conflict'>, number> = {
  identifier: 2,
  keyword: 1,
  meaning: 1,
  entity: 0.8,
  topic: 0.8,
  time: 0.7,
  project: 0.5,
  related: 0.4,
};

export interface RecallRequest {
  text: string;
  intent: RecallIntent;
  now: number;
  /** Token budget for everything memory adds to the prompt. */
  tokenBudget: number;
  /** The project of the conversation, if it belongs to one. */
  projectId?: string;
  /** Only this project's memories, plus global ones the user explicitly allowed. */
  isolated?: boolean;
  /** The prompt goes to a hosted model: sensitive memories are withheld. */
  hosted?: boolean;
  /** The query's vector, when an embedding backend answered in time. */
  embedding?: { vector: number[]; modelKey: string };
  /** Memories from these conversations are not used (for example temporary conversations). */
  excludeConversationIds?: string[];
  limit?: number;
  /**
   * Who the recall is for. Absent: the person at this PC. A paired device
   * (Phase 8A) reads only what its grants allow, and only while remote access
   * is on; `decideAccess` in core decides.
   */
  access?: { principal: Principal; remoteAccessEnabled: boolean };
}

/** Projects whose memories, summaries and instructions a recall must not supply, and whether data in no project may be read. */
export interface AccessScope {
  denied: ReadonlySet<string>;
  unscoped: boolean;
}

export interface RecalledMemory {
  record: MemoryRecord;
  score: number;
  reasons: RecallReason[];
  /** No longer true; supplied because the request asks about the past. */
  historical: boolean;
  projectName?: string;
}

export interface RecallResult {
  /** Standing preferences and procedures: always supplied, however the request reads. */
  standing: RecalledMemory[];
  /** Memories relevant to this request, best first. */
  memories: RecalledMemory[];
  /** The project the request is about, when one could be determined. */
  project?: Project;
  /** Set when the request means a project but several fit: the model is told to ask. */
  ambiguousProjects?: Project[];
  /** Short statements for the prompt: unresolved contradictions, an ambiguous reference. */
  notes: string[];
  stats: {
    candidates: number;
    /** Candidates that matched something but were judged not relevant enough to supply. */
    rejectedAsUnrelated: number;
    /** Sensitive memories withheld because the model is hosted. */
    withheldSensitive: number;
    /** Memories of other projects withheld. */
    withheldOtherProject: number;
    usedEmbedding: boolean;
    correctedWords: string[];
  };
}

const DAY = 24 * 60 * 60 * 1000;

function memoryTokens(record: MemoryRecord): number {
  return estimateTokens(record.content) + 12;
}

/** Fits ranked items into a token budget, skipping any that are too large for what is left. */
function fitBudget<T extends { record: MemoryRecord }>(items: T[], budget: number, limit: number): T[] {
  const out: T[] = [];
  let used = 0;
  for (const item of items) {
    if (out.length >= limit) break;
    const cost = memoryTokens(item.record);
    if (used + cost > budget) continue;
    out.push(item);
    used += cost;
  }
  return out;
}

/**
 * One memory as a line of the prompt's memory section. The text is
 * neutralised so stored content cannot pose as another speaker or as a new
 * section, and what is no longer true or not confirmed is labelled.
 */
export function renderMemoryLine(memory: RecalledMemory): string {
  const tags: string[] = [memory.record.kind];
  if (memory.projectName) tags.push(`project: ${neutralizeForPrompt(memory.projectName)}`);
  if (memory.historical) {
    tags.push(memory.record.validTo ? `previously, until ${isoDate(memory.record.validTo)} — no longer true` : 'previously — no longer true');
  } else if (memory.record.confirmation !== 'confirmed') {
    tags.push(memory.record.provenance === 'assistant' || memory.record.provenance === 'external' ? 'unverified' : 'inferred, not confirmed');
  }
  if (memory.reasons.includes('conflict')) tags.push('conflicts with another memory');
  tags.push(isoDate(memory.record.updatedAt));
  return `- [${tags.join('; ')}] ${neutralizeForPrompt(memory.record.content)}`;
}

function isoDate(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

interface CacheEntry {
  epoch: string;
  result: RecallResult;
}

/**
 * Chooses which stored memories a request should see.
 *
 * Candidates come from several independent signals — full-text keywords
 * (stemmed, Estonian and English), exact identifiers, vector similarity,
 * the knowledge graph, the project, the period of time and the kind of
 * question — and are combined by weighted reciprocal rank fusion, then
 * weighed by importance, confidence, confirmation and age. A relevance
 * gate keeps out memories that merely share a common word. Everything is
 * deterministic: no model is called here, and it works without embeddings.
 */
export class MemoryRetriever {
  private cache = new Map<string, CacheEntry>();

  constructor(
    private readonly store: SqliteMemoryStore,
    private readonly graph: MemoryGraph,
    private readonly projects: ProjectStore,
  ) {}

  recall(request: RecallRequest): RecallResult {
    const epoch = `${this.store.epoch}:${this.projects.epoch}`;
    const key = JSON.stringify([
      request.text,
      request.intent,
      request.projectId,
      request.isolated,
      request.hosted,
      request.tokenBudget,
      request.limit,
      request.excludeConversationIds,
      request.access ? [request.access.principal.kind === 'device' ? request.access.principal.deviceId : 'local', request.access.remoteAccessEnabled] : 'local',
      request.embedding ? [request.embedding.modelKey, request.embedding.vector.length, request.embedding.vector[0], request.embedding.vector[1]] : null,
      Math.floor(request.now / (60 * 60 * 1000)),
    ]);
    const cached = this.cache.get(key);
    if (cached && cached.epoch === epoch) return cached.result;
    const result = this.compute(request);
    if (this.cache.size >= 64) this.cache.delete(this.cache.keys().next().value as string);
    this.cache.set(key, { epoch, result });
    return result;
  }

  /**
   * Whether a memory may be used for this request: never one awaiting
   * approval, one from an excluded conversation, a sensitive one for a hosted
   * model, or one outside the conversation's project scope (another project
   * unless named; under isolation, only this project and what was allowed).
   */
  private scopeRule(
    request: Pick<RecallRequest, 'isolated' | 'hosted' | 'excludeConversationIds'>,
    conversationProject: Project | undefined,
    mentionedIds: ReadonlySet<string>,
    stats: { withheldSensitive: number; withheldOtherProject: number },
    access: AccessScope,
  ): (record: MemoryRecord) => boolean {
    const excluded = new Set(request.excludeConversationIds ?? []);
    const inScope = (record: MemoryRecord): boolean => {
      // Confidential projects and, for a device, everything it holds no grant for: never, whatever else applies.
      if (record.projectId ? access.denied.has(record.projectId) : !access.unscoped) return false;
      if (request.isolated && conversationProject) {
        return record.projectId === conversationProject.id || (!record.projectId && record.allowInIsolated);
      }
      if (conversationProject) {
        // Inside a project, another project's memories appear only when that project is named.
        return !record.projectId || record.projectId === conversationProject.id || mentionedIds.has(record.projectId);
      }
      return true;
    };
    return (record: MemoryRecord): boolean => {
      if (record.confirmation === 'pending') return false;
      if (record.conversationId && excluded.has(record.conversationId)) return false;
      if (request.hosted && record.sensitivity !== 'normal') {
        stats.withheldSensitive++;
        return false;
      }
      if (!inScope(record)) {
        stats.withheldOtherProject++;
        return false;
      }
      return true;
    };
  }

  /**
   * The single access decision (`decideAccess`, core) applied to every
   * project at once, on behalf of a conversation in `conversationProjectId`.
   */
  accessScope(request: Pick<RecallRequest, 'access'>, conversationProjectId: string | undefined, now: number): AccessScope {
    const context = {
      principal: request.access?.principal ?? LOCAL_OWNER_PRINCIPAL,
      remoteAccessEnabled: request.access?.remoteAccessEnabled ?? false,
      via: { projectId: conversationProjectId ?? null },
      kind: 'memory' as const,
      now,
    };
    const all = this.projects.list({ includeArchived: true }).map((p) => ({ id: p.id, confidential: p.confidential }));
    return { denied: deniedProjectIds(all, context), unscoped: canReadUnscoped(context) };
  }

  /**
   * Current memories that may answer a request for one exact value, under
   * exactly the same scope rules as recall: the conversation's project's
   * memories and the most recent others. Language-independent, so an
   * Estonian question can reach an English memory holding the value; the
   * caller decides which, if any, answers (`decideExactAnswer` in core).
   */
  exactCandidates(request: Pick<RecallRequest, 'text' | 'projectId' | 'isolated' | 'hosted' | 'excludeConversationIds' | 'access'>, limit = 400, now = Date.now()): RecalledMemory[] {
    const stats = { withheldSensitive: 0, withheldOtherProject: 0 };
    const access = this.accessScope(request, request.projectId, now);
    const ownProject = request.projectId ? this.projects.get(request.projectId) : undefined;
    const conversationProject = ownProject && !access.denied.has(ownProject.id) ? ownProject : undefined;
    // Naming a project the conversation may not read does not bring it in.
    const mentioned = request.isolated ? [] : this.projects.mentionedIn(request.text).map((m) => m.project).filter((p) => !access.denied.has(p.id));
    const usable = this.scopeRule(request, conversationProject, new Set(mentioned.map((p) => p.id)), stats, access);
    const projectNames = new Map(this.projects.list({ includeArchived: true }).map((p) => [p.id, p.name]));
    const seen = new Set<string>();
    const out: RecalledMemory[] = [];
    const lists = [
      ...(conversationProject ? [this.store.select({ projectId: conversationProject.id, limit })] : []),
      ...mentioned.map((p) => this.store.select({ projectId: p.id, limit })),
      this.store.select({ limit }),
    ];
    for (const record of lists.flat()) {
      if (seen.has(record.id) || record.status !== 'current' || !usable(record)) continue;
      seen.add(record.id);
      out.push({ record, score: 0, reasons: [], historical: false, ...(record.projectId && projectNames.has(record.projectId) ? { projectName: projectNames.get(record.projectId)! } : {}) });
    }
    return out;
  }

  private compute(request: RecallRequest): RecallResult {
    const { intent, text, now } = request;
    const limit = request.limit ?? RECALL_DEFAULTS.limit;
    const stats: RecallResult['stats'] = { candidates: 0, rejectedAsUnrelated: 0, withheldSensitive: 0, withheldOtherProject: 0, usedEmbedding: false, correctedWords: [] };
    const notes: string[] = [];
    const projectNames = new Map(this.projects.list({ includeArchived: true }).map((p) => [p.id, p.name]));

    // ---- Which project is this about? ----
    const access = this.accessScope(request, request.projectId, now);
    const ownProject = request.projectId ? this.projects.get(request.projectId) : undefined;
    const conversationProject = ownProject && !access.denied.has(ownProject.id) ? ownProject : undefined;
    // A project this conversation may not read is never the target, never "mentioned", never listed as a candidate.
    const mentioned = this.projects.mentionedIn(text).map((m) => m.project).filter((p) => !access.denied.has(p.id));
    let target: Project | undefined = conversationProject;
    let ambiguous: Project[] | undefined;
    if (!request.isolated && mentioned.length > 0) {
      // A project named in the message wins over the conversation's own.
      target = mentioned.find((p) => p.id !== conversationProject?.id) ?? mentioned[0];
    } else if (!target && intent.impliesProject) {
      const resolved = this.resolveImplied(intent, access);
      target = resolved.project;
      ambiguous = resolved.ambiguous;
      if (resolved.project && resolved.assumed) {
        // Not a silent guess: the model is told what was assumed, so it can say so.
        notes.push(
          `The request names no project. The most recently active one, "${neutralizeForPrompt(resolved.project.name)}", was assumed; say which project you are continuing with, so the user can correct it.`,
        );
      }
    }
    const mentionedIds = new Set(mentioned.map((p) => p.id));
    const usable = this.scopeRule(request, conversationProject, mentionedIds, stats, access);

    const wrap = (record: MemoryRecord, score: number, reasons: RecallReason[]): RecalledMemory => ({
      record,
      score,
      reasons,
      historical: record.status === 'superseded',
      ...(record.projectId && projectNames.has(record.projectId) ? { projectName: projectNames.get(record.projectId)! } : {}),
    });

    // ---- Standing preferences: supplied on every turn, in a small budget ----
    const standingScope = target?.id ?? conversationProject?.id;
    const standingCandidates = [
      ...this.store.select({ layers: ['procedural'], projectId: null, limit: 40 }),
      ...this.store.select({ kinds: ['preference'], projectId: null, limit: 40 }),
      ...(standingScope ? this.store.select({ layers: ['procedural'], projectId: standingScope, limit: 20 }) : []),
      ...(standingScope ? this.store.select({ kinds: ['preference'], projectId: standingScope, limit: 20 }) : []),
    ];
    const standingSeen = new Set<string>();
    const standing = fitBudget(
      standingCandidates
        .filter((r) => !standingSeen.has(r.id) && standingSeen.add(r.id))
        // Only what the user said or confirmed is followed as a preference.
        .filter((r) => r.confirmation === 'confirmed' && usable(r))
        .sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.importance - a.importance || b.updatedAt - a.updatedAt)
        .map((r) => wrap(r, r.importance, ['standing'])),
      Math.floor(request.tokenBudget * RECALL_DEFAULTS.standingShare),
      RECALL_DEFAULTS.maxStanding,
    );

    const base: RecallResult = { standing, memories: [], ...(target ? { project: target } : {}), ...(ambiguous ? { ambiguousProjects: ambiguous } : {}), notes, stats };
    if (ambiguous && ambiguous.length > 1) {
      notes.push(
        `The request refers to a project without naming it, and several stored projects fit: ${ambiguous
          .slice(0, 6)
          .map((p) => neutralizeForPrompt(p.name))
          .join(', ')}. Unless the conversation makes clear which one is meant, ask the user which project they mean before assuming.`,
      );
    }
    if (intent.need === 'standing') return base;

    // ---- Candidates, one ranked list per signal ----
    const lists = new Map<Exclude<RecallReason, 'standing' | 'conflict'>, string[]>();
    const stems = significantStems(text);
    const identifiers = extractIdentifiers(text);
    const phrases = identifiers.map(identifierTokens).filter((p) => p.length > 0);

    // Words nobody ever stored may be misspellings of words that were.
    const extraStems: string[] = [];
    if (stems.length > 0) {
      const frequency = this.store.documentFrequency(stems);
      for (const s of stems) {
        const tolerance = typoTolerance(s);
        if ((frequency.get(s) ?? 0) > 0 || tolerance === 0) continue;
        const close = this.store
          .vocabulary(s.slice(0, 1), 4000)
          // Compared as whole words (and as stems), so a typo is corrected to a near-identical word, never to a longer compound.
          .filter((v) => Math.abs(v.term.length - s.length) <= tolerance + 3 && Math.min(editDistance(v.term, s, tolerance), editDistance(stem(v.term), s, tolerance)) <= tolerance)
          .sort((a, b) => b.documents - a.documents)
          .slice(0, 2);
        for (const c of close) {
          extraStems.push(c.term);
          stats.correctedWords.push(`${s}→${c.term}`);
        }
      }
    }
    const queryStems = [...new Set([...stems, ...extraStems])];

    if (queryStems.length > 0) lists.set('keyword', this.store.ftsSearch(text, RECALL_DEFAULTS.candidatePool, [], extraStems, undefined, true).map((h) => h.id));
    // "What is our staging address?", asked inside a project, names nothing that tells projects apart:
    // every project's staging address matches equally, and in a large store this project's own may not be
    // among the first candidates at all. The same words are therefore also searched within the project the
    // request is about. This adds candidates only; each still has to pass the relevance gate below. A message
    // that names its project needs no such help: the name itself tells the projects apart.
    const scopedKeyword = target && mentioned.length === 0 && queryStems.length > 0 ? this.store.ftsSearch(text, RECALL_DEFAULTS.scopedPool, [], extraStems, target.id, true).map((h) => h.id) : [];
    if (phrases.length > 0) {
      const hits = new Map<string, number>();
      for (const phrase of phrases) {
        for (const h of this.store.ftsMatch(`"${phrase.join(' ')}"`, 30)) hits.set(h.id, Math.max(hits.get(h.id) ?? 0, h.score));
      }
      lists.set('identifier', [...hits.entries()].sort((a, b) => b[1] - a[1]).map(([id]) => id));
    }

    const similarity = new Map<string, number>();
    if (request.embedding && request.embedding.vector.length > 0) {
      stats.usedEmbedding = true;
      const hits = this.store.vectorSearch(request.embedding.vector, request.embedding.modelKey, 40);
      for (const h of hits) similarity.set(h.id, h.similarity);
      lists.set('meaning', hits.filter((h) => h.similarity >= RECALL_DEFAULTS.minSimilarity * 0.7).map((h) => h.id));
    }

    const entities = this.graph.findMentioned(text);
    if (entities.length > 0) {
      const expanded = this.graph.expand(
        entities.map((e) => e.id),
        { includeHistory: intent.wantsHistory, limit: 60 },
      );
      lists.set('entity', expanded.direct);
      lists.set('related', expanded.related);
    }

    const aboutProject = target && (mentioned.length > 0 || intent.impliesProject || intent.refersBack || intent.topic !== undefined);
    if (target && aboutProject) {
      lists.set('project', this.store.select({ projectId: target.id, includeSuperseded: intent.wantsHistory, limit: 40 }).map((r) => r.id));
    }

    if (intent.timeRange) {
      lists.set(
        'time',
        this.store.select({ from: intent.timeRange.from, to: intent.timeRange.to, includeSuperseded: intent.wantsHistory, limit: 60 }).map((r) => r.id),
      );
    }

    if (intent.topic) {
      const scope = target ? { projectId: target.id } : {};
      const picked =
        intent.topic === 'user'
          ? [...this.store.select({ layers: ['personal'], limit: 30 }), ...this.store.select({ kinds: ['preference', 'goal', 'procedure'], limit: 30 })]
          : intent.topic === 'projects'
            ? this.store.select({ kinds: ['project', 'task', 'decision'], limit: 40 })
            : intent.topic === 'tasks'
              ? this.store.select({ kinds: ['task'], openTasksOnly: true, ...scope, limit: 40 })
              : this.store.select({ kinds: ['decision'], ...scope, limit: 40 });
      lists.set('topic', [...new Set(picked.map((r) => r.id))]);
    } else if (intent.refersBack && intent.preferRecent && queryStems.length <= 2) {
      // "What did we agree last time?" names nothing: the most recent decisions and tasks are what is meant.
      lists.set('topic', this.store.select({ kinds: ['decision', 'task'], ...(target ? { projectId: target.id } : {}), limit: 12 }).map((r) => r.id));
    }

    // ---- Fuse ----
    const fused = new Map<string, { score: number; reasons: Set<RecallReason> }>();
    const signals: Array<[Exclude<RecallReason, 'standing' | 'conflict'>, string[]]> = [...lists];
    if (scopedKeyword.length > 0) signals.push(['keyword', scopedKeyword]);
    const keywordSeen = new Set<string>();
    for (const [signal, ids] of signals) {
      ids.forEach((id, rank) => {
        // A memory found by both keyword searches is counted once (by the store-wide one, which comes first):
        // the scoped search adds candidates, it does not rank a project's memory above an equally good global one.
        if (signal === 'keyword') {
          if (keywordSeen.has(id)) return;
          keywordSeen.add(id);
        }
        const entry = fused.get(id) ?? { score: 0, reasons: new Set<RecallReason>() };
        entry.score += SIGNAL_WEIGHT[signal] / (RECALL_DEFAULTS.rrfK + rank + 1);
        entry.reasons.add(signal);
        fused.set(id, entry);
      });
    }
    stats.candidates = fused.size;
    if (fused.size === 0) return base;

    const ranked = [...fused.entries()].sort((a, b) => b[1].score - a[1].score).slice(0, 300);
    const records = new Map(this.store.getMany(ranked.map(([id]) => id)).map((r) => [r.id, r]));
    if (request.embedding) {
      const missing = ranked.map(([id]) => id).filter((id) => !similarity.has(id));
      for (const [id, value] of this.store.vectorSimilarities(request.embedding.vector, request.embedding.modelKey, missing)) similarity.set(id, value);
    }

    // Rare words say more about relevance than common ones.
    const frequency = this.store.documentFrequency(queryStems);
    const total = Math.max(this.store.indexedCount(), 1);
    const weightOf = (s: string) => Math.log(1 + total / (1 + (frequency.get(s) ?? 0)));
    // The name of a project says where to look, not what is asked: when the message
    // also says something specific, that is what a memory has to match.
    const projectStems = new Set(mentioned.flatMap((p) => significantStems(p.name)));
    const specific = stems.filter((s) => !projectStems.has(s));
    const gateStems = specific.length > 0 ? specific : stems;
    const projectIsEnough = Boolean(aboutProject) && (specific.length === 0 || (intent.impliesProject && mentioned.length === 0) || intent.refersBack || intent.topic !== undefined);
    const totalWeight = gateStems.reduce((sum, s) => sum + weightOf(s), 0);
    const termByStem = new Map(analyzeQueryTerms(text).map((t) => [t.stem, t] as const));
    const correctionFor = new Map<string, string[]>();
    for (const pair of stats.correctedWords) {
      const [from, to] = pair.split('→') as [string, string];
      correctionFor.set(from, [...(correctionFor.get(from) ?? []), to]);
    }

    const scored: RecalledMemory[] = [];
    for (const [id, entry] of ranked) {
      const record = records.get(id);
      if (!record) continue;
      if (record.status === 'superseded' ? !intent.wantsHistory : record.status !== 'current') continue;
      if (!usable(record)) continue;

      // ---- Relevance gate ----
      const words = tokenizeWords(`${record.subject ?? ''} ${record.attribute ?? ''} ${record.content}`);
      let matched = 0;
      let matchedWeight = 0;
      for (const s of gateStems) {
        const forms = [s, ...(correctionFor.get(s) ?? [])];
        const term = termByStem.get(s);
        let factor = words.some((w) => forms.some((f) => stemMatches(f, w))) ? 1 : 0;
        if (factor === 0 && term) factor = questionFormMatch(term, words, record.content);
        if (factor > 0) {
          matched++;
          matchedWeight += weightOf(s) * factor;
        }
      }
      const coverage = totalWeight > 0 ? matchedWeight / totalWeight : 0;
      const similar = similarity.get(id) ?? 0;
      const reasons = entry.reasons;
      // A question that names a project is not answered from a different project's memory.
      if (mentionedIds.size > 0 && record.projectId && !mentionedIds.has(record.projectId) && record.projectId !== conversationProject?.id && !reasons.has('identifier')) {
        stats.rejectedAsUnrelated++;
        continue;
      }
      const relevant =
        reasons.has('identifier') ||
        (reasons.has('entity') && (specific.length === 0 || matched > 0 || projectIsEnough)) ||
        reasons.has('topic') ||
        (reasons.has('time') && (intent.refersBack || intent.topic !== undefined || coverage > 0)) ||
        // Belonging to the project that was named, plus one of the specific words, is two signals agreeing.
        (reasons.has('project') && (projectIsEnough || matched > 0)) ||
        coverage >= RECALL_DEFAULTS.minCoverage ||
        (coverage >= RECALL_DEFAULTS.minCoverageTwoWords && matched >= 2) ||
        similar >= RECALL_DEFAULTS.minSimilarity;
      if (!relevant) {
        stats.rejectedAsUnrelated++;
        continue;
      }
      if (!reasons.has('keyword') || coverage === 0) reasons.delete('keyword');
      if (similar < RECALL_DEFAULTS.minSimilarity) reasons.delete('meaning');
      if (reasons.size === 0) reasons.add('keyword');

      // ---- Priors ----
      const ageDays = Math.max(now - record.updatedAt, 0) / DAY;
      const halfLife = intent.preferRecent ? 30 : RECALL_DEFAULTS.recencyHalfLifeDays;
      const recency = record.status === 'superseded' ? 1 : 0.6 + 0.4 * Math.pow(0.5, ageDays / halfLife);
      let prior = (0.5 + 0.5 * record.importance) * (0.6 + 0.4 * record.confidence) * recency;
      if (record.confirmation !== 'confirmed') prior *= 0.85;
      if (record.pinned) prior *= 1.15;
      if (record.status === 'superseded') prior *= 0.9;
      if (intent.timeRange && record.createdAt >= intent.timeRange.from && record.createdAt < intent.timeRange.to) prior *= 1.3;
      if (target && record.projectId === target.id) prior *= 1.25;
      else if (target && record.projectId && !mentionedIds.has(record.projectId)) prior *= 0.5;
      // Agreement between words and meaning counts for more than either alone.
      const agreement = 1 + 0.5 * coverage + (similar >= RECALL_DEFAULTS.minSimilarity ? 0.3 * similar : 0);

      scored.push(wrap(record, entry.score * prior * agreement, [...reasons]));
    }

    scored.sort((a, b) => b.score - a.score || b.record.updatedAt - a.record.updatedAt);
    // A direct question with a clear best match: drop the weak echoes. Overviews ("what do you know…",
    // "what did we decide…") and references to earlier work keep everything that passed the gate.
    if (scored.length > 1 && intent.topic === undefined && !intent.refersBack && !intent.timeRange && !(intent.impliesProject && mentioned.length === 0)) {
      const floor = scored[0]!.score * RECALL_DEFAULTS.minRelativeScore;
      const kept = scored.filter((m) => m.score >= floor || m.reasons.includes('identifier'));
      stats.rejectedAsUnrelated += scored.length - kept.length;
      scored.length = 0;
      scored.push(...kept);
    }
    const standingIds = new Set(standing.map((s) => s.record.id));
    const standingTokens = standing.reduce((sum, s) => sum + memoryTokens(s.record), 0);
    const memories = fitBudget(
      scored.filter((m) => !standingIds.has(m.record.id)),
      Math.max(request.tokenBudget - standingTokens, 0),
      limit,
    );

    // ---- Unresolved contradictions among what was selected ----
    const selected = new Set(memories.map((m) => m.record.id));
    for (const memory of [...memories]) {
      const otherId = memory.record.conflictWith;
      if (!otherId || memory.historical) continue;
      const other = selected.has(otherId) ? memories.find((m) => m.record.id === otherId)?.record : this.store.getRecord(otherId);
      if (!other || other.status !== 'current' || !usable(other)) continue;
      if (!memory.reasons.includes('conflict')) memory.reasons.push('conflict');
      if (!selected.has(otherId)) {
        memories.push(wrap(other, memory.score * 0.99, ['conflict']));
        selected.add(otherId);
      }
      const note = `Two stored memories disagree and it is not known which is right: "${neutralizeForPrompt(memory.record.content)}" and "${neutralizeForPrompt(other.content)}". Do not present either as certain; say that they conflict or ask the user.`;
      const mirrored = notes.some((n) => n.includes(neutralizeForPrompt(memory.record.content)) && n.includes(neutralizeForPrompt(other.content)));
      if (!mirrored) notes.push(note);
    }

    return { ...base, memories };
  }

  /** Works out which project "my website" / "the previous project" means, or reports that several fit. */
  private resolveImplied(intent: RecallIntent, access: AccessScope): { project?: Project; ambiguous?: Project[]; assumed?: boolean } {
    const active = this.projects.list().filter((p) => (p.status === 'active' || p.status === 'paused') && !access.denied.has(p.id));
    if (active.length === 0) return {};
    if (active.length === 1) return { project: active[0]! };

    let fitting = active;
    if (intent.referencedTypes.includes('website')) {
      const withSite = active.filter((p) => p.urls.length > 0 || this.graph.listEntities(2000).some((e) => e.type === 'website' && e.projectId === p.id));
      if (withSite.length > 0) fitting = withSite;
    } else if (intent.referencedTypes.includes('repository')) {
      const withRepo = active.filter((p) => Boolean(p.repository));
      if (withRepo.length > 0) fitting = withRepo;
    }
    if (fitting.length === 1) return { project: fitting[0]! };

    // "the previous project", "continue where we left off": the one worked on most recently.
    if (intent.refersBack && (intent.preferRecent || intent.wantsHistory)) {
      const recent = this.projects.mostRecent();
      if (recent && fitting.some((p) => p.id === recent.id)) return { project: recent, assumed: true };
    }
    return { ambiguous: fitting };
  }
}

/** Counts less than a match of the stem itself: the other consonant grade is a rule about letters, not a dictionary. */
const GRADED_MATCH = 0.7;

/**
 * How far a memory's words hold a question word under its question-time
 * forms (`analyzeQueryTerms`), when the stem alone did not match: 1 for a
 * derived verb stem, a listed irregular form or every part of a particle
 * compound ("üles" … "öelda") or an English-looking Estonian form in a
 * memory not written in English; `GRADED_MATCH` for the other consonant
 * grade; 0 otherwise.
 */
function questionFormMatch(term: QueryTerm, words: string[], content: string): number {
  const has = (prefixes: string[], exact: string[]) => words.some((w) => exact.includes(w) || prefixes.some((p) => stemMatches(p, w)));
  if (has(term.prefixes.slice(1), term.exact)) return 1;
  // "last" is "laps" only in a memory that is not written in English.
  if (term.ambiguous.length > 0 && has([], term.ambiguous) && detectLanguage(content).language !== 'en') return 1;
  if (term.components.length > 0 && term.components.every((c) => has(c.prefixes, c.exact))) return 1;
  if (term.graded.length > 0 && has(term.graded, [])) return GRADED_MATCH;
  return 0;
}
