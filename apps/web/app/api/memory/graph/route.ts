import { route } from '../../../../lib/server/http';
import { getMemoryGraph } from '../../../../lib/server/memory';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** The knowledge graph: entities and the dated relations between them (`?history=true` includes superseded ones). */
export const GET = route('api/memory/graph', async (req: Request): Promise<Response> => {
  const params = new URL(req.url).searchParams;
  const graph = getMemoryGraph();
  const project = params.get('project')?.slice(0, 100);
  return Response.json({
    entities: graph.listEntities(1000),
    relations: graph.listRelations({ ...(project ? { projectId: project } : {}), includeHistory: params.get('history') === 'true', limit: 1000 }),
  });
});
