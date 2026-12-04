import { z } from 'zod';
import { getAgentStore } from '../../../../lib/server/agents';
import { PublicError, readJson, route } from '../../../../lib/server/http';
import { getProjectStore } from '../../../../lib/server/memory';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

interface RouteContext {
  params: Promise<{ id: string }>;
}

const patchSchema = z
  .object({
    name: z.string().trim().min(1).max(120).optional(),
    projectId: z.string().min(1).max(64).nullable().optional(),
    readOnly: z.boolean().optional(),
  })
  .strict();

export const GET = route('api/workspaces/[id]', async (_req: Request, context: RouteContext): Promise<Response> => {
  const { id } = await context.params;
  const store = getAgentStore();
  const workspace = store.getWorkspace(id);
  if (!workspace) throw new PublicError('workspace not found', 404);
  return Response.json({ workspace, grants: store.listGrants({ workspaceId: id }) });
});

/** Name, project and read-only can change. The folder cannot: approve a new workspace for a different folder. */
export const PATCH = route('api/workspaces/[id]', async (req: Request, context: RouteContext): Promise<Response> => {
  const { id } = await context.params;
  const body = await readJson(req, patchSchema, 8 * 1024);
  const store = getAgentStore();
  if (!store.getWorkspace(id)) throw new PublicError('workspace not found', 404);
  if (body.projectId && !getProjectStore().get(body.projectId)) throw new PublicError('project not found', 404);
  const workspace = store.updateWorkspace(id, {
    ...(body.name !== undefined ? { name: body.name } : {}),
    ...(body.projectId !== undefined ? { projectId: body.projectId } : {}),
    ...(body.readOnly !== undefined ? { readOnly: body.readOnly } : {}),
  });
  return Response.json({ workspace });
});

/** Withdraws the approval and its standing permissions. The folder and its files are not touched. */
export const DELETE = route('api/workspaces/[id]', async (_req: Request, context: RouteContext): Promise<Response> => {
  const { id } = await context.params;
  const store = getAgentStore();
  if (!store.getWorkspace(id)) throw new PublicError('workspace not found', 404);
  const busy = store.listTasks({ states: ['CLASSIFYING', 'PLANNING', 'RUNNING', 'VERIFYING', 'WAITING_FOR_PERMISSION'], limit: 500 }).some((t) => t.workspaceId === id);
  if (busy) throw new PublicError('A task is working in this workspace. Cancel it first.', 409);
  store.deleteWorkspace(id);
  return Response.json({ ok: true });
});
