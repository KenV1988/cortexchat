import {
  MEMORY_KINDS,
  MEMORY_LAYERS,
  MEMORY_PROVENANCES,
  detectSecrets,
  detectSensitive,
  looksLikeInjection,
  type MemoryRecord,
} from '@cortexchat/core';
import { z } from 'zod';
import { RELATION_PREDICATES, isEntityType, type MemoryGraph } from './graph.js';
import type { MemoryIngestor } from './ingest.js';
import type { ProjectStore } from './projects.js';
import { contentHash, type SqliteMemoryStore } from './sqliteMemoryStore.js';

export const EXPORT_FORMAT = 'cortexchat-memory';
export const EXPORT_VERSION = 1;

const sourceSchema = z.object({
  conversationId: z.string().max(200).optional(),
  messageId: z.string().max(200).optional(),
  quote: z.string().max(1000).optional(),
  createdAt: z.number().optional(),
});

const memorySchema = z.object({
  id: z.string().min(1).max(200),
  kind: z.enum(MEMORY_KINDS),
  layer: z.enum(MEMORY_LAYERS).optional(),
  subject: z.string().max(200).optional(),
  attribute: z.string().max(120).optional(),
  content: z.string().trim().min(1).max(10_000),
  project: z.string().max(200).optional(),
  provenance: z.enum(MEMORY_PROVENANCES).optional(),
  createdAt: z.number().optional(),
  updatedAt: z.number().optional(),
  confidence: z.number().min(0).max(1).optional(),
  importance: z.number().min(0).max(1).optional(),
  sensitivity: z.enum(['normal', 'personal', 'sensitive']).optional(),
  longevity: z.enum(['short', 'medium', 'long', 'permanent']).optional(),
  confirmation: z.enum(['confirmed', 'unconfirmed', 'pending']).optional(),
  status: z.enum(['current', 'superseded', 'archived', 'merged']).optional(),
  replacedBy: z.string().max(200).optional(),
  validFrom: z.number().optional(),
  validTo: z.number().optional(),
  pinned: z.boolean().optional(),
  allowInIsolated: z.boolean().optional(),
  taskState: z.enum(['open', 'in_progress', 'blocked', 'done']).optional(),
  conflictWith: z.string().max(200).optional(),
  sources: z.array(sourceSchema).max(50).optional(),
});

const projectSchema = z.object({
  name: z.string().trim().min(1).max(200),
  aliases: z.array(z.string().max(200)).max(50).optional(),
  description: z.string().max(4000).optional(),
  instructions: z.string().max(20_000).optional(),
  status: z.enum(['active', 'paused', 'done', 'archived']).optional(),
  repository: z.string().max(500).nullish(),
  urls: z.array(z.string().max(500)).max(50).optional(),
});

const relationSchema = z.object({
  subject: z.object({ type: z.string(), name: z.string().min(1).max(120) }),
  predicate: z.enum(RELATION_PREDICATES),
  object: z.object({ type: z.string(), name: z.string().min(1).max(120) }),
  memoryId: z.string().max(200).optional(),
  status: z.enum(['current', 'superseded']).optional(),
});

/** The shape of an export file. Also accepts the pre-Phase-3 form (a bare list of `{kind, content}`). */
export const memoryExportSchema = z.object({
  format: z.literal(EXPORT_FORMAT).optional(),
  version: z.number().optional(),
  exportedAt: z.number().optional(),
  projects: z.array(projectSchema).max(2000).optional(),
  memories: z.array(memorySchema).max(200_000),
  relations: z.array(relationSchema).max(200_000).optional(),
});

export type MemoryExport = z.infer<typeof memoryExportSchema>;
export type ExportedMemory = z.infer<typeof memorySchema>;

export interface ImportReport {
  imported: number;
  /** Already present with the same text in the same project: not stored again. */
  duplicates: number;
  /** Not imported, by reason. */
  skipped: { secret: number; instruction_like: number; suppressed: number };
  projectsCreated: number;
  relations: number;
}

/**
 * Everything the memory system knows, as plain JSON a person can read:
 * memories with their provenance, status, history links and sources;
 * projects; relations. Vectors are left out — they are rebuilt.
 */
