import { validateWorkspaceRoot } from '@cortexchat/agent';
import { z } from 'zod';
import { getAgentStore, protectedDirectories } from '../../../lib/server/agents';
import { PublicError, readJson, route } from '../../../lib/server/http';
import { getProjectStore } from '../../../lib/server/memory';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const createSchema = z
  .object({
    name: z.string().trim().min(1).max(120),
    rootPath: z.string().trim().min(1).max(1024),
    projectId: z.string().min(1).max(64).optional(),
    readOnly: z.boolean().optional(),
  })
  .strict();

export const GET = route('api/workspaces', async (req: Request): Promise<Response> => {
  const projectId = new URL(req.url).searchParams.get('projectId') ?? undefined;
  const store = getAgentStore();
  return Response.json({ workspaces: store.listWorkspaces(projectId).map((w) => ({ ...w, grants: store.listGrants({ workspaceId: w.id }).length })) });
});

/**
 * Approves a folder as a workspace. This request IS the user's approval:
 * the folder is checked (it must exist, and may not be a drive root, the home
 * folder, a system or credential folder, a network path or the application's
 * own data) and stored by its real path, so a link cannot stand in for it.
 */
export const POST = route('api/workspaces', async (req: Request): Promise<Response> => {
  const body = await readJson(req, createSchema, 8 * 1024);
  const store = getAgentStore();
  if (body.projectId && !getProjectStore().get(body.projectId)) throw new PublicError('project not found', 404);
  const checked = await validateWorkspaceRoot(body.rootPath, { protectedDirs: protectedDirectories() });
  if (!checked.ok) throw new PublicError(checked.message, 400);
  if (store.listWorkspaces().some((w) => w.rootPath === checked.rootPath)) throw new PublicError('That folder is already a workspace.', 409);
  const workspace = store.createWorkspace({
    name: body.name,
    rootPath: checked.rootPath,
    ...(body.projectId ? { projectId: body.projectId } : {}),
    ...(body.readOnly !== undefined ? { readOnly: body.readOnly } : {}),
  });
  return Response.json({ workspace }, { status: 201 });
});
