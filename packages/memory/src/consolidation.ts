import type { Db } from '@cortexchat/db';
import { memoryItems } from '@cortexchat/db';
import { foldText, normalizeForHash, type MemoryProvenance, type MemoryRecord } from '@cortexchat/core';
import { and, eq, isNotNull, sql } from 'drizzle-orm';
import type { MemoryGraph } from './graph.js';
import { sameFacts } from './ingest.js';
import type { ProjectStore } from './projects.js';
import type { SqliteMemoryStore } from './sqliteMemoryStore.js';

const DAY = 24 * 60 * 60 * 1000;

export interface ConsolidationOptions {
  now?: number;
  /**
   * Days after which a short-lived, unconfirmed, never-pinned memory that
   * was not used is archived. 0 turns archiving off. Archiving is not
   * deletion: an archived memory can be restored.
   */
  archiveUnusedAfterDays: number;
  /** Upper bound on memories examined for near-duplicates in one run. */
  maxExamined?: number;
  signal?: AbortSignal;
}

export interface ConsolidationReport {
  merged: number;
  superseded: number;
  conflicts: number;
  confidenceLowered: number;
  archived: number;
  projectSummaries: number;
  orphanEntitiesRemoved: number;
  hashesBackfilled: number;
  /** Memories newly connected to an entity they name (the entity became known after the memory was stored). */
  linksAdded: number;
}

const AUTHORITY: Record<MemoryProvenance, number> = { user_explicit: 3, user_confirmed: 3, user_stated: 2, tool_verified: 2, system: 1, inferred: 1, assistant: 0, external: 0 };

/** Of two memories that say the same thing, the one to keep: user-stated, then confirmed, then pinned, then the older. */
function keeper(a: MemoryRecord, b: MemoryRecord): [keep: MemoryRecord, drop: MemoryRecord] {
  const rank = (r: MemoryRecord) => AUTHORITY[r.provenance] * 100 + (r.confirmation === 'confirmed' ? 10 : 0) + (r.pinned ? 5 : 0);
  if (rank(a) !== rank(b)) return rank(a) > rank(b) ? [a, b] : [b, a];
  return a.createdAt <= b.createdAt ? [a, b] : [b, a];
}

/**
 * Keeps the memory store tidy without a model: merges duplicates (sources
 * preserved), resolves or flags statements that fill the same slot, lowers
 * confidence in unconfirmed guesses nobody used, archives what the
 * retention setting allows, refreshes project summaries, links memories to
 * the things they name, and compacts the search index.
 *
 * Nothing is deleted. Every change is a recorded, reversible status change;
 * pinned and user-stated memories are never archived or overruled.
 */
