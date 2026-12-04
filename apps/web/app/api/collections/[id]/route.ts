import { z } from 'zod';
import { readJson, route } from '../../../../lib/server/http';
import { deleteDocument, getDocumentStore } from '../../../../lib/server/knowledge';
import { presentCollection, presentDocument, requireCollection, requireProject } from '../../../../lib/server/knowledgeApi';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

interface RouteContext {
  params: Promise<{ id: string }>;
}

const patchSchema = z
  .object({
    name: z.string().trim().min(1).max(120).optional(),
    description: z.string().max(2000).optional(),
    projectId: z.string().min(1).max(100).nullable().optional(),
  })
  .strict();

export const GET = route('api/collections/[id]', async (_req: Request, context: RouteContext): Promise<Response> => {
  const { id } = await context.params;
  const collection = requireCollection(id);
  const store = getDocumentStore();
  return Response.json({ collection: presentCollection(collection, store.listFolders(id)), documents: store.listDocuments({ collectionId: id, limit: 2000 }).map(presentDocument) });
});

export const PATCH = route('api/collections/[id]', async (req: Request, context: RouteContext): Promise<Response> => {
  const { id } = await context.params;
  const body = await readJson(req, patchSchema, 16 * 1024);
  requireCollection(id);
  requireProject(body.projectId);
  const updated = getDocumentStore().updateCollection(id, {
    ...(body.name !== undefined ? { name: body.name } : {}),
    ...(body.description !== undefined ? { description: body.description } : {}),
    ...(body.projectId !== undefined ? { projectId: body.projectId } : {}),
  });
  return Response.json({ collection: presentCollection(updated!, getDocumentStore().listFolders(id)) });
});

/** Deletes the collection and every document in it — originals, extracted text, index entries, vectors and previews. Files in an approved folder on disk are not touched. */
export const DELETE = route('api/collections/[id]', async (_req: Request, context: RouteContext): Promise<Response> => {
  const { id } = await context.params;
  requireCollection(id);
  const store = getDocumentStore();
  // Stop anything still being processed first, so nothing is written after the delete.
  for (const doc of store.listDocuments({ collectionId: id, includeSuperseded: true, limit: 100_000 })) deleteDocument(doc.id);
  for (const folder of store.listFolders(id)) store.removeFolder(folder.id, true);
  const removed = store.deleteCollection(id);
  return Response.json({ ok: true, removedDocuments: removed });
});
