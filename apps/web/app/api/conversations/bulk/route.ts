import { eq, inArray } from 'drizzle-orm';
import { conversations, folders } from '@cortexchat/db';
import { z } from 'zod';
import { getDb } from '../../../../lib/server/db';
import { PublicError, readJson, route } from '../../../../lib/server/http';
import { purgeConversation, restoreConversation, softDeleteConversation } from '../../../../lib/server/jobs';
import { getProjectStore } from '../../../../lib/server/memory';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const schema = z
  .object({
    ids: z.array(z.string().min(1).max(100)).min(1).max(200),
    action: z.enum(['archive', 'unarchive', 'pin', 'unpin', 'delete', 'delete_now', 'restore', 'move']),
    /** `move`: the folder to put them in, or `null` for no folder. */
    folderId: z.string().min(1).max(100).nullable().optional(),
    /** `move`: the project to put them in, or `null` for no project. */
    projectId: z.string().min(1).max(100).nullable().optional(),
    /** `delete` / `delete_now`: also delete memories that came only from these conversations. */
    deleteMemories: z.boolean().optional(),
  })
  .strict()
  .refine((b) => b.action !== 'move' || b.folderId !== undefined || b.projectId !== undefined, { message: '"move" needs "folderId" or "projectId"' });

/** One action on up to 200 conversations. Each id is reported as done or skipped with the reason. */
export const POST = route('api/conversations/bulk', async (req: Request): Promise<Response> => {
  const body = await readJson(req, schema, 64 * 1024);
  const db = getDb();
  if (body.action === 'move') {
    if (body.folderId && !db.select().from(folders).where(eq(folders.id, body.folderId)).get()) throw new PublicError('folder not found', 404);
    if (body.projectId && !getProjectStore().get(body.projectId)) throw new PublicError('project not found', 404);
  }
  const ids = [...new Set(body.ids)];
  const rows = new Map(db.select().from(conversations).where(inArray(conversations.id, ids)).all().map((r) => [r.id, r]));
  const done: string[] = [];
  const skipped: Array<{ id: string; reason: 'not_found' | 'deleted' | 'not_deleted' | 'temporary' }> = [];
  let undoUntil: number | null = null;
  let deletedMemories = 0;
  const now = Date.now();
  for (const id of ids) {
    const row = rows.get(id);
    if (!row) {
      skipped.push({ id, reason: 'not_found' });
      continue;
    }
    const deleted = row.deletedAt != null;
    switch (body.action) {
      case 'restore':
        if (!deleted || !restoreConversation(id)) skipped.push({ id, reason: 'not_deleted' });
        else done.push(id);
        continue;
      case 'delete_now':
        deletedMemories += purgeConversation(id, { deleteMemories: body.deleteMemories === true || (deleted && row.purgeMemories) });
        done.push(id);
        continue;
      case 'delete': {
        const result = softDeleteConversation(id, { deleteMemories: body.deleteMemories === true, now });
        if (result?.undoUntil) undoUntil = Math.min(undoUntil ?? result.undoUntil, result.undoUntil);
        done.push(id);
        continue;
      }
      default:
    }
    if (deleted) {
      skipped.push({ id, reason: 'deleted' });
      continue;
    }
    if (row.temporary && body.action !== 'pin' && body.action !== 'unpin') {
      skipped.push({ id, reason: 'temporary' });
      continue;
    }
    const update: Partial<typeof conversations.$inferInsert> = {};
    if (body.action === 'archive') update.archivedAt = row.archivedAt ?? now;
    if (body.action === 'unarchive') update.archivedAt = null;
    if (body.action === 'pin') update.pinned = true;
    if (body.action === 'unpin') update.pinned = false;
    if (body.action === 'move') {
      if (body.folderId !== undefined) update.folderId = body.folderId;
      if (body.projectId !== undefined) {
        update.projectId = body.projectId;
        if (body.projectId === null) update.isolated = false;
      }
    }
    db.update(conversations).set(update).where(eq(conversations.id, id)).run();
    done.push(id);
  }
  return Response.json({ ok: true, affected: done.length, done, skipped, undoUntil, deletedMemories });
});
