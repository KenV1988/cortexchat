import { describeLocator } from '@cortexchat/core';
import { z } from 'zod';
import { readJson, route } from '../../../../lib/server/http';
import { documentQueryEmbedding, getDocumentRetriever } from '../../../../lib/server/knowledge';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const schema = z
  .object({
    query: z.string().trim().min(2).max(500),
    collectionIds: z.array(z.string().min(1).max(100)).max(50).optional(),
    conversationId: z.string().min(1).max(100).optional(),
    limit: z.number().int().min(1).max(30).optional(),
  })
  .strict()
  .refine((b) => (b.collectionIds?.length ?? 0) > 0 || Boolean(b.conversationId), { message: 'say which collections or conversation to search' });

/** Searches documents directly (no model): keyword, identifier and — when a local embedding model is ready — meaning search. */
export const POST = route('api/documents/search', async (req: Request): Promise<Response> => {
  const body = await readJson(req, schema, 16 * 1024);
  const embedding = await documentQueryEmbedding(body.query, req.signal);
  const found = getDocumentRetriever().search(
    body.query,
    { ...(body.collectionIds?.length ? { collectionIds: body.collectionIds } : {}), ...(body.conversationId ? { conversationId: body.conversationId } : {}) },
    { limit: body.limit ?? 10, tokenBudget: 4000, ...(embedding ?? {}) },
  );
  return Response.json({
    results: found.chunks.map((c) => ({ chunkId: c.chunkId, documentId: c.documentId, filename: c.filename, where: describeLocator(c.locator), heading: c.heading, text: c.text.slice(0, 1200), matched: c.matched })),
    stats: found.stats,
    meaningSearch: embedding !== undefined,
  });
});
