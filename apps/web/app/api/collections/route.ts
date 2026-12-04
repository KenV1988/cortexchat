import { z } from 'zod';
import { readJson, route } from '../../../lib/server/http';
import { getDocumentStore } from '../../../lib/server/knowledge';
import { formats, presentCollection, requireProject } from '../../../lib/server/knowledgeApi';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const createSchema = z
  .object({
    name: z.string().trim().min(1).max(120),
    description: z.string().max(2000).optional(),
    /** The project whose conversations search this collection by default. */
    projectId: z.string().min(1).max(100).optional(),
  })
  .strict();

/** Knowledge collections, optionally those of one project, with their approved folders. */
export const GET = route('api/collections', async (req: Request): Promise<Response> => {
  const projectId = new URL(req.url).searchParams.get('projectId')?.slice(0, 100);
  const store = getDocumentStore();
  const folders = store.listFolders();
  return Response.json({
    collections: store.listCollections(projectId ? { projectId } : {}).map((c) => presentCollection(c, folders.filter((f) => f.collectionId === c.id))),
    ...formats(),
  });
});

export const POST = route('api/collections', async (req: Request): Promise<Response> => {
  const body = await readJson(req, createSchema, 16 * 1024);
  requireProject(body.projectId);
  const collection = getDocumentStore().createCollection({ name: body.name, ...(body.description ? { description: body.description } : {}), ...(body.projectId ? { projectId: body.projectId } : {}) });
  return Response.json({ collection: presentCollection(collection) }, { status: 201 });
});
