import { remove } from '../../../../lib/server/backup';
import { route } from '../../../../lib/server/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Deletes one backup folder. A restore prepared from it is withdrawn first. */
export const DELETE = route('api/backup/[id]', async (_req: Request, ctx: { params: Promise<{ id: string }> }): Promise<Response> => {
  remove((await ctx.params).id);
  return Response.json({ ok: true });
});
