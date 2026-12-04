import { z } from 'zod';
import { presentMcpServer } from '../../../../../lib/server/agentApi';
import { connectMcpServer, getAgentStore, getMcpManager } from '../../../../../lib/server/agents';
import { PublicError, readJson, route } from '../../../../../lib/server/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

interface RouteContext {
  params: Promise<{ id: string }>;
}

const patchSchema = z.object({ approved: z.boolean().optional(), enabled: z.boolean().optional() }).strict();

/**
 * Approves, enables or disables a server. Approving starts the program the
 * user registered — nothing is downloaded or installed. Its tools still ask
 * for permission on every use.
 */
export const PATCH = route('api/mcp/servers/[id]', async (req: Request, context: RouteContext): Promise<Response> => {
  const { id } = await context.params;
  const body = await readJson(req, patchSchema, 1024);
  const store = getAgentStore();
  if (!store.getMcpServer(id)) throw new PublicError('MCP server not found', 404);
  const updated = store.updateMcpServer(id, { ...(body.approved !== undefined ? { approved: body.approved } : {}), ...(body.enabled !== undefined ? { enabled: body.enabled } : {}) });
  if (!updated) throw new PublicError('MCP server not found', 404);
  return Response.json({ server: presentMcpServer(await connectMcpServer(updated)) });
});

export const DELETE = route('api/mcp/servers/[id]', async (_req: Request, context: RouteContext): Promise<Response> => {
  const { id } = await context.params;
  const store = getAgentStore();
  if (!store.getMcpServer(id)) throw new PublicError('MCP server not found', 404);
  await getMcpManager().disconnect(id);
  store.deleteMcpServer(id);
  return Response.json({ ok: true });
});
