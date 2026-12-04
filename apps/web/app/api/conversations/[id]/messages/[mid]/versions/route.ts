import { listMessageVersions } from '@cortexchat/db';
import { getDb } from '../../../../../../../lib/server/db';
import { route } from '../../../../../../../lib/server/http';
import { loadMessage, presentVersion } from '../../../../../../../lib/server/messageVersions';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** The stored versions of one position in the conversation: an edited message, or the replies that were generated for it. */
export const GET = route('api/conversations/[id]/messages/[mid]/versions', async (_req: Request, context: { params: Promise<{ id: string; mid: string }> }): Promise<Response> => {
  const { id, mid } = await context.params;
  const { message } = loadMessage(id, mid);
  const versions = listMessageVersions(getDb(), message);
  return Response.json({ versions: versions.map(presentVersion), activeId: versions.find((v) => v.active)?.id ?? null });
});
