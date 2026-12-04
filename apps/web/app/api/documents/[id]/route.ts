import { z } from 'zod';
import { PublicError, readJson, route } from '../../../../lib/server/http';
import { deleteDocument, getDocumentStore } from '../../../../lib/server/knowledge';
import { presentDocument, requireCollection, requireDocument } from '../../../../lib/server/knowledgeApi';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

interface RouteContext {
  params: Promise<{ id: string }>;
}

export const GET = route('api/documents/[id]', async (_req: Request, context: RouteContext): Promise<Response> => {
  const { id } = await context.params;
  const doc = requireDocument(id);
  const store = getDocumentStore();
  return Response.json({
    document: presentDocument(doc),
    versions: store.versions(id).map((v) => ({ id: v.id, version: v.version, filename: v.filename, sizeBytes: v.sizeBytes, superseded: v.superseded, status: v.status, createdAt: v.createdAt })),
    tables: store.tables(id).map((t) => ({ name: t.name, columns: t.columns, rows: t.rows.length, truncated: t.truncated === true })),
    hasThumbnail: store.readAsset(id, 'thumbnail') !== undefined,
  });
});

const patchSchema = z
  .object({
    filename: z.string().trim().min(1).max(255).optional(),
    /** Move to another collection. */
    collectionId: z.string().min(1).max(100).optional(),
  })
  .strict();

export const PATCH = route('api/documents/[id]', async (req: Request, context: RouteContext): Promise<Response> => {
  const { id } = await context.params;
  const body = await readJson(req, patchSchema, 16 * 1024);
  const doc = requireDocument(id);
  if (body.collectionId) {
    if (doc.conversationId) throw new PublicError('A file attached to a conversation cannot be moved into a collection; upload it to the collection instead.', 409);
    const target = requireCollection(body.collectionId);
    getDocumentStore().updateDocument(id, { collectionId: target.id, projectId: target.projectId ?? null });
  }
  if (body.filename) getDocumentStore().updateDocument(id, { filename: body.filename });
  return Response.json({ document: presentDocument(requireDocument(id)) });
});

/**
 * Deletes the document in all its versions: the stored original, the
 * extracted text, index entries, vectors, previews, typed tables and the
 * source records of replies that quoted it.
 */
export const DELETE = route('api/documents/[id]', async (_req: Request, context: RouteContext): Promise<Response> => {
  const { id } = await context.params;
  requireDocument(id);
  deleteDocument(id);
  return Response.json({ ok: true });
});
