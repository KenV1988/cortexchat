import { z } from 'zod';
import { PublicError, readQuery, route } from '../../../../../../lib/server/http';
import { deleteDocument, getDocumentStore } from '../../../../../../lib/server/knowledge';
import { syncFolderNow } from '../../../../../../lib/server/knowledgeApi';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

interface RouteContext {
  params: Promise<{ id: string; folderId: string }>;
}

function requireFolder(collectionId: string, folderId: string) {
  const folder = getDocumentStore().getFolder(folderId);
  if (!folder || folder.collectionId !== collectionId) throw new PublicError('folder not found', 404);
  return folder;
}

/** Reads the approved folder again: new and changed files are added, files that are gone are removed from the collection. */
export const POST = route('api/collections/[id]/folders/[folderId]', async (_req: Request, context: RouteContext): Promise<Response> => {
  const { id, folderId } = await context.params;
  requireFolder(id, folderId);
  const result = await syncFolderNow(folderId);
  return Response.json({ folder: getDocumentStore().getFolder(folderId), result });
});

const deleteQuery = z.object({ documents: z.enum(['keep', 'remove']).optional() }).strict();

/** Withdraws the approval. With documents=remove the documents that came from the folder leave the collection too; the files on disk are never touched. */
export const DELETE = route('api/collections/[id]/folders/[folderId]', async (req: Request, context: RouteContext): Promise<Response> => {
  const { id, folderId } = await context.params;
  const query = readQuery(req, deleteQuery);
  requireFolder(id, folderId);
  const store = getDocumentStore();
  let removed = 0;
  if (query.documents === 'remove') {
    for (const doc of store.listDocuments({ folderId, includeSuperseded: true, limit: 100_000 })) removed += deleteDocument(doc.id) ? 1 : 0;
  }
  store.removeFolder(folderId, false);
  return Response.json({ ok: true, removedDocuments: removed });
});
