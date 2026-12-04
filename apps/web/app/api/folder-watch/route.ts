import { z } from 'zod';
import { folderWatchOverview, setFolderWatchPaused } from '../../../lib/server/folderSync';
import { readJson, route } from '../../../lib/server/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Folder watching as a whole: whether it is paused, the fixed limits, and every approved folder with its state. */
export const GET = route('api/folder-watch', async (): Promise<Response> => Response.json(folderWatchOverview()));

const schema = z.object({ paused: z.boolean() }).strict();

/** Pauses or resumes watching for all folders. Per-folder switches and rules are kept. */
export const POST = route('api/folder-watch', async (req: Request): Promise<Response> => {
  const body = await readJson(req, schema, 1024);
  setFolderWatchPaused(body.paused);
  return Response.json(folderWatchOverview());
});
