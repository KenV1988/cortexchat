import { refuseServerCommand } from '@cortexchat/agent';
import { z } from 'zod';
import { presentMcpServer } from '../../../../lib/server/agentApi';
import { getAgentStore } from '../../../../lib/server/agents';
import { PublicError, readJson, route } from '../../../../lib/server/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const createSchema = z
  .object({
    name: z.string().trim().min(1).max(60),
    command: z.string().trim().min(1).max(1024),
    args: z.array(z.string().max(1024)).max(32).optional(),
  })
  .strict();

export const GET = route('api/mcp/servers', async (): Promise<Response> => {
  return Response.json({ servers: getAgentStore().listMcpServers().map(presentMcpServer), transports: { stdio: 'supported', streamableHttp: 'not supported', sse: 'not supported' } });
});

/** Registers a local MCP server. It is stored unapproved and is not started until the user approves it. */
export const POST = route('api/mcp/servers', async (req: Request): Promise<Response> => {
  const body = await readJson(req, createSchema, 16 * 1024);
  const args = body.args ?? [];
  const refusal = refuseServerCommand(body.command, args);
  if (refusal) throw new PublicError(refusal, 400);
  const store = getAgentStore();
  if (store.listMcpServers().some((s) => s.name.toLowerCase() === body.name.toLowerCase())) throw new PublicError('An MCP server with that name already exists.', 409);
  return Response.json({ server: presentMcpServer(store.createMcpServer({ name: body.name, command: body.command, args })) }, { status: 201 });
});
