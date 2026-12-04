import {
  detectEntities,
  detectSecrets,
  detectSensitive,
  extractIdentifiers,
  foldText,
  looksLikeInjection,
  type EntityType,
  type MemoryConfirmation,
  type MemoryCreatedBy,
  type MemoryKind,
  type MemoryLayer,
  type MemoryLongevity,
  type MemoryProvenance,
  type MemoryRecord,
  type TaskState,
} from '@cortexchat/core';
import type { MemoryGraph, RelationPredicate } from './graph.js';
import { contentHash, type ChangeAuthor, type SqliteMemoryStore } from './sqliteMemoryStore.js';

export interface CandidateEntity {
  type: EntityType;
  name: string;
}

export interface CandidateRelation {
  subject: CandidateEntity;
  predicate: RelationPredicate;
  object: CandidateEntity;
}

/** Something that might become a memory. Nothing is stored until it has passed `MemoryIngestor.ingest`. */
export interface MemoryCandidate {
  kind: MemoryKind;
  content: string;
  layer?: MemoryLayer;
  subject?: string;
  attribute?: string;
  projectId?: string;
  conversationId?: string;
  sourceMessageId?: string;
  quote?: string;
  provenance: MemoryProvenance;
  createdBy: MemoryCreatedBy;
  confidence?: number;
  importance?: number;
  longevity?: MemoryLongevity;
  taskState?: TaskState;
  pinned?: boolean;
  allowInIsolated?: boolean;
  /** The user said this replaces what they told us before. */
  update?: boolean;
  entities?: CandidateEntity[];
  relations?: CandidateRelation[];
}

export interface IngestPolicy {
  /**
   * What to do with sensitive personal details found by automatic
   * extraction: hold them for the user's approval, never store them, or
   * store them like anything else. Details the user explicitly asks to be
   * remembered are always stored (and marked sensitive).
   */
  sensitive: 'ask' | 'never' | 'store';
}

export type RejectionReason = 'empty' | 'too_long' | 'secret' | 'suppressed' | 'sensitive' | 'instruction_like';

export type IngestOutcome =
  | {
      status: 'stored';
      record: MemoryRecord;
      /** Earlier memories this one replaced. They are kept as history. */
      superseded: MemoryRecord[];
      /** Earlier memories this one disagrees with and did not replace; both are flagged. */
      conflicts: MemoryRecord[];
      /** True when it waits for the user's approval and is not used in prompts yet. */
      pending: boolean;
    }
  | { status: 'duplicate'; record: MemoryRecord }
  | { status: 'rejected'; reason: RejectionReason; detail?: string };

const MAX_CONTENT_CHARS = 2000;

/** How far a statement's origin can be trusted when it disagrees with another. */
export const AUTHORITY: Record<MemoryProvenance, number> = {
  user_explicit: 3,
  user_confirmed: 3,
  // Observed in the user's own message, or established from a tool result: better than a guess, weaker than a confirmation.
  user_stated: 2,
  tool_verified: 2,
  system: 1,
  inferred: 1,
  assistant: 0,
  external: 0,
};

/** The most confidence a memory can carry without the user's confirmation, however often it is seen again. */
export const UNCONFIRMED_CONFIDENCE_CAP = 0.9;

function numbersIn(text: string): string[] {
  return [...new Set(text.match(/\d+(?:[.,]\d+)?/g) ?? [])].sort();
}

/**
 * Whether two similarly worded statements state the same thing. Statements
 * that differ in an identifier or a number ("port 8080" / "port 8443") are
 * different facts however alike the words are.
 */
export function sameFacts(a: string, b: string): boolean {
  const ids = (t: string) => extractIdentifiers(t).map(foldText).sort().join('|');
  return ids(a) === ids(b) && numbersIn(a).join('|') === numbersIn(b).join('|');
}

function authorOf(createdBy: MemoryCreatedBy): ChangeAuthor {
  return createdBy === 'extraction' ? 'extraction' : createdBy === 'command' ? 'command' : createdBy === 'import' ? 'import' : createdBy === 'system' ? 'consolidation' : 'user';
}

/**
 * The only way anything becomes a stored memory — whether the user typed it
 * in the Memory Center, said "remember that…", a background job extracted
 * it, or it came from an import. Applies, in order:
 *
 *  1. secrets are never stored;
 *  2. information the user asked to forget is not learned again;
 *  3. text that tries to give the assistant orders about its own rules is
 *     not stored;
 *  4. sensitive personal details follow the user's setting;
 *  5. a statement already known is not stored twice — its source is added;
 *  6. a statement that replaces an older one supersedes it (history kept),
 *     and one that merely disagrees is flagged as a contradiction.
 */
