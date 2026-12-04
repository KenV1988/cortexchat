import { z } from 'zod';
import { readQuery, route } from '../../../lib/server/http';
import { getDocumentStore, processingState } from '../../../lib/server/knowledge';
import { acceptUpload, presentDocument, uploadQuerySchema } from '../../../lib/server/knowledgeApi';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const listQuery = z
  .object({
    collectionId: z.string().min(1).max(100).optional(),
    conversationId: z.string().min(1).max(100).optional(),
    ids: z.string().max(4000).optional(),
  })
  .strict();

/** Documents of a collection or a conversation, or specific ones by id (for status polling). */
export const GET = route('api/documents', async (req: Request): Promise<Response> => {
  const query = readQuery(req, listQuery);
  const store = getDocumentStore();
  const documents = query.ids
    ? query.ids
        .split(',')
        .slice(0, 100)
        .flatMap((id) => {
          const doc = store.getDocument(id);
          return doc ? [doc] : [];
        })
    : query.collectionId || query.conversationId
      ? store.listDocuments({ ...(query.collectionId ? { collectionId: query.collectionId } : {}), ...(query.conversationId ? { conversationId: query.conversationId } : {}), limit: 2000 })
      : [];
  return Response.json({ documents: documents.map(presentDocument), processing: { queued: processingState().queued, active: processingState().active !== undefined } });
});

/**
 * Uploads one file as raw bytes (application/octet-stream); its name and
 * destination are in the query string. The file is stored and queued; the
 * response does not wait for it to be read.
 */
export const POST = route('api/documents', async (req: Request): Promise<Response> => {
  const query = readQuery(req, uploadQuerySchema);
  const result = await acceptUpload(req, {
    filename: query.filename,
    ...(query.collectionId ? { collectionId: query.collectionId } : {}),
    ...(query.conversationId ? { conversationId: query.conversationId } : {}),
  });
  return Response.json(result, { status: result.duplicate ? 200 : 201 });
});