export function exportMemories(deps: { store: SqliteMemoryStore; graph: MemoryGraph; projects: ProjectStore }, now = Date.now()): MemoryExport {
  const projects = deps.projects.list({ includeArchived: true });
  const names = new Map(projects.map((p) => [p.id, p.name]));
  const memories: ExportedMemory[] = [];
  for (let offset = 0; ; offset += 1000) {
    const page = deps.store.list({ limit: 1000, offset }).items;
    for (const r of page) memories.push(toExported(r, names, deps.store));
    if (page.length < 1000) break;
  }
  return {
    format: EXPORT_FORMAT,
    version: EXPORT_VERSION,
    exportedAt: now,
    projects: projects.map((p) => ({
      name: p.name,
      aliases: p.aliases,
      description: p.description,
      instructions: p.instructions,
      status: p.status,
      ...(p.repository ? { repository: p.repository } : {}),
      urls: p.urls,
    })),
    memories,
    relations: deps.graph.listRelations({ includeHistory: true, limit: 100_000 }).map((r) => ({
      subject: { type: r.subject.type, name: r.subject.name },
      predicate: r.predicate,
      object: { type: r.object.type, name: r.object.name },
      ...(r.memoryId ? { memoryId: r.memoryId } : {}),
      status: r.status,
    })),
  };
}

function toExported(r: MemoryRecord, projectNames: Map<string, string>, store: SqliteMemoryStore): ExportedMemory {
  const project = r.projectId ? projectNames.get(r.projectId) : undefined;
  return {
    id: r.id,
    kind: r.kind,
    layer: r.layer,
    ...(r.subject ? { subject: r.subject } : {}),
    ...(r.attribute ? { attribute: r.attribute } : {}),
    content: r.content,
    ...(project ? { project } : {}),
    provenance: r.provenance,
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
    confidence: r.confidence,
    importance: r.importance,
    sensitivity: r.sensitivity,
    longevity: r.longevity,
    confirmation: r.confirmation,
    status: r.status,
    ...(r.replacedBy ? { replacedBy: r.replacedBy } : {}),
    ...(r.validFrom ? { validFrom: r.validFrom } : {}),
    ...(r.validTo ? { validTo: r.validTo } : {}),
    pinned: r.pinned,
    allowInIsolated: r.allowInIsolated,
    ...(r.taskState ? { taskState: r.taskState } : {}),
    ...(r.conflictWith ? { conflictWith: r.conflictWith } : {}),
    sources: store.sources(r.id).map((s) => ({
      ...(s.conversationId ? { conversationId: s.conversationId } : {}),
      ...(s.messageId ? { messageId: s.messageId } : {}),
      ...(s.quote ? { quote: s.quote } : {}),
      createdAt: s.createdAt,
    })),
  };
}

/**
 * Loads an export. Memories keep their provenance, confirmation, status and
 * history links. An import is still untrusted input: secrets and
 * instruction-like text are not stored, what the user asked to forget stays
 * forgotten, and nothing already present is duplicated. Sources that point
 * at conversations which do not exist here keep their quote only.
 */
