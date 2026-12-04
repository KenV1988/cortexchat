import { randomUUID } from 'node:crypto';
import type { Db } from '@cortexchat/db';
import { LOCAL_OWNER, entities, memoryEntities, memoryItems, relations } from '@cortexchat/db';
import { ENTITY_TYPES, foldText, tokenizeWords, type EntityType } from '@cortexchat/core';
import { and, eq, inArray, or, sql } from 'drizzle-orm';

/**
 * Relation types the graph accepts. A closed list: an extractor cannot
 * invent a predicate, so the graph stays queryable.
 */
export const RELATION_PREDICATES = [
  'uses',
  'built_with',
  'hosted_on',
  'deployed_to',
  'part_of',
  'depends_on',
  'owns',
  'works_on',
  'works_for',
  'has_url',
  'has_repository',
  'located_in',
  'replaced_by',
  'related_to',
] as const;
export type RelationPredicate = (typeof RELATION_PREDICATES)[number];

export interface Entity {
  id: string;
  type: EntityType;
  name: string;
  aliases: string[];
  projectId?: string;
}

export interface Relation {
  id: string;
  subject: Entity;
  predicate: RelationPredicate;
  object: Entity;
  memoryId?: string;
  projectId?: string;
  status: 'current' | 'superseded';
  validFrom?: number;
  validTo?: number;
  confidence: number;
}

type EntityRow = typeof entities.$inferSelect;

