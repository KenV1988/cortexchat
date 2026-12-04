import { getAgentStore } from '../../../../../../lib/server/agents';
import { PublicError, route } from '../../../../../../lib/server/http';
import { listResearchSources, researchLimitsFor } from '../../../../../../lib/server/research';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

interface RouteContext {
  params: Promise<{ id: string }>;
}

/** The pages a research task retrieved, with dates, how each was classified, and whether the report cites it. Page text is not returned in full. */
export const GET = route('api/agent/tasks/[id]/sources', async (_req: Request, context: RouteContext): Promise<Response> => {
  const { id } = await context.params;
  const task = getAgentStore().getTask(id);
  if (!task) throw new PublicError('task not found', 404);
  return Response.json({
    limits: researchLimitsFor(task),
    searches: task.usage.searches ?? 0,
    sources: listResearchSources(id).map(({ text, ...rest }) => ({ ...rest, excerpt: text.slice(0, 600) })),
  });
});
