import { z } from 'zod';
import { readJson, route } from '../../../lib/server/http';
import { SECRET_NAMES, applySecret, secretStatus } from '../../../lib/server/secrets';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Which keys are set and where they are kept. Values are never returned. */
export const GET = route('api/secrets', async (): Promise<Response> => Response.json(secretStatus()));

const bodySchema = z.strictObject({
  name: z.enum(SECRET_NAMES),
  /** `null` removes the secret. */
  value: z
    .string()
    .min(1)
    .max(4096)
    .regex(/^[^\r\n\0]+$/, 'must be a single line')
    .nullable(),
});

/** Used by the desktop shell only (it sends the token it started this process with). */
export const POST = route('api/secrets', async (req: Request): Promise<Response> => {
  const body = await readJson(req, bodySchema, 16 * 1024);
  const result = applySecret(body.name, body.value, req.headers.get('x-cortexchat-desktop'));
  return Response.json({ ...result, status: secretStatus() });
});