function parseList(raw: string): string[] {
  try {
    const v = JSON.parse(raw) as unknown;
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

function toEntity(row: EntityRow): Entity {
  return { id: row.id, type: row.type as EntityType, name: row.name, aliases: parseList(row.aliases), ...(row.projectId ? { projectId: row.projectId } : {}) };
}

export function normalizeEntityName(name: string): string {
  return tokenizeWords(foldText(name)).join(' ');
}

export function isRelationPredicate(value: string): value is RelationPredicate {
  return (RELATION_PREDICATES as readonly string[]).includes(value);
}

export function isEntityType(value: string): value is EntityType {
  return (ENTITY_TYPES as readonly string[]).includes(value);
}

/**
 * A small knowledge graph in the same SQLite database: entities, typed
 * relations between them, and links from memories to the entities they
 * mention. Every relation points at the memory that is its evidence, so it
 * is dated, traceable and goes out of force together with that memory.
 */
export class MemoryGraph {
  constructor(
    private readonly db: Db,
    readonly ownerId: string = LOCAL_OWNER,
    private readonly now: () => number = Date.now,
  ) {}

  /** Finds the entity with this type and name, or creates it. */
  upsertEntity(type: EntityType, name: string, projectId?: string): Entity | undefined {
    const normalized = normalizeEntityName(name);
    if (!normalized || normalized.length > 120) return undefined;
    const existing = this.db
      .select()
      .from(entities)
      .where(and(eq(entities.ownerId, this.ownerId), eq(entities.type, type), eq(entities.normalizedName, normalized)))
      .get();
    if (existing) {
      if (!existing.projectId && projectId) this.db.update(entities).set({ projectId, updatedAt: this.now() }).where(eq(entities.id, existing.id)).run();
      return toEntity({ ...existing, projectId: existing.projectId ?? projectId ?? null });
    }
    const now = this.now();
    const id = randomUUID();
    this.db
      .insert(entities)
      .values({ id, ownerId: this.ownerId, type, name: name.trim().slice(0, 120), normalizedName: normalized, projectId: projectId ?? null, createdAt: now, updatedAt: now })
      .onConflictDoNothing()
      .run();
    const row = this.db
      .select()
      .from(entities)
      .where(and(eq(entities.ownerId, this.ownerId), eq(entities.type, type), eq(entities.normalizedName, normalized)))
      .get();
    return row ? toEntity(row) : undefined;
  }

  getEntity(id: string): Entity | undefined {
    const row = this.db.select().from(entities).where(and(eq(entities.id, id), eq(entities.ownerId, this.ownerId))).get();
    return row ? toEntity(row) : undefined;
  }

  listEntities(limit = 500): Entity[] {
    return this.db.select().from(entities).where(eq(entities.ownerId, this.ownerId)).orderBy(entities.name).limit(limit).all().map(toEntity);
  }

  /** Entities whose name appears in the text as whole words. */
  findMentioned(text: string): Entity[] {
    const words = tokenizeWords(foldText(text));
    if (words.length === 0) return [];
    const joined = ` ${words.join(' ')} `;
    // Candidate lookup by first word keeps this cheap however many entities exist.
    const firsts = [...new Set(words)].slice(0, 200);
    const out: Entity[] = [];
    for (let i = 0; i < firsts.length; i += 100) {
      const chunk = firsts.slice(i, i + 100);
      const rows = this.db
        .select()
        .from(entities)
        .where(
          and(
            eq(entities.ownerId, this.ownerId),
            or(inArray(entities.normalizedName, chunk), ...chunk.map((w) => sql`${entities.normalizedName} LIKE ${w + ' %'}`)),
          ),
        )
        .all();
      for (const row of rows) if (joined.includes(` ${row.normalizedName} `)) out.push(toEntity(row));
    }
    return [...new Map(out.map((e) => [e.id, e])).values()];
  }

  linkMemory(memoryId: string, entityIds: string[]): void {
    for (const entityId of new Set(entityIds)) {
      this.db.insert(memoryEntities).values({ memoryId, entityId }).onConflictDoNothing().run();
    }
  }

  entitiesOf(memoryId: string): Entity[] {
    return this.db
      .select({ e: entities })
      .from(memoryEntities)
      .innerJoin(entities, eq(entities.id, memoryEntities.entityId))
      .where(eq(memoryEntities.memoryId, memoryId))
      .all()
      .map((r) => toEntity(r.e));
  }

  /** Ids of memories linked to any of these entities. */
  memoriesMentioning(entityIds: string[], limit = 200): string[] {
    if (entityIds.length === 0) return [];
    return this.db
      .selectDistinct({ id: memoryEntities.memoryId })
      .from(memoryEntities)
      .innerJoin(memoryItems, eq(memoryItems.id, memoryEntities.memoryId))
      .where(and(inArray(memoryEntities.entityId, entityIds.slice(0, 200)), eq(memoryItems.ownerId, this.ownerId)))
      .limit(limit)
      .all()
      .map((r) => r.id);
  }

  /** Records a relation backed by a memory. An identical current relation is not duplicated. */
  addRelation(input: { subjectId: string; predicate: RelationPredicate; objectId: string; memoryId?: string; projectId?: string; confidence?: number; validFrom?: number }): string | undefined {
    if (input.subjectId === input.objectId) return undefined;
    const existing = this.db
      .select({ id: relations.id })
      .from(relations)
      .where(
        and(
          eq(relations.ownerId, this.ownerId),
          eq(relations.subjectId, input.subjectId),
          eq(relations.predicate, input.predicate),
          eq(relations.objectId, input.objectId),
          eq(relations.status, 'current'),
        ),
      )
      .get();
    if (existing) return existing.id;
    const now = this.now();
    const id = randomUUID();
    this.db
      .insert(relations)
      .values({
        id,
        ownerId: this.ownerId,
        subjectId: input.subjectId,
        predicate: input.predicate,
        objectId: input.objectId,
        memoryId: input.memoryId ?? null,
        projectId: input.projectId ?? null,
        status: 'current',
        validFrom: input.validFrom ?? now,
        confidence: input.confidence ?? 1,
        createdAt: now,
      })
      .run();
    return id;
  }

  /** The relations a memory is evidence for stop being current when the memory does (and come back with it). */
  setRelationsOfMemory(memoryId: string, status: 'current' | 'superseded'): void {
    this.db
      .update(relations)
      .set({ status, validTo: status === 'superseded' ? this.now() : null })
      .where(and(eq(relations.memoryId, memoryId), eq(relations.ownerId, this.ownerId)))
      .run();
  }

  /** Relations touching an entity, in either direction. */
  relationsOf(entityId: string, options: { includeHistory?: boolean; limit?: number } = {}): Relation[] {
    const rows = this.db
      .select()
      .from(relations)
      .where(
        and(
          eq(relations.ownerId, this.ownerId),
          or(eq(relations.subjectId, entityId), eq(relations.objectId, entityId)),
          options.includeHistory ? undefined : eq(relations.status, 'current'),
        ),
      )
      .limit(options.limit ?? 100)
      .all();
    return this.hydrate(rows);
  }

  listRelations(options: { projectId?: string; includeHistory?: boolean; limit?: number } = {}): Relation[] {
    const rows = this.db
      .select()
      .from(relations)
      .where(
        and(
          eq(relations.ownerId, this.ownerId),
          options.projectId ? eq(relations.projectId, options.projectId) : undefined,
          options.includeHistory ? undefined : eq(relations.status, 'current'),
        ),
      )
      .limit(options.limit ?? 500)
      .all();
    return this.hydrate(rows);
  }

  private hydrate(rows: Array<typeof relations.$inferSelect>): Relation[] {
    const ids = [...new Set(rows.flatMap((r) => [r.subjectId, r.objectId]))];
    const byId = new Map<string, Entity>();
    for (let i = 0; i < ids.length; i += 400) {
      for (const row of this.db.select().from(entities).where(inArray(entities.id, ids.slice(i, i + 400))).all()) byId.set(row.id, toEntity(row));
    }
    return rows.flatMap((r) => {
      const subject = byId.get(r.subjectId);
      const object = byId.get(r.objectId);
      if (!subject || !object || !isRelationPredicate(r.predicate)) return [];
      return [
        {
          id: r.id,
          subject,
          predicate: r.predicate,
          object,
          ...(r.memoryId ? { memoryId: r.memoryId } : {}),
          ...(r.projectId ? { projectId: r.projectId } : {}),
          status: r.status === 'superseded' ? ('superseded' as const) : ('current' as const),
          ...(r.validFrom ? { validFrom: r.validFrom } : {}),
          ...(r.validTo ? { validTo: r.validTo } : {}),
          confidence: r.confidence,
        },
      ];
    });
  }

  /**
   * Memory ids reachable from these entities: memories that mention them,
   * plus memories that mention an entity one relation away (so "the site"
   * finds what is known about the framework it is built with).
   */
  expand(entityIds: string[], options: { includeHistory?: boolean; limit?: number } = {}): { direct: string[]; related: string[] } {
    if (entityIds.length === 0) return { direct: [], related: [] };
    const limit = options.limit ?? 100;
    const direct = this.memoriesMentioning(entityIds, limit);
    const neighbours = new Set<string>();
    const evidence = new Set<string>();
    for (const id of entityIds.slice(0, 20)) {
      for (const rel of this.relationsOf(id, { ...(options.includeHistory ? { includeHistory: true } : {}), limit: 50 })) {
        neighbours.add(rel.subject.id === id ? rel.object.id : rel.subject.id);
        if (rel.memoryId) evidence.add(rel.memoryId);
      }
    }
    for (const id of entityIds) neighbours.delete(id);
    const seen = new Set(direct);
    const related = [...evidence, ...this.memoriesMentioning([...neighbours], limit)].filter((id) => !seen.has(id) && seen.add(id));
    return { direct, related: related.slice(0, limit) };
  }

  /** Entities no memory mentions and no relation uses any more. */
  removeOrphans(): number {
    return this.db
      .delete(entities)
      .where(
        and(
          eq(entities.ownerId, this.ownerId),
          sql`NOT EXISTS (SELECT 1 FROM memory_entities me WHERE me.entity_id = ${entities.id})`,
          sql`NOT EXISTS (SELECT 1 FROM relations r WHERE r.subject_id = ${entities.id} OR r.object_id = ${entities.id})`,
        ),
      )
      .run().changes;
  }
}
