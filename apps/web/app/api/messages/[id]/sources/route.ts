import { describeLocator } from '@cortexchat/core';
import { getTurnDocuments } from '../../../../../lib/server/chatOrchestrator';
import { route } from '../../../../../lib/server/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

interface RouteContext {
  params: Promise<{ id: string }>;
}

/**
 * The evidence that was supplied to one reply under citation markers, as
 * recorded when the reply was generated, and which markers the reply used.
 * Sources of a document deleted since then are no longer listed.
 */
export const GET = route('api/messages/[id]/sources', async (_req: Request, context: RouteContext): Promise<Response> => {
  const { id } = await context.params;
  const sources = getTurnDocuments().sourcesOf(id.slice(0, 100));
  return Response.json({
    sources: sources.map((s) => ({ n: s.n, kind: s.kind, title: s.title, where: describeLocator(s.locator), snippet: s.snippet.slice(0, 1200), cited: s.cited, refId: s.refId, ...(s.documentId ? { documentId: s.documentId } : {}), ...(s.url ? { url: s.url } : {}) })),
  });
});