export function consolidateMemories(deps: { db: Db; store: SqliteMemoryStore; graph: MemoryGraph; projects: ProjectStore }, options: ConsolidationOptions): ConsolidationReport {
  const { db, store, graph, projects } = deps;
  const now = options.now ?? Date.now();
  const report: ConsolidationReport = { merged: 0, superseded: 0, conflicts: 0, confidenceLowered: 0, archived: 0, projectSummaries: 0, orphanEntitiesRemoved: 0, hashesBackfilled: 0, linksAdded: 0 };
  const stop = () => options.signal?.aborted === true;

  report.hashesBackfilled = store.backfillHashes(2000);

  // ---- Exact duplicates: same normalised text in the same project scope ----
  const duplicateGroups = db
    .select({ hash: memoryItems.contentHash, projectId: memoryItems.projectId })
    .from(memoryItems)
    .where(and(eq(memoryItems.ownerId, store.ownerId), eq(memoryItems.status, 'current'), isNotNull(memoryItems.contentHash)))
    .groupBy(memoryItems.contentHash, memoryItems.projectId)
    .having(sql`count(*) > 1`)
    .limit(500)
    .all();
  for (const group of duplicateGroups) {
    if (stop()) return report;
    const rows = db
      .select({ id: memoryItems.id })
      .from(memoryItems)
      .where(
        and(
          eq(memoryItems.ownerId, store.ownerId),
          eq(memoryItems.status, 'current'),
          eq(memoryItems.contentHash, group.hash ?? ''),
          group.projectId ? eq(memoryItems.projectId, group.projectId) : sql`${memoryItems.projectId} IS NULL`,
        ),
      )
      .all();
    const records = store.getMany(rows.map((r) => r.id));
    let keep = records[0];
    for (const other of records.slice(1)) {
      if (!keep) break;
      const [k, d] = keeper(keep, other);
      store.merge(d.id, k.id, 'consolidation');
      keep = k;
      report.merged++;
    }
  }

  // ---- Near duplicates among recently changed memories ----
  const recent = store.select({ from: now - 14 * DAY, limit: options.maxExamined ?? 300 });
  const gone = new Set<string>();
  for (const record of recent) {
    if (stop()) return report;
    if (gone.has(record.id) || record.kind === 'summary') continue;
    const twins = store
      .findSimilar(record.content, { projectId: record.projectId ?? null, kinds: [record.kind], minSimilarity: 0.85, limit: 4 })
      .filter((s) => s.record.id !== record.id && !gone.has(s.record.id) && sameFacts(record.content, s.record.content));
    for (const twin of twins) {
      const [k, d] = keeper(record, twin.record);
      store.merge(d.id, k.id, 'consolidation');
      gone.add(d.id);
      report.merged++;
      if (d.id === record.id) break;
    }
  }

  // ---- Same slot, different statements: newer wins when it is at least as trustworthy; otherwise flag ----
  const slots = db
    .select({ id: memoryItems.id, subject: memoryItems.subject, attribute: memoryItems.attribute, projectId: memoryItems.projectId })
    .from(memoryItems)
    .where(and(eq(memoryItems.ownerId, store.ownerId), eq(memoryItems.status, 'current'), isNotNull(memoryItems.subject), isNotNull(memoryItems.attribute), sql`${memoryItems.confirmation} != 'pending'`))
    .limit(20000)
    .all();
  const bySlot = new Map<string, string[]>();
  for (const row of slots) {
    const key = `${row.projectId ?? ''}|${normalizeForHash(row.subject ?? '')}|${normalizeForHash(row.attribute ?? '')}`;
    bySlot.set(key, [...(bySlot.get(key) ?? []), row.id]);
  }
  for (const ids of bySlot.values()) {
    if (stop()) return report;
    if (ids.length < 2) continue;
    const members = store.getMany(ids).sort((a, b) => a.createdAt - b.createdAt);
    for (let i = 0; i < members.length - 1; i++) {
      const older = members[i]!;
      const newer = members[i + 1]!;
      if (foldText(older.content) === foldText(newer.content)) continue;
      if (AUTHORITY[newer.provenance] >= AUTHORITY[older.provenance] && !(older.pinned && AUTHORITY[newer.provenance] < 3)) {
        store.supersede(older.id, newer.id, 'consolidation', 'newer statement about the same thing');
        graph.setRelationsOfMemory(older.id, 'superseded');
        report.superseded++;
      } else if (older.conflictWith !== newer.id) {
        store.markConflict(older.id, newer.id);
        report.conflicts++;
      }
    }
  }

  // ---- Unconfirmed guesses nobody used lose confidence over time ----
  const stale = db
    .select({ id: memoryItems.id })
    .from(memoryItems)
    .where(
      and(
        eq(memoryItems.ownerId, store.ownerId),
        eq(memoryItems.status, 'current'),
        eq(memoryItems.confirmation, 'unconfirmed'),
        eq(memoryItems.pinned, false),
        eq(memoryItems.useCount, 0),
        sql`${memoryItems.kind} != 'summary'`,
        sql`${memoryItems.confidence} > 0.2`,
        sql`coalesce(${memoryItems.verifiedAt}, ${memoryItems.createdAt}) < ${now - 60 * DAY}`,
      ),
    )
    .limit(200)
    .all();
  for (const row of stale) {
    if (stop()) return report;
    const record = store.getRecord(row.id);
    if (!record) continue;
    store.update(row.id, { confidence: Math.max(0.2, record.confidence * 0.85), verifiedAt: now }, 'consolidation', 'not confirmed and not used for 60 days');
    report.confidenceLowered++;
  }

  // ---- Archive, only as far as the retention setting allows ----
  if (options.archiveUnusedAfterDays > 0) {
    const cutoff = now - options.archiveUnusedAfterDays * DAY;
    const candidates = db
      .select({ id: memoryItems.id })
      .from(memoryItems)
      .where(
        and(
          eq(memoryItems.ownerId, store.ownerId),
          eq(memoryItems.status, 'current'),
          eq(memoryItems.pinned, false),
          eq(memoryItems.longevity, 'short'),
          sql`${memoryItems.confirmation} != 'confirmed'`,
          sql`${memoryItems.provenance} NOT IN ('user_explicit', 'user_confirmed')`,
          sql`${memoryItems.kind} != 'summary'`,
          sql`${memoryItems.lastAccessedAt} < ${cutoff}`,
          sql`${memoryItems.createdAt} < ${cutoff}`,
        ),
      )
      .limit(500)
      .all();
    for (const row of candidates) {
      if (stop()) return report;
      store.archive(row.id, `short-lived, unconfirmed and unused for ${options.archiveUnusedAfterDays} days`, 'consolidation');
      report.archived++;
    }
  }

  // ---- Project summaries, compiled from the project's current memories ----
  for (const project of projects.list()) {
    if (stop()) return report;
    const summary = compileProjectSummary(store, project.id);
    if (summary !== project.summary) {
      projects.setSummary(project.id, summary);
      report.projectSummaries++;
    }
  }

  // ---- Connections: a memory that names something known is linked to it ----
  // Only links what the text literally names; no relation between things is ever made up here.
  for (const record of store.select({ limit: options.maxExamined ?? 400 })) {
    if (stop()) return report;
    const named = graph.findMentioned(`${record.subject ?? ''} ${record.content}`).filter((e) => !e.projectId || !record.projectId || e.projectId === record.projectId);
    if (named.length === 0) continue;
    const linked = new Set(graph.entitiesOf(record.id).map((e) => e.id));
    const fresh = named.filter((e) => !linked.has(e.id)).map((e) => e.id);
    if (fresh.length > 0) {
      graph.linkMemory(record.id, fresh);
      report.linksAdded += fresh.length;
    }
  }

  report.orphanEntitiesRemoved = graph.removeOrphans();
  // Keeps keyword search fast as the store grows.
  store.optimizeIndex();
  store.logEvent('consolidation', undefined, undefined, { ...report });
  return report;
}

