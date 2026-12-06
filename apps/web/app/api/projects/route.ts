import { z } from 'zod';
import { PublicError, readJson, route } from '../../../lib/server/http';
import { getProjectStore } from '../../../lib/server/memory';
import { projectFields } from '../../../lib/server/memoryApi';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const createSchema = z
  .object({
    name: projectFields.name,
    aliases: projectFields.aliases.optional(),
    description: projectFields.description.optional(),
    instructions: projectFields.instructions.optional(),
    status: projectFields.status.optional(),
    repository: projectFields.repository.optional(),
    urls: projectFields.urls.optional(),
    confidential: z.boolean().optional(),
  })
  .strict();

export const GET = route('api/projects', async (req: Request): Promise<Response> => {
  const store = getProjectStore();
  const includeArchived = new URL(req.url).searchParams.get('archived') === 'true';
  return Response.json({ projects: store.list({ includeArchived }).map((p) => ({ ...p, stats: store.stats(p.id) })) });
});

export const POST = route('api/projects', async (req: Request): Promise<Response> => {
  const body = await readJson(req, createSchema, 64 * 1024);
  const store = getProjectStore();
  if (store.findByName(body.name)) throw new PublicError('A project with that name already exists.', 409);
  const project = store.create({
    name: body.name,
    ...(body.aliases ? { aliases: body.aliases } : {}),
    ...(body.description !== undefined ? { description: body.description } : {}),
    ...(body.instructions !== undefined ? { instructions: body.instructions } : {}),
    ...(body.status ? { status: body.status } : {}),
    ...(body.repository !== undefined ? { repository: body.repository } : {}),
    ...(body.urls ? { urls: body.urls } : {}),
    ...(body.confidential !== undefined ? { confidential: body.confidential } : {}),
  });
  return Response.json({ project }, { status: 201 });
});
