import { eq } from 'drizzle-orm';
import { folders } from '@cortexchat/db';
import { z } from 'zod';
import { getDb } from '../../../../lib/server/db';
import { PublicError, readJson, route } from '../../../../lib/server/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const schema = z.object({ name: z.string().trim().min(1).max(80) }).strict();

export const PATCH = route('api/conversation-folders/[id]', async (req: Request, context: { params: Promise<{ id: string }> }): Promise<Response> => {
  const { id } = await context.params;
  const body = await readJson(req, schema, 4 * 1024);
  const db = getDb();
  if (!db.select().from(folders).where(eq(folders.id, id)).get()) throw new PublicError('folder not found', 404);
  db.update(folders).set({ name: body.name }).where(eq(folders.id, id)).run();
  return Response.json({ ok: true });
});

/** Removes the folder. Its conversations are kept and simply have no folder afterwards. */
export const DELETE = route('api/conversation-folders/[id]', async (_req: Request, context: { params: Promise<{ id: string }> }): Promise<Response> => {
  const { id } = await context.params;
  getDb().delete(folders).where(eq(folders.id, id)).run();
  return Response.json({ ok: true });
});
