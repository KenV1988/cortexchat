import { eq } from 'drizzle-orm';
import { activateMessageVersion, conversations, listMessageVersions } from '@cortexchat/db';
import { getDb } from '../../../../../../../../../lib/server/db';
import { PublicError, route } from '../../../../../../../../../lib/server/http';
import { loadMessage } from '../../../../../../../../../lib/server/messageVersions';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * Shows another stored version at this position. The conversation then
 * follows that version and its most recent continuation; what was shown
 * before stays stored. Nothing is generated.
 */
export const POST = route(
  'api/conversations/[id]/messages/[mid]/versions/[vid]/activate',
  async (_req: Request, context: { params: Promise<{ id: string; mid: string; vid: string }> }): Promise<Response> => {
    const { id, mid, vid } = await context.params;
    const { message } = loadMessage(id, mid);
    const db = getDb();
    if (!listMessageVersions(db, message).some((v) => v.id === vid)) throw new PublicError('version not found', 404);
    activateMessageVersion(db, id, vid);
    db.update(conversations).set({ updatedAt: Date.now() }).where(eq(conversations.id, id)).run();
    return Response.json({ ok: true, activeId: vid });
  },
);
