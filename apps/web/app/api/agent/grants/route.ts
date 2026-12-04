import { getAgentStore } from '../../../../lib/server/agents';
import { route } from '../../../../lib/server/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Standing permissions the user gave: for one task or for one workspace. */
export const GET = route('api/agent/grants', async (req: Request): Promise<Response> => {
  const params = new URL(req.url).searchParams;
  const taskId = params.get('taskId');
  const workspaceId = params.get('workspaceId');
  return Response.json({ grants: getAgentStore().listGrants({ ...(taskId ? { taskId } : {}), ...(workspaceId ? { workspaceId } : {}) }) });
});
