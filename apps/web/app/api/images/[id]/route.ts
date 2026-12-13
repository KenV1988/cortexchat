import { isPictureSpec } from '@cortexchat/artifacts';
import { PublicError, route } from '../../../../lib/server/http';
import { getJobQueue } from '../../../../lib/server/jobs';
import { JOB_GENERATE_IMAGE } from '../../../../lib/server/imageGeneration';
import { getArtifactStore } from '../../../../lib/server/knowledge';
import { presentArtifact } from '../../../../lib/server/knowledgeApi';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

interface RouteContext {
  params: Promise<{ id: string }>;
}

/**
 * Where a queued picture stands: `queued`, `generating`, `ready` or `failed`
 * (with the stored picture, or its reason), or `discarded` when its
 * conversation was deleted before it was made. The file itself is
 * downloaded at GET /api/artifacts/<id>/file.
 */
export const GET = route('api/images/[id]', async (_req: Request, context: RouteContext): Promise<Response> => {
  const { id } = await context.params;
  const artifact = getArtifactStore().get(id);
  if (artifact && isPictureSpec(artifact.spec)) {
    return Response.json({ id, status: artifact.status === 'generating' ? 'generating' : artifact.status, artifact: { ...presentArtifact(artifact), spec: artifact.spec } });
  }
  const job = getJobQueue().get(id);
  if (!job || job.type !== JOB_GENERATE_IMAGE) throw new PublicError('picture not found', 404);
  const status = job.status === 'pending' ? 'queued' : job.status === 'running' ? 'generating' : job.status === 'done' ? 'discarded' : 'failed';
  return Response.json({ id, status, attempts: job.attempts, maxAttempts: job.maxAttempts, ...(job.status === 'pending' && job.lastError ? { lastError: job.lastError } : {}) });
});
