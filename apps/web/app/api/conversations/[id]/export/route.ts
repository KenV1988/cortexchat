import { z } from 'zod';
import { conversationMarkdown, exportConversation, exportFilename } from '../../../../../lib/server/conversations';
import { getDb } from '../../../../../lib/server/db';
import { PublicError, readQuery, route } from '../../../../../lib/server/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const schema = z
  .object({
    format: z.enum(['md', 'json']).optional(),
    /** JSON only: include the stored versions that are not on the shown path. */
    versions: z.enum(['0', '1']).optional(),
  })
  .strict();

function download(body: string, filename: string, type: string): Response {
  return new Response(body, {
    headers: {
      'Content-Type': `${type}; charset=utf-8`,
      'Content-Disposition': `attachment; filename="${filename}"`,
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}

/** Downloads one conversation as Markdown (the shown path) or JSON (optionally with every stored version). */
export const GET = route('api/conversations/[id]/export', async (req: Request, context: { params: Promise<{ id: string }> }): Promise<Response> => {
  const { id } = await context.params;
  const query = readQuery(req, schema);
  const format = query.format ?? 'md';
  const exported = exportConversation(getDb(), id, { allVersions: format === 'json' && query.versions === '1' });
  if (!exported) throw new PublicError('not found', 404);
  return format === 'json'
    ? download(JSON.stringify(exported, null, 2), exportFilename(exported.conversation.title, 'json'), 'application/json')
    : download(conversationMarkdown(exported), exportFilename(exported.conversation.title, 'md'), 'text/markdown');
});
