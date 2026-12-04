import { z } from 'zod';
import { PublicError, readJson, route } from '../../../../../lib/server/http';
import { enqueueDocument, getDocumentPipeline } from '../../../../../lib/server/knowledge';
import { presentDocument, requireDocument, stopDocument } from '../../../../../lib/server/knowledgeApi';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

interface RouteContext {
  params: Promise<{ id: string }>;
}

const schema = z.object({ action: z.enum(['cancel', 'reprocess']) }).strict();

/** cancel: stop reading the file (nothing half-read is kept). reprocess: read the stored original again from the start. */
export const POST = route('api/documents/[id]/actions', async (req: Request, context: RouteContext): Promise<Response> => {
  const { id } = await context.params;
  const body = await readJson(req, schema, 1024);
  const doc = requireDocument(id);
  if (body.action === 'cancel') {
    if (doc.status !== 'queued' && doc.status !== 'processing') throw new PublicError('That file is not being processed.', 409);
    stopDocument(id);
  } else {
    if (doc.status === 'queued' || doc.status === 'processing') throw new PublicError('That file is already being processed.', 409);
    if (!getDocumentPipeline().requeue(id)) throw new PublicError('An old version cannot be processed again.', 409);
    enqueueDocument(id);
  }
  return Response.json({ document: presentDocument(requireDocument(id)) });
});
