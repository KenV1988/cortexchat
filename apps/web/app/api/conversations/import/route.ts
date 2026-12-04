import { importConversations, importSchema } from '../../../../lib/server/conversations';
import { getDb } from '../../../../lib/server/db';
import { readJson, route } from '../../../../lib/server/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * Imports a file this app exported (one conversation or a bundle), as new
 * conversations. The body is the file itself, limited by the app's request
 * size limit. Imported text is stored as written and is never read for
 * memories; only what is said after the import can be learned from.
 */
export const POST = route('api/conversations/import', async (req: Request): Promise<Response> => {
  const body = await readJson(req, importSchema);
  return Response.json(importConversations(getDb(), body), { status: 201 });
});
