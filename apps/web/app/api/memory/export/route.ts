import { exportMemories } from '@cortexchat/memory';
import { route } from '../../../../lib/server/http';
import { getMemoryGraph, getMemoryStore, getProjectStore } from '../../../../lib/server/memory';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Everything in long-term memory as one readable JSON file (no vectors; they are rebuilt on import). */
export const GET = route('api/memory/export', async (): Promise<Response> => {
  const data = exportMemories({ store: getMemoryStore(), graph: getMemoryGraph(), projects: getProjectStore() });
  return new Response(JSON.stringify(data, null, 2), {
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Disposition': `attachment; filename="cortexchat-memory-${new Date().toISOString().slice(0, 10)}.json"`,
      'Cache-Control': 'no-store',
    },
  });
});
