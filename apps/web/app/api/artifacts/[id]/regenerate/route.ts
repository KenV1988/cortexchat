import { z } from 'zod';
import { PublicError, readJson, route } from '../../../../../lib/server/http';
import { getArtifactStore } from '../../../../../lib/server/knowledge';
import { presentArtifact, publicError } from '../../../../../lib/server/knowledgeApi';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

interface RouteContext {
  params: Promise<{ id: string }>;
}

const schema = z.object({ spec: z.record(z.string(), z.unknown()).optional() }).strict();

/** Generates the file again as a new version — from an edited specification, or from the stored one. The earlier version is kept. */
export const POST = route('api/artifacts/[id]/regenerate', async (req: Request, context: RouteContext): Promise<Response> => {
  const { id } = await context.params;
  const body = await readJson(req, schema);
  if (!getArtifactStore().get(id)) throw new PublicError('file not found', 404);
  try {
    const artifact = await getArtifactStore().regenerate(id, body.spec);
    return Response.json({ artifact: presentArtifact(artifact) }, { status: artifact.status === 'ready' ? 201 : 422 });
  } catch (error) {
    throw publicError(error);
  }
});
