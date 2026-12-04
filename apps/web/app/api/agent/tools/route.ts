import { listProfiles, listTools } from '../../../../lib/server/agentApi';
import { route } from '../../../../lib/server/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export const GET = route('api/agent/tools', async (): Promise<Response> => {
  return Response.json({ tools: listTools(), profiles: listProfiles() });
});
