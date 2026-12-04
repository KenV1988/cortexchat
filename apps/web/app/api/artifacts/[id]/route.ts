import { PublicError, route } from '../../../../lib/server/http';
import { getArtifactStore } from '../../../../lib/server/knowledge';
import { presentArtifact } from '../../../../lib/server/knowledgeApi';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

interface RouteContext {
  params: Promise<{ id: string }>;
}

export const GET = route('api/artifacts/[id]', async (_req: Request, context: RouteContext): Promise<Response> => {
  const { id } = await context.params;
  const store = getArtifactStore();
  const artifact = store.get(id);
  if (!artifact) throw new PublicError('file not found', 404);
  return Response.json({ artifact: { ...presentArtifact(artifact), spec: artifact.spec }, versions: store.versions(id).map(presentArtifact) });
});

/** Deletes the generated file in all its versions. */
export const DELETE = route('api/artifacts/[id]', async (_req: Request, context: RouteContext): Promise<Response> => {
  const { id } = await context.params;
  const store = getArtifactStore();
  if (!store.get(id)) throw new PublicError('file not found', 404);
  const removed = store.remove(id, { allVersions: true });
  return Response.json({ ok: true, removedVersions: removed });
});
