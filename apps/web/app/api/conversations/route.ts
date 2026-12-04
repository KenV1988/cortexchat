import { randomUUID } from 'node:crypto';
import { desc } from 'drizzle-orm';
import { conversations } from '@cortexchat/db';
import { z } from 'zod';
import { getDb } from '../../../lib/server/db';
import { PublicError, readJson, route } from '../../../lib/server/http';
import { getProjectStore } from '../../../lib/server/memory';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export const GET = route('api/conversations', async (): Promise<Response> => {
  const db = getDb();
  const rows = await db.select().from(conversations).orderBy(desc(conversations.pinned), desc(conversations.updatedAt));
  return Response.json(rows);
});

const createSchema = z
  .object({
    /** Start the conversation inside a project. */
    projectId: z.string().min(1).max(100).optional(),
    /** Use only that project's memory (and global memories the user allowed). */
    isolated: z.boolean().optional(),
    /** A conversation that neither reads nor creates long-term memory and is deleted when it ends. */
    temporary: z.boolean().optional(),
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
  });
  return Response.json({ id }, { status: 201 });
});
