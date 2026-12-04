import { z } from 'zod';
import { PublicError, readQuery, route } from '../../../../../lib/server/http';
import { getDocumentStore } from '../../../../../lib/server/knowledge';
import { fileResponse, requireDocument } from '../../../../../lib/server/knowledgeApi';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

interface RouteContext {
  params: Promise<{ id: string }>;
}

const querySchema = z.object({ kind: z.enum(['original', 'thumbnail', 'text']).optional() }).strict();

/**
 * original: the stored file, always as a download. thumbnail: the small
 * preview picture made by the application. text: the extracted text as a
 * plain-text export. Nothing from a document is ever served as a page the
 * browser would run.
 */
export const GET = route('api/documents/[id]/file', async (req: Request, context: RouteContext): Promise<Response> => {
  const { id } = await context.params;
  const query = readQuery(req, querySchema);
  const doc = requireDocument(id);
  const store = getDocumentStore();
  if (query.kind === 'thumbnail') {
    const asset = store.readAsset(id, 'thumbnail');
    if (!asset) throw new PublicError('no preview picture', 404);
    return fileResponse(asset.bytes, 'thumbnail.jpg', asset.mime, { inline: true });
  }
  if (query.kind === 'text') {
    return fileResponse(new TextEncoder().encode(store.extractedText(id)), doc.filename.replace(/\.[^.]+$/, '') + '.txt', 'text/plain; charset=utf-8');
  }
  const bytes = store.readOriginal(id);
  if (!bytes) throw new PublicError('The stored file is missing.', 404);
  return fileResponse(bytes, doc.filename, doc.mime);
});
