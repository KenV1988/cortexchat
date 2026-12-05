import { and, desc, eq, isNull } from 'drizzle-orm';
import { conversations } from '@cortexchat/db';
import { compileProjectSummary, projectSummarySections } from '@cortexchat/memory';
import { z } from 'zod';
import { getDb } from '../../../../lib/server/db';
import { PublicError, readJson, route } from '../../../../lib/server/http';
import { getMemoryGraph, getMemoryStore, getProjectStore } from '../../../../lib/server/memory';
import { presentMemory, projectFields } from '../../../../lib/server/memoryApi';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

interface RouteContext {
  params: Promise<{ id: string }>;
}

/** A project workspace: its settings, conversations, memories by kind, and graph. */
export const GET = route('api/projects/[id]', async (_req: Request, context: RouteContext): Promise<Response> => {
  const { id } = await context.params;
  const store = getProjectStore();
  const project = store.get(id);
  if (!project) throw new PublicError('project not found', 404);
  const memory = getMemoryStore();
  const names = new Map([[project.id, project.name]]);
  const pick = (kinds: Parameters<typeof memory.select>[0]['kinds'], extra: object = {}) =>
    memory.select({ projectId: id, ...(kinds ? { kinds } : {}), limit: 100, ...extra }).map((r) => presentMemory(r, names));
  return Response.json({
    // The summary is compiled from what is stored now, so a memory deleted since the last tidy-up is not in it.
    project: { ...project, summary: compileProjectSummary(memory, id), summarySections: projectSummarySections(memory, id) },
    stats: store.stats(id),
    conversations: getDb()
      .select({ id: conversations.id, title: conversations.title, updatedAt: conversations.updatedAt })
      .from(conversations)
      .where(and(eq(conversations.projectId, id), isNull(conversations.deletedAt)))
      .orderBy(desc(conversations.updatedAt))
      .limit(100)
      .all(),
    decisions: pick(['decision']),
    tasks: pick(['task']),
    facts: pick(['fact', 'project', 'goal', 'preference', 'procedure', 'event', 'entity_relation']),
    relations: getMemoryGraph().listRelations({ projectId: id, limit: 200 }),
  });
});

const patchSchema = z
  .object({
    name: projectFields.name.optional(),
    aliases: projectFields.aliases.optional(),
    description: projectFields.description.optional(),
    instructions: projectFields.instructions.optional(),
    status: projectFields.status.optional(),
    repository: projectFields.repository.optional(),
    urls: projectFields.urls.optional(),
    /** Accept a project that was suggested automatically. */
    confirmed: z.boolean().optional(),
  })
  .strict();

export const PATCH = route('api/projects/[id]', async (req: Request, context: RouteContext): Promise<Response> => {
  const { id } = await context.params;
  const body = await readJson(req, patchSchema, 64 * 1024);
  const store = getProjectStore();
  if (body.name) {
    const clash = store.findByName(body.name);
    if (clash && clash.id !== id) throw new PublicError('A project with that name already exists.', 409);
  }
  const project = store.update(id, Object.fromEntries(Object.entries(body).filter(([, v]) => v !== undefined)));
  if (!project) throw new PublicError('project not found', 404);
  return Response.json({ project });
});

/**
 * Removes the project only. Its conversations and memories are kept and
 * become unassigned; delete those separately if that is what is wanted.
 */
export const DELETE = route('api/projects/[id]', async (_req: Request, context: RouteContext): Promise<Response> => {
  const { id } = await context.params;
  if (!getProjectStore().delete(id)) throw new PublicError('project not found', 404);
  return Response.json({ ok: true });
});
