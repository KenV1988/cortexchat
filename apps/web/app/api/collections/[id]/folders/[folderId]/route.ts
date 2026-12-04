import { MAX_EXCLUSIONS, MAX_EXCLUSION_LENGTH } from '@cortexchat/documents';
import { z } from 'zod';
import { PublicError, readJson, readQuery, route } from '../../../../../../lib/server/http';
import { deleteDocument, getDocumentStore } from '../../../../../../lib/server/knowledge';
import { forgetFolder, presentFolder, setFolderOptions } from '../../../../../../lib/server/folderSync';
import { publicError, syncFolderNow } from '../../../../../../lib/server/knowledgeApi';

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
  return Response.json({ folder: presentFolder(getDocumentStore().getFolder(folderId)!), result });
});

/** The folder with its watch settings and what the watcher is doing now. */
export const GET = route('api/collections/[id]/folders/[folderId]', async (_req: Request, context: RouteContext): Promise<Response> => {
  const { id, folderId } = await context.params;
  return Response.json({ folder: presentFolder(requireFolder(id, folderId)) });
});

const patchSchema = z
  .object({
    /** Keep the collection up to date in the background. Applies to this approved folder only. */
    watch: z.boolean().optional(),
    /** Replaces the folder's exclusion rules. */
    exclude: z.array(z.string().min(1).max(MAX_EXCLUSION_LENGTH)).max(MAX_EXCLUSIONS).optional(),
  })
  .strict()
  .refine((v) => v.watch !== undefined || v.exclude !== undefined, { message: 'nothing to change' });

/** Switches watching on or off for this folder, or changes what is excluded. */
export const PATCH = route('api/collections/[id]/folders/[folderId]', async (req: Request, context: RouteContext): Promise<Response> => {
  const { id, folderId } = await context.params;
  const body = await readJson(req, patchSchema, 32 * 1024);
  const folder = requireFolder(id, folderId);
  try {
    setFolderOptions(folderId, { ...(body.watch !== undefined ? { watch: body.watch } : {}), ...(body.exclude ? { exclude: body.exclude } : {}) });
  } catch (error) {
    throw publicError(error);
  }
  return Response.json({ folder: presentFolder(folder) });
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
  // Watching stops with the approval: the switch, the rules and the cache of what was seen are removed.
  forgetFolder(folderId);
  return Response.json({ ok: true, removedDocuments: removed });
});
