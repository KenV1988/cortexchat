import { PublicError, route } from '../../../../../lib/server/http';
import { getArtifactStore } from '../../../../../lib/server/knowledge';
import { fileResponse, publicError } from '../../../../../lib/server/knowledgeApi';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

interface RouteContext {
  params: Promise<{ id: string }>;
}

/**
 * Downloads a generated file. It is always sent as an attachment: a
 * generated HTML or SVG file is never opened as a page of this application.
 */
export const GET = route('api/artifacts/[id]/file', async (_req: Request, context: RouteContext): Promise<Response> => {
  const { id } = await context.params;
  const store = getArtifactStore();
  const artifact = store.get(id);
  if (!artifact) throw new PublicError('file not found', 404);
  if (artifact.status !== 'ready') throw new PublicError('That file was not generated.', 409);
  try {
    const { bytes } = store.read(id);
    return fileResponse(bytes, artifact.filename, artifact.mime);
  } catch (error) {
    throw publicError(error);
  }
});
