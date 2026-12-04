import { describeLocator } from '@cortexchat/core';
import { z } from 'zod';
import { PublicError, readQuery, route } from '../../../../../lib/server/http';
import { getDocumentStore } from '../../../../../lib/server/knowledge';
import { requireDocument } from '../../../../../lib/server/knowledgeApi';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

interface RouteContext {
  params: Promise<{ id: string }>;
}

const querySchema = z
  .object({
    /** Open the passage a citation points at, with its neighbours. */
    chunk: z.coerce.number().int().min(0).optional(),
    from: z.coerce.number().int().min(0).optional(),
    count: z.coerce.number().int().min(1).max(40).optional(),
  })
  .strict();

/** The extracted text of a document, part by part, with each part's place in the source. */
export const GET = route('api/documents/[id]/chunks', async (req: Request, context: RouteContext): Promise<Response> => {
  const { id } = await context.params;
  const query = readQuery(req, querySchema);
  const doc = requireDocument(id);
  const store = getDocumentStore();
  let from = query.from ?? 0;
  let focus: number | undefined;
  if (query.chunk !== undefined) {
    const chunk = store.chunkById(query.chunk);
    if (!chunk || chunk.documentId !== id) throw new PublicError('That passage no longer exists.', 404);
    focus = chunk.seq;
    from = Math.max(chunk.seq - 1, 0);
  }
  const count = query.count ?? (focus !== undefined ? 3 : 20);
  const parts = store.chunks(id, { from, to: from + count - 1 });
  return Response.json({
    document: { id: doc.id, filename: doc.filename, kind: doc.kind, chunkCount: doc.chunkCount },
    ...(focus !== undefined ? { focus } : {}),
    parts: parts.map((p) => ({ id: p.id, seq: p.seq, kind: p.kind, heading: p.heading, where: describeLocator(p.locator), text: p.text })),
  });
});
