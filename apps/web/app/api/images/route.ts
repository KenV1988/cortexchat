import { randomInt } from 'node:crypto';
import { IMAGE_GENERATION_LIMITS, normalizeImageSize } from '@cortexchat/core';
import { isPictureSpec } from '@cortexchat/artifacts';
import { conversations } from '@cortexchat/db';
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { getDb } from '../../../lib/server/db';
import { PublicError, readJson, route } from '../../../lib/server/http';
import { getImageProvider } from '../../../lib/server/imageGenerationRuntime';
import { enqueueImageGeneration } from '../../../lib/server/jobs';
import { getArtifactStore } from '../../../lib/server/knowledge';
import { requireProject } from '../../../lib/server/knowledgeApi';
import { isLocalOnly } from '../../../lib/server/privacy';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const createSchema = z
  .object({
    prompt: z.string().trim().min(1).max(IMAGE_GENERATION_LIMITS.maxPromptChars),
    width: z.number().int().min(64).max(4096).optional(),
    height: z.number().int().min(64).max(4096).optional(),
    seed: z.number().int().min(0).max(2 ** 31 - 1).optional(),
    conversationId: z.string().min(1).max(100).optional(),
    projectId: z.string().min(1).max(100).optional(),
    /** An earlier generated picture this one replaces (stored as its next version). */
    previousId: z.string().uuid().optional(),
  })
  .strict();

/**
 * Queues one picture (docs/adr/0004-image-generation.md). Answers 202 with
 * the id to follow at GET /api/images/<id>; the picture is made by the
 * durable job queue, never on the request path. Refused when no picture
 * generator is set up or it cannot run now (503, with its reason).
 */
export const POST = route('api/images', async (req: Request): Promise<Response> => {
  const body = await readJson(req, createSchema);

  const provider = getImageProvider();
  if (!provider) throw new PublicError('No picture generator is set up. Start stable-diffusion.cpp sd-server with a model and set CORTEXCHAT_SDSERVER_URL.', 503, 'image_generation_unavailable');
  if (!provider.local && isLocalOnly()) throw new PublicError('Picture generation through a hosted service is off in local-only mode.', 403, 'image_generation_local_only');
  const state = await provider.availability();
  if (!state.available) throw new PublicError(state.reason, 503, 'image_generation_unavailable');

  if (body.conversationId) {
    const row = getDb().select().from(conversations).where(eq(conversations.id, body.conversationId)).get();
    if (!row) throw new PublicError('conversation not found', 404);
    // A temporary conversation leaves no job or file behind.
    if (row.temporary) throw new PublicError('Pictures are not made in a temporary conversation.', 409, 'image_generation_temporary');
  }
  requireProject(body.projectId);
  if (body.previousId) {
    const previous = getArtifactStore().get(body.previousId);
    if (!previous) throw new PublicError('picture not found', 404);
    if (!isPictureSpec(previous.spec)) throw new PublicError('That file is not a generated picture.', 400);
  }

  const size = normalizeImageSize(body.width, body.height);
  const seed = body.seed ?? randomInt(0, 2 ** 31 - 1);
  const id = enqueueImageGeneration({
    prompt: body.prompt,
    ...size,
    seed,
    ...(body.conversationId ? { conversationId: body.conversationId } : {}),
    ...(body.projectId ? { projectId: body.projectId } : {}),
    ...(body.previousId ? { previousId: body.previousId } : {}),
  });
  return Response.json({ id, status: 'queued', ...size, seed }, { status: 202 });
});