export function importMemories(deps: { store: SqliteMemoryStore; graph: MemoryGraph; projects: ProjectStore; ingestor: MemoryIngestor }, data: MemoryExport): ImportReport {
  const { store, graph, projects, ingestor } = deps;
  const report: ImportReport = { imported: 0, duplicates: 0, skipped: { secret: 0, instruction_like: 0, suppressed: 0 }, projectsCreated: 0, relations: 0 };

  const projectIds = new Map<string, string>();
  const projectFor = (name: string | undefined): string | undefined => {
    if (!name) return undefined;
    const known = projectIds.get(name);
    if (known) return known;
    let project = projects.findByName(name);
    if (!project) {
      project = projects.create({ name });
      report.projectsCreated++;
    }
    projectIds.set(name, project.id);
    return project.id;
  };
  for (const p of data.projects ?? []) {
    const existing = projects.findByName(p.name);
    if (existing) {
      projectIds.set(p.name, existing.id);
      continue;
    }
    const created = projects.create({
      name: p.name,
      ...(p.aliases ? { aliases: p.aliases } : {}),
      ...(p.description ? { description: p.description } : {}),
      ...(p.instructions ? { instructions: p.instructions } : {}),
      ...(p.status ? { status: p.status } : {}),
      ...(p.repository ? { repository: p.repository } : {}),
      ...(p.urls ? { urls: p.urls } : {}),
    });
    projectIds.set(p.name, created.id);
    report.projectsCreated++;
  }

  // Old id → id here, so history links and relations can be re-pointed.
  const idMap = new Map<string, string>();
  const links: Array<{ id: string; replacedBy?: string; conflictWith?: string; status?: ExportedMemory['status']; validTo?: number }> = [];

  for (const m of data.memories) {
    if (detectSecrets(`${m.content} ${m.subject ?? ''}`).found) {
      report.skipped.secret++;
      continue;
    }
    if (looksLikeInjection(m.content)) {
      report.skipped.instruction_like++;
      continue;
    }
    if (store.isSuppressed(m.content)) {
      report.skipped.suppressed++;
      continue;
    }
    const projectId = projectFor(m.project);
    const status = m.status ?? 'current';
    // Already here with the same text, project and status (history included): not stored twice.
    const existing = store.findByHash(contentHash(m.content), projectId ?? null, status);
    if (existing) {
      idMap.set(m.id, existing.id);
      report.duplicates++;
      continue;
    }
    const firstSource = m.sources?.[0];
    const record = store.create({
      kind: m.kind,
      content: m.content,
      ...(m.layer ? { layer: m.layer } : {}),
      ...(m.subject ? { subject: m.subject } : {}),
      ...(m.attribute ? { attribute: m.attribute } : {}),
      ...(projectId ? { projectId } : {}),
      ...(firstSource?.quote ? { quote: firstSource.quote } : {}),
      // A file that does not say where a statement came from gives no reason to treat it as confirmed.
      provenance: m.provenance ?? 'inferred',
      createdBy: 'import',
      ...(m.confidence !== undefined ? { confidence: m.confidence } : {}),
      ...(m.importance !== undefined ? { importance: m.importance } : {}),
      // Checked here whatever the file claims, so an imported detail is never sent to a hosted model by mistake.
      sensitivity: detectSensitive(m.content).length > 0 ? 'sensitive' : (m.sensitivity ?? 'normal'),
      ...(m.longevity ? { longevity: m.longevity } : {}),
      confirmation: m.confirmation ?? (m.provenance === 'user_explicit' || m.provenance === 'user_confirmed' ? 'confirmed' : 'unconfirmed'),
      ...(m.pinned ? { pinned: true } : {}),
      ...(m.allowInIsolated ? { allowInIsolated: true } : {}),
      ...(m.taskState ? { taskState: m.taskState } : {}),
      ...(m.validFrom ? { validFrom: m.validFrom } : {}),
      ...(m.createdAt ? { createdAt: m.createdAt } : {}),
    });
    for (const s of (m.sources ?? []).slice(1)) if (s.quote) store.addSource(record.id, { quote: s.quote });
    ingestor.link(record);
    idMap.set(m.id, record.id);
    links.push({ id: record.id, ...(m.replacedBy ? { replacedBy: m.replacedBy } : {}), ...(m.conflictWith ? { conflictWith: m.conflictWith } : {}), status, ...(m.validTo ? { validTo: m.validTo } : {}) });
    report.imported++;
  }

  // History and conflict links, once every memory has its new id.
  for (const link of links) {
    const replacedBy = link.replacedBy ? idMap.get(link.replacedBy) : undefined;
    const conflictWith = link.conflictWith ? idMap.get(link.conflictWith) : undefined;
    if (link.status && link.status !== 'current') {
      store.update(link.id, { status: link.status, replacedBy: replacedBy ?? null, ...(link.validTo ? { validTo: link.validTo } : {}) }, 'import', 'imported with its history');
      if (link.status === 'superseded') graph.setRelationsOfMemory(link.id, 'superseded');
    }
    if (conflictWith && link.status === 'current') store.markConflict(link.id, conflictWith);
  }

  for (const r of data.relations ?? []) {
    if (!isEntityType(r.subject.type) || !isEntityType(r.object.type)) continue;
    const memoryId = r.memoryId ? idMap.get(r.memoryId) : undefined;
    if (r.memoryId && !memoryId) continue; // its evidence was not imported
    const subject = graph.upsertEntity(r.subject.type, r.subject.name);
    const object = graph.upsertEntity(r.object.type, r.object.name);
    if (!subject || !object) continue;
    const id = graph.addRelation({ subjectId: subject.id, predicate: r.predicate, objectId: object.id, ...(memoryId ? { memoryId } : {}) });
    if (id) report.relations++;
    if (memoryId && r.status === 'superseded') graph.setRelationsOfMemory(memoryId, 'superseded');
  }

  store.logEvent('import', undefined, undefined, { ...report });
  return report;
}
