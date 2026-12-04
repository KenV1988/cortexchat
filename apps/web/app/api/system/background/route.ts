import { z } from 'zod';
import { readJson, route } from '../../../../lib/server/http';
import { getJobQueue, kickJobs } from '../../../../lib/server/jobs';
import { getSettings, updateSettings } from '../../../../lib/server/runtime';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

function state() {
  return { paused: getSettings().backgroundPaused, jobs: getJobQueue().counts() };
}

/** Whether background work (summaries, memory extraction, indexing) is paused, and what is waiting. */
export const GET = route('api/system/background', async (): Promise<Response> => Response.json(state()));

/** Pauses or resumes background work. The same switch as in Settings; replies in a chat are not affected. */
export const POST = route('api/system/background', async (req: Request): Promise<Response> => {
  const { paused } = await readJson(req, z.strictObject({ paused: z.boolean() }), 1024);
  updateSettings({ backgroundPaused: paused });
  if (!paused) kickJobs();
  return Response.json(state());
});
