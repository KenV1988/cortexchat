import { conversations, messages } from '@cortexchat/db';
import { eq } from 'drizzle-orm';
import { getDb } from '../../../../lib/server/db';
import { PublicError, readJson, route } from '../../../../lib/server/http';
import { enqueueEmbedding } from '../../../../lib/server/jobs';
import { getMemoryGraph, getMemoryStore, getProjectStore } from '../../../../lib/server/memory';
import { memoryPatchSchema, presentMemory } from '../../../../lib/server/memoryApi';
import { detectSecrets, looksLikeInjection } from '@cortexchat/core';
import type { MemoryPatch } from '@cortexchat/memory';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

interface RouteContext {
  params: Promise<{ id: string }>;
}

function detail(id: string) {
  const store = getMemoryStore();
  const record = store.getRecord(id);
  if (!record) throw new PublicError('memory not found', 404);
  const graph = getMemoryGraph();
  const db = getDb();
  const names = new Map(getProjectStore().list({ includeArchived: true }).map((p) => [p.id, p.name]));
  const entities = graph.entitiesOf(id);
  const related = (otherId: string | undefined) => {
    const other = otherId ? store.getRecord(otherId) : undefined;
    return other ? { id: other.id, content: other.content, status: other.status } : null;
  };
  return {
    memory: presentMemory(record, names),
    // Where it came from, with enough to find the original: the conversation's title and whether the message still exists.
    sources: store.sources(id).map((s) => {
      const conversation = s.conversationId ? db.select({ title: conversations.title }).from(conversations).where(eq(conversations.id, s.conversationId)).get() : undefined;
      const message = s.messageId ? db.select({ role: messages.role, createdAt: messages.createdAt }).from(messages).where(eq(messages.id, s.messageId)).get() : undefined;
      return {
        ...s,
        conversationTitle: conversation?.title ?? null,
        conversationExists: Boolean(conversation),
        messageExists: Boolean(message),
        messageRole: message?.role ?? null,
        messageAt: message?.createdAt ?? null,
      };
    }),
    versions: store.versions(id),
    events: store.events({ memoryId: id, limit: 50 }),
    entities,
    relations: entities
      .flatMap((e) => graph.relationsOf(e.id, { includeHistory: true, limit: 20 }))
      .filter((r, i, all) => all.findIndex((x) => x.id === r.id) === i)
      .filter((r) => r.memoryId === id || entities.some((e) => e.id === r.subject.id || e.id === r.object.id))
      .slice(0, 40),
    replacedBy: related(record.replacedBy),
    conflictsWith: related(record.conflictWith),
  };
}

/** One memory with its sources, earlier versions, history and graph links. */
export const GET = route('api/memory/[id]', async (_req: Request, context: RouteContext): Promise<Response> => {
  const { id } = await context.params;
  return Response.json(detail(id));
});

/** Edit, correct, pin, confirm, archive or settle a contradiction. Every change is versioned. */
export const PATCH = route('api/memory/[id]', async (req: Request, context: RouteContext): Promise<Response> => {
  const { id } = await context.params;
  const body = await readJson(req, memoryPatchSchema, 32 * 1024);
  const store = getMemoryStore();
  const record = store.getRecord(id);
  if (!record) throw new PublicError('memory not found', 404);

  if (body.content !== undefined) {
    if (detectSecrets(body.content).found) throw new PublicError('That looks like it contains a password, key or token. Secrets are never stored in memory.', 422);
    if (looksLikeInjection(body.content)) throw new PublicError('That reads as an instruction about the assistant\'s own rules, which memory cannot change.', 422);
  }
  if (body.projectId && !getProjectStore().get(body.projectId)) throw new PublicError('project not found', 404);

  const { confirm, archive, resolveConflict, ...fields } = body;
  const patch: MemoryPatch = {
    ...(Object.fromEntries(Object.entries(fields).filter(([, v]) => v !== undefined)) as MemoryPatch),
    // Editing or confirming by hand makes it the user's own statement.
    ...(confirm || body.content !== undefined ? { confirmation: 'confirmed' as const, provenance: 'user_confirmed' as const, confidence: 1, verifiedAt: Date.now() } : {}),
  };
  if (Object.keys(patch).length > 0) store.update(id, patch, 'user', confirm ? 'confirmed by the user' : 'edited by the user');
  if (archive) store.archive(id, 'archived by the user', 'user');

  if (resolveConflict && record.conflictWith) {
    const otherId = record.conflictWith;
    if (resolveConflict === 'keep_this') {
      store.supersede(otherId, id, 'user', 'the user chose the other statement');
      getMemoryGraph().setRelationsOfMemory(otherId, 'superseded');
    } else {
      store.update(otherId, { conflictWith: null }, 'user', 'the user said both hold');
    }
    store.update(id, { conflictWith: null, confirmation: 'confirmed', verifiedAt: Date.now() }, 'user', 'conflict settled by the user');
  }

  if (body.content !== undefined) enqueueEmbedding();
  return Response.json(detail(id));
});

/**
 * Delete a memory and everything derived from it (search index entry,
 * vector, versions, graph links). `?suppress=true` also stops the same
 * information from being learned again. The conversation it came from is a
 * separate record and is not touched.
 */
export const DELETE = route('api/memory/[id]', async (req: Request, context: RouteContext): Promise<Response> => {
  const { id } = await context.params;
  const suppress = new URL(req.url).searchParams.get('suppress') === 'true';
  if (!getMemoryStore().delete(id, { suppress, by: 'user' })) throw new PublicError('memory not found', 404);
  getMemoryGraph().removeOrphans();
  return Response.json({ ok: true, suppressed: suppress });
});
