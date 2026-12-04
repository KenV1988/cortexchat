import { randomUUID } from 'node:crypto';
import { and, desc, eq, isNotNull, isNull, type SQL } from 'drizzle-orm';
import { conversations } from '@cortexchat/db';
import { z } from 'zod';
import { getDb } from '../../../lib/server/db';
import { PublicError, readJson, readQuery, route } from '../../../lib/server/http';
import { CONVERSATION_UNDO_MS, purgeDeletedConversations } from '../../../lib/server/jobs';
import { getProjectStore } from '../../../lib/server/memory';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const listSchema = z
  .object({
    /** `active` (default): neither archived nor deleted. `trash`: deleted, still inside the undo period. */
    view: z.enum(['active', 'archived', 'trash', 'all']).optional(),
    /** A folder id, or `none` for conversations in no folder. */
    folder: z.string().min(1).max(100).optional(),
    /** A project id, or `none` for conversations in no project. */
    project: z.string().min(1).max(100).optional(),
    limit: z.coerce.number().int().min(1).max(2000).optional(),
    offset: z.coerce.number().int().min(0).optional(),
  })
  .strict();

export const GET = route('api/conversations', async (req: Request): Promise<Response> => {
  const query = readQuery(req, listSchema);
  const db = getDb();
  // Conversations whose undo period has passed are removed before anything is listed.
  purgeDeletedConversations();
  const view = query.view ?? 'active';
  const where: SQL[] = [];
  if (view === 'trash') where.push(isNotNull(conversations.deletedAt));
  else where.push(isNull(conversations.deletedAt));
  if (view === 'active') where.push(isNull(conversations.archivedAt));
  if (view === 'archived') where.push(isNotNull(conversations.archivedAt));
  if (query.folder) where.push(query.folder === 'none' ? isNull(conversations.folderId) : eq(conversations.folderId, query.folder));
  if (query.project) where.push(query.project === 'none' ? isNull(conversations.projectId) : eq(conversations.projectId, query.project));
  const rows = db
    .select()
    .from(conversations)
    .where(and(...where))
    .orderBy(desc(conversations.pinned), desc(conversations.updatedAt))
    .limit(query.limit ?? 2000)
    .offset(query.offset ?? 0)
    .all();
  return Response.json(rows.map((row) => ({ ...row, ...(row.deletedAt != null ? { undoUntil: row.deletedAt + CONVERSATION_UNDO_MS } : {}) })));
});

const createSchema = z
  .object({
    /** Start the conversation inside a project. */
    projectId: z.string().min(1).max(100).optional(),
    /** Use only that project's memory (and global memories the user allowed). */
    isolated: z.boolean().optional(),
    /** A conversation that neither reads nor creates long-term memory and is deleted when it ends. */
    temporary: z.boolean().optional(),
    folderId: z.string().min(1).max(100).optional(),
  })
  .strict();

export const POST = route('api/conversations', async (req: Request): Promise<Response> => {
  // A body is optional: older clients create a conversation with an empty POST.
  const hasBody = (req.headers.get('content-type') ?? '').toLowerCase().startsWith('application/json');
  const body = hasBody ? await readJson(req, createSchema, 4 * 1024) : {};
  if (body.projectId && !getProjectStore().get(body.projectId)) throw new PublicError('project not found', 404);
  const db = getDb();
  const now = Date.now();
  const id = randomUUID();
  await db.insert(conversations).values({
    id,
    title: body.temporary ? 'Temporary chat' : 'New chat',
    createdAt: now,
    updatedAt: now,
    projectId: body.projectId ?? null,
    isolated: Boolean(body.isolated && body.projectId),
    temporary: body.temporary === true,
    folderId: body.temporary ? null : (body.folderId ?? null),
  });
  return Response.json({ id }, { status: 201 });
});