export type ProjectSummarySection = { key: 'decisions' | 'openTasks' | 'facts'; items: string[] };

/**
 * The project digest as structured sections: the interface puts the headings
 * in the user's language; the items are the user's stored memories, unchanged.
 */
export function projectSummarySections(store: SqliteMemoryStore, projectId: string): ProjectSummarySection[] {
  const records = store.select({ projectId, limit: 200 }).filter((r) => r.kind !== 'summary' && r.sensitivity === 'normal');
  const top = (kinds: string[], n: number, filter: (r: MemoryRecord) => boolean = () => true) =>
    records
      .filter((r) => kinds.includes(r.kind) && filter(r))
      .sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.importance - a.importance || b.updatedAt - a.updatedAt)
      .slice(0, n)
      .map((r) => r.content);
  const sections: ProjectSummarySection[] = [
    { key: 'decisions', items: top(['decision'], 5) },
    { key: 'openTasks', items: top(['task'], 6, (r) => r.taskState !== 'done') },
    { key: 'facts', items: top(['fact', 'project', 'entity_relation', 'goal'], 8) },
  ];
  return sections.filter((s) => s.items.length > 0);
}

const SECTION_TITLES: Record<ProjectSummarySection['key'], string> = { decisions: 'Decisions', openTasks: 'Open tasks', facts: 'Facts' };

/**
 * A short factual digest of a project: decisions, open tasks and key facts, most important first. No model involved.
 * This plain-text form goes into prompts and the stored project row; the interface shows `projectSummarySections` with
 * translated headings.
 */
export function compileProjectSummary(store: SqliteMemoryStore, projectId: string, maxChars = 1200): string {
  const text = projectSummarySections(store, projectId)
    .map((s) => `${SECTION_TITLES[s.key]}:\n${s.items.map((i) => `- ${i}`).join('\n')}`)
    .join('\n\n');
  return text.length > maxChars ? `${text.slice(0, maxChars - 1).trimEnd()}…` : text;
}
