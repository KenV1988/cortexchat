import { z } from 'zod';
import { presentApproval, presentStep, presentTask } from '../../../../../lib/server/agentApi';
import { controlTask, deleteTask, getAgentStore } from '../../../../../lib/server/agents';
import { PublicError, readJson, route } from '../../../../../lib/server/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

interface RouteContext {
  params: Promise<{ id: string }>;
}

const actionSchema = z.object({ action: z.enum(['pause', 'resume', 'cancel', 'retry']) }).strict();

/** One task with its timeline. `?after=<seq>` returns only newer steps, for polling. */
export const GET = route('api/agent/tasks/[id]', async (req: Request, context: RouteContext): Promise<Response> => {
  const { id } = await context.params;
  const store = getAgentStore();
  const task = store.getTask(id);
  if (!task) throw new PublicError('task not found', 404);
  const after = Number(new URL(req.url).searchParams.get('after') ?? '0');
  const workspace = task.workspaceId ? store.getWorkspace(task.workspaceId) : undefined;
  return Response.json({
    task: presentTask(task),
    workspace: workspace ?? null,
    steps: store.listSteps(id, Number.isInteger(after) && after > 0 ? after : 0).map(presentStep),
    approvals: store.listApprovals({ taskId: id }).map(presentApproval),
    grants: store.listGrants({ taskId: id }),
  });
});

export const POST = route('api/agent/tasks/[id]', async (req: Request, context: RouteContext): Promise<Response> => {
  const { id } = await context.params;
  const body = await readJson(req, actionSchema, 1024);
  if (!getAgentStore().getTask(id)) throw new PublicError('task not found', 404);
  const refusal = controlTask(id, body.action);
  if (refusal) throw new PublicError(refusal, 409);
  return Response.json({ task: presentTask(getAgentStore().getTask(id)!) });
});

export const DELETE = route('api/agent/tasks/[id]', async (_req: Request, context: RouteContext): Promise<Response> => {
  const { id } = await context.params;
  if (!deleteTask(id)) throw new PublicError('task not found', 404);
  return Response.json({ ok: true });
});
