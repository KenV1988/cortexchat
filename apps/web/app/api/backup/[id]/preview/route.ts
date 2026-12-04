import { preview } from '../../../../../lib/server/backup';
import { route } from '../../../../../lib/server/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** What a restore of this backup would bring back, compared with the data in use now. Changes nothing. */
export const GET = route('api/backup/[id]/preview', async (_req: Request, ctx: { params: Promise<{ id: string }> }): Promise<Response> => {
  return Response.json(preview((await ctx.params).id));
});