export class MemoryIngestor {
  constructor(
    private readonly store: SqliteMemoryStore,
    private readonly graph: MemoryGraph,
  ) {}

  ingest(candidate: MemoryCandidate, policy: IngestPolicy): IngestOutcome {
    const content = candidate.content.replace(/\s+/g, ' ').trim();
    if (content.length < 3) return { status: 'rejected', reason: 'empty' };
    if (content.length > MAX_CONTENT_CHARS) return { status: 'rejected', reason: 'too_long' };

    const byUser = candidate.createdBy === 'manual' || candidate.createdBy === 'command';
    const author = authorOf(candidate.createdBy);

    const secrets = detectSecrets(`${content} ${candidate.subject ?? ''}`);
    if (secrets.found) return { status: 'rejected', reason: 'secret', detail: secrets.kinds.join(', ') };

    // The user saving something themselves overrides an earlier "forget this".
    if (!byUser && this.store.isSuppressed(content)) return { status: 'rejected', reason: 'suppressed' };

    if (looksLikeInjection(content)) return { status: 'rejected', reason: 'instruction_like' };

    const provenance = candidate.provenance;
    let confirmation: MemoryConfirmation = provenance === 'user_explicit' || provenance === 'user_confirmed' ? 'confirmed' : 'unconfirmed';
    let confidence = candidate.confidence ?? (confirmation === 'confirmed' ? 1 : 0.6);
    // What the assistant said, or what came from outside, is never more than an unverified note.
    if (provenance === 'assistant' || provenance === 'external') confidence = Math.min(confidence, 0.4);
    if (provenance === 'inferred') confidence = Math.min(confidence, 0.8);
    if (provenance === 'user_stated' || provenance === 'tool_verified') confidence = Math.min(Math.max(confidence, 0.7), UNCONFIRMED_CONFIDENCE_CAP);

    const sensitiveCategories = detectSensitive(content);
    const sensitive = sensitiveCategories.length > 0;
    if (sensitive && !byUser && candidate.createdBy !== 'import') {
      if (policy.sensitive === 'never') return { status: 'rejected', reason: 'sensitive', detail: sensitiveCategories.join(', ') };
      if (policy.sensitive === 'ask') confirmation = 'pending';
    }

    const projectId = candidate.projectId ?? null;

    // ---- Already known? ----
    const duplicate =
      this.store.findByHash(contentHash(content), projectId) ??
      this.store
        .findSimilar(content, { projectId, minSimilarity: 0.85, limit: 3 })
        .find((s) => sameFacts(content, s.record.content) && s.record.kind === candidate.kind)?.record;
    if (duplicate) {
      this.store.addSource(duplicate.id, {
        ...(candidate.conversationId ? { conversationId: candidate.conversationId } : {}),
        ...(candidate.sourceMessageId ? { messageId: candidate.sourceMessageId } : {}),
        ...(candidate.quote ? { quote: candidate.quote } : {}),
      });
      const strengthens = AUTHORITY[provenance] > AUTHORITY[duplicate.provenance] || (confirmation === 'confirmed' && duplicate.confirmation !== 'confirmed');
      const record = strengthens
        ? (this.store.update(duplicate.id, { provenance, confirmation: confirmation === 'pending' ? duplicate.confirmation : confirmation, confidence: Math.max(duplicate.confidence, confidence), verifiedAt: Date.now() }, author, 'stated again') ?? duplicate)
        : // Seeing an unconfirmed statement again raises confidence a little; it never confirms it.
          (this.store.update(duplicate.id, { confidence: Math.max(duplicate.confidence, Math.min(duplicate.confirmation === 'confirmed' ? 1 : UNCONFIRMED_CONFIDENCE_CAP, duplicate.confidence + 0.1)), verifiedAt: Date.now() }, author, 'seen again') ?? duplicate);
      return { status: 'duplicate', record };
    }

    // ---- Does it replace or contradict something? ----
    const rivals: MemoryRecord[] = [];
    if (candidate.subject && candidate.attribute) {
      rivals.push(...this.store.findSlot(candidate.subject, candidate.attribute, projectId).filter((r) => foldText(r.content) !== foldText(content)));
    }
    if (rivals.length === 0 && candidate.update) {
      // "Update my preference…": the closest existing statement of the same kind is the one meant.
      // A replacement shares its topic with the old statement but little else ("short answers" →
      // "detailed answers"), so the bar is low; it applies only because the user asked for an update.
      const closest = this.store.findSimilar(content, { projectId, kinds: [candidate.kind], minSimilarity: 0.2, limit: 1 })[0];
      if (closest) rivals.push(closest.record);
    }

    const toSupersede: MemoryRecord[] = [];
    const conflicts: MemoryRecord[] = [];
    for (const rival of rivals) {
      const stronger = AUTHORITY[provenance] >= AUTHORITY[rival.provenance];
      // A statement replaces an older one only when its source is at least as strong. "Actually I now prefer…"
      // observed in a chat does not overwrite something the user confirmed: it is flagged for them instead.
      if (confirmation !== 'pending' && stronger && !(rival.pinned && !byUser && AUTHORITY[provenance] < 3)) toSupersede.push(rival);
      else conflicts.push(rival);
    }

    const record = this.store.create({
      kind: candidate.kind,
      content,
      layer: layerFor(candidate.layer ?? defaultLayer(candidate.kind), projectId),
      ...(candidate.subject ? { subject: candidate.subject } : {}),
      ...(candidate.attribute ? { attribute: candidate.attribute } : {}),
      ...(projectId ? { projectId } : {}),
      ...(candidate.conversationId ? { conversationId: candidate.conversationId } : {}),
      ...(candidate.sourceMessageId ? { sourceMessageId: candidate.sourceMessageId } : {}),
      ...(candidate.quote ? { quote: candidate.quote } : {}),
      provenance,
      createdBy: candidate.createdBy,
      confidence,
      ...(candidate.importance !== undefined ? { importance: candidate.importance } : {}),
      sensitivity: sensitive ? 'sensitive' : 'normal',
      longevity: candidate.longevity ?? 'long',
      confirmation,
      ...(candidate.pinned ? { pinned: true } : {}),
      ...(candidate.allowInIsolated ? { allowInIsolated: true } : {}),
      ...(candidate.taskState ? { taskState: candidate.taskState } : {}),
    });
    this.store.logEvent('create', record.id, undefined, { by: candidate.createdBy, provenance, ...(sensitive ? { sensitive: sensitiveCategories } : {}) });

    for (const old of toSupersede) {
      this.store.supersede(old.id, record.id, author, candidate.update ? 'the user updated it' : 'newer statement about the same thing');
      this.graph.setRelationsOfMemory(old.id, 'superseded');
    }
    for (const rival of conflicts) this.store.markConflict(record.id, rival.id);

    this.link(record, candidate);

    return { status: 'stored', record: this.store.getRecord(record.id) ?? record, superseded: toSupersede, conflicts, pending: confirmation === 'pending' };
  }

