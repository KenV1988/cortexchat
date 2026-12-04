import { route } from '../../../../lib/server/http';
import { getMemoryStore } from '../../../../lib/server/memory';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * Clears the "do not learn this again" list. The list holds word hashes
 * only, so entries cannot be shown; clearing all of them is the one
 * operation it supports.
 */
export const DELETE = route('api/memory/suppressions', async (): Promise<Response> => {
  return Response.json({ cleared: getMemoryStore().clearSuppressions() });
});
