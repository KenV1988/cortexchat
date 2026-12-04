import { verify } from '../../../../../lib/server/backup';
import { route } from '../../../../../lib/server/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Checks every file's checksum and the database copy's integrity. Changes nothing. */
export const POST = route('api/backup/[id]/verify', async (_req: Request, ctx: { params: Promise<{ id: string }> }): Promise<Response> => {
  return Response.json(verify((await ctx.params).id));
});
