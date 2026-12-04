import { z } from 'zod';
import { assess } from '../../../../lib/server/agentApi';
import { readJson, route } from '../../../../lib/server/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const schema = z.object({ text: z.string().max(8000) }).strict();

/** Deterministic assessment of a request: no model is called. */
export const POST = route('api/agent/assess', async (req: Request): Promise<Response> => {
  const body = await readJson(req, schema, 32 * 1024);
  return Response.json(assess(body.text));
});
