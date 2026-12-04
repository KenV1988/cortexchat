import { z } from 'zod';
import { PublicError, readQuery, route } from '../../../../../lib/server/http';
import { acceptUpload, requireDocument } from '../../../../../lib/server/knowledgeApi';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

interface RouteContext {
  params: Promise<{ id: string }>;
}

const querySchema = z.object({ filename: z.string().min(1).max(255) }).strict();

/** Uploads a new version of a document. The previous version is kept as history and no longer searched. */
export const POST = route('api/documents/[id]/replace', async (req: Request, context: RouteContext): Promise<Response> => {
  const { id } = await context.params;
  const query = readQuery(req, querySchema);
  const current = requireDocument(id);
  if (current.superseded) throw new PublicError('That is an old version; replace the current one.', 409);
  const result = await acceptUpload(req, {
    filename: query.filename,
    replaces: id,
    ...(current.collectionId ? { collectionId: current.collectionId } : {}),
    ...(current.conversationId ? { conversationId: current.conversationId } : {}),
  });
  return Response.json(result, { status: result.duplicate ? 200 : 201 });
});
