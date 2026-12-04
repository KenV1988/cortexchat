import { ARTIFACT_FORMATS } from '@cortexchat/artifacts';
import { conversations } from '@cortexchat/db';
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { getDb } from '../../../lib/server/db';
import { PublicError, readJson, readQuery, route } from '../../../lib/server/http';
import { getArtifactStore } from '../../../lib/server/knowledge';
import { presentArtifact, publicError, requireProject } from '../../../lib/server/knowledgeApi';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const listQuery = z.object({ conversationId: z.string().min(1).max(100).optional(), projectId: z.string().min(1).max(100).optional(), taskId: z.string().min(1).max(100).optional() }).strict();

/** Generated files, newest version of each. */
export const GET = route('api/artifacts', async (req: Request): Promise<Response> => {
  const query = readQuery(req, listQuery);
  const artifacts = getArtifactStore().list({ latestOnly: true, limit: 500, ...(query.conversationId ? { conversationId: query.conversationId } : {}), ...(query.projectId ? { projectId: query.projectId } : {}), ...(query.taskId ? { taskId: query.taskId } : {}) });
  return Response.json({ artifacts: artifacts.map(presentArtifact), formats: ARTIFACT_FORMATS });
});

const createSchema = z
  .object({
    filename: z.string().trim().min(1).max(120),
    format: z.enum(ARTIFACT_FORMATS),
    /** The specification the file is generated from; validated by the generator. */
    spec: z.record(z.string(), z.unknown()),
    conversationId: z.string().min(1).max(100).optional(),
    projectId: z.string().min(1).max(100).optional(),
  })
  .strict();

/** Generates a file from a specification, reopens it to check it, and stores it. Nothing on disk outside the application's own folder is written. */
export const POST = route('api/artifacts', async (req: Request): Promise<Response> => {
  const body = await readJson(req, createSchema);
  let temporary = false;
  if (body.conversationId) {
    const row = getDb().select().from(conversations).where(eq(conversations.id, body.conversationId)).get();
    if (!row) throw new PublicError('conversation not found', 404);
    temporary = row.temporary;
  }
  requireProject(body.projectId);
  try {
    const artifact = await getArtifactStore().create({
      filename: body.filename,
      format: body.format,
      spec: body.spec,
      temporary,
      ...(body.conversationId ? { conversationId: body.conversationId } : {}),
      ...(body.projectId ? { projectId: body.projectId } : {}),
    });
    return Response.json({ artifact: presentArtifact(artifact) }, { status: artifact.status === 'ready' ? 201 : 422 });
  } catch (error) {
    throw publicError(error);
  }
});
