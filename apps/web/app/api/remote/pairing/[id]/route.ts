import { z } from 'zod';
import { readJson, route } from '../../../../../lib/server/http';
import { decidePairing } from '../../../../../lib/server/remote/service';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

interface RouteContext {
  params: Promise<{ id: string }>;
}

const bodySchema = z
  .object({
    decision: z.enum(['approve', 'refuse']),
    /** The name to show for the device; defaults to the one the device sent. */
    name: z.string().trim().min(1).max(60).optional(),
  })
  .strict();

/** The owner's decision, after comparing the six-digit code on both screens. */
export const POST = route('api/remote/pairing/[id]', async (req: Request, context: RouteContext): Promise<Response> => {
  const { id } = await context.params;
  const body = await readJson(req, bodySchema);
  return Response.json(decidePairing(id.slice(0, 100), body.decision, body.name));
});