  /** Connects a memory to the entities it mentions and records the relations it is evidence for. */
  link(record: MemoryRecord, candidate?: Pick<MemoryCandidate, 'entities' | 'relations'>): void {
    const projectId = record.projectId;
    const ids = new Map<string, string>();
    const resolve = (e: CandidateEntity): string | undefined => {
      const key = `${e.type}:${foldText(e.name)}`;
      const known = ids.get(key);
      if (known) return known;
      const entity = this.graph.upsertEntity(e.type, e.name, projectId);
      if (entity) ids.set(key, entity.id);
      return entity?.id;
    };
    for (const e of [...detectEntities(`${record.subject ?? ''} ${record.content}`), ...(candidate?.entities ?? [])]) resolve(e);
    for (const rel of candidate?.relations ?? []) {
      const subjectId = resolve(rel.subject);
      const objectId = resolve(rel.object);
      if (subjectId && objectId) {
        this.graph.addRelation({ subjectId, predicate: rel.predicate, objectId, memoryId: record.id, ...(projectId ? { projectId } : {}), confidence: record.confidence });
      }
    }
    this.graph.linkMemory(record.id, [...ids.values()]);
  }
}

/** The project layer is for memories that belong to a project; without one they are general knowledge. */
function layerFor(layer: MemoryLayer, projectId: string | null): MemoryLayer {
  return layer === 'project' && !projectId ? 'semantic' : layer;
}

export function defaultLayer(kind: MemoryKind): MemoryLayer {
  switch (kind) {
    case 'preference':
    case 'goal':
      return 'personal';
    case 'procedure':
      return 'procedural';
    case 'project':
    case 'task':
    case 'decision':
      return 'project';
    case 'event':
    case 'summary':
      return 'episodic';
    default:
      return 'semantic';
  }
}
