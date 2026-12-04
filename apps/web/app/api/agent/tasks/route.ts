import { TASK_STATES, type AgentTaskState } from '@cortexchat/agent';
import { createTask, createTaskSchema, presentTask, recoveryNotice } from '../../../../lib/server/agentApi';
import { getAgentStore } from '../../../../lib/server/agents';
import { PublicError, readJson, route } from '../../../../lib/server/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export const GET = route('api/agent/tasks', async (req: Request): Promise<Response> => {
  const params = new URL(req.url).searchParams;
  const states = (params.get('states') ?? '').split(',').filter(Boolean);
  for (const s of states) if (!(TASK_STATES as readonly string[]).includes(s)) throw new PublicError(`unknown state "${s.slice(0, 40)}"`);
  const projectId = params.get('projectId');
  const conversationId = params.get('conversationId');
  const store = getAgentStore();
  const tasks = store.listTasks({
    limit: 200,
    ...(states.length ? { states: states as AgentTaskState[] } : {}),
    ...(projectId ? { projectId } : {}),
    ...(conversationId ? { conversationId } : {}),
  });
  const pending = new Map<string, number>();
  for (const a of store.listApprovals({ status: 'pending' })) pending.set(a.taskId, (pending.get(a.taskId) ?? 0) + 1);
  return Response.json({ tasks: tasks.map((t) => ({ ...presentTask(t), pendingApprovals: pending.get(t.id) ?? 0 })), recovery: recoveryNotice() });
});

export const POST = route('api/agent/tasks', async (req: Request): Promise<Response> => {
  const body = await readJson(req, createTaskSchema, 64 * 1024);
  return Response.json({ task: presentTask(createTask(body)) }, { status: 201 });
});
