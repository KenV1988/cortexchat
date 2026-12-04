import { z } from 'zod';
import { readJson, route } from '../../../../../lib/server/http';
import { getDocumentStore } from '../../../../../lib/server/knowledge';
import { MAX_EXCLUSIONS, MAX_EXCLUSION_LENGTH } from '@cortexchat/documents';
import { presentFolder, setFolderOptions } from '../../../../../lib/server/folderSync';
import { approveFolder, publicError, requireCollection, syncFolderNow } from '../../../../../lib/server/knowledgeApi';
import { PublicError } from '../../../../../lib/server/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

interface RouteContext {
  params: Promise<{ id: string }>;
}

const addSchema = z
  .object({
    /** Full path of a folder on this computer. The user typed or chose it; nothing else is ever scanned. */
    path: z.string().min(1).max(1000),
    /** Read the folder again when asked to synchronise. */
    sync: z.boolean().optional(),
    /** Keep the collection up to date in the background. Off unless asked for. */
    watch: z.boolean().optional(),
    /** Paths inside the folder that are never read (see docs/KNOWLEDGE.md). */
    exclude: z.array(z.string().min(1).max(MAX_EXCLUSION_LENGTH)).max(MAX_EXCLUSIONS).optional(),
  })
  .strict();

/** Approves a folder as a source for this collection and reads it once. */
export const POST = route('api/collections/[id]/folders', async (req: Request, context: RouteContext): Promise<Response> => {
  const { id } = await context.params;
  const body = await readJson(req, addSchema, 16 * 1024);
  requireCollection(id);
  const real = approveFolder(body.path);
  const store = getDocumentStore();
  if (store.listFolders(id).some((f) => f.rootPath === real)) throw new PublicError('That folder is already part of this collection.', 409);
  const folder = store.addFolder(id, real, body.sync ?? false);
  // Exclusion rules are stored before the first read, so excluded files are never read at all.
  if (body.exclude?.length) setFolderOptions(folder.id, { exclude: body.exclude });
  const result = await syncFolderNow(folder.id);
  if (body.watch) {
    try {
      setFolderOptions(folder.id, { watch: true });
    } catch (error) {
      throw publicError(error);
    }
  }
  return Response.json({ folder: presentFolder(store.getFolder(folder.id)!), result }, { status: 201 });
});
