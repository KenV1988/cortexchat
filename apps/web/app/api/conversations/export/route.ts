import { and, desc, eq, inArray, isNull } from 'drizzle-orm';
import { conversations } from '@cortexchat/db';
import { z } from 'zod';
import { EXPORT_BUNDLE_FORMAT, EXPORT_VERSION, conversationMarkdown, exportConversation, type ExportedConversation } from '../../../../lib/server/conversations';
import { getDb } from '../../../../lib/server/db';
import { PublicError, readQuery, route } from '../../../../lib/server/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const MAX = 200;
const schema = z
  .object({
    /** Comma-separated conversation ids (at most 200). Absent: the most recently used 200. */
    ids: z.string().max(MAX * 101).optional(),
    format: z.enum(['md', 'json']).optional(),
    versions: z.enum(['0', '1']).optional(),
  })
  .strict();

/** Downloads several conversations in one file. Temporary and deleted conversations are never included. */
export const GET = route('api/conversations/export', async (req: Request): Promise<Response> => {
  const query = readQuery(req, schema);
  const db = getDb();
  const ids = query.ids ? [...new Set(query.ids.split(',').map((s) => s.trim()).filter(Boolean))] : undefined;
  if (ids && ids.length > MAX) throw new PublicError(`At most ${MAX} conversations can be exported at once.`, 400);
  const rows = db
    .select({ id: conversations.id })
    .from(conversations)
    .where(and(isNull(conversations.deletedAt), eq(conversations.temporary, false), ...(ids ? [inArray(conversations.id, ids)] : [])))
    .orderBy(desc(conversations.updatedAt))
    .limit(MAX)
    .all();
  const format = query.format ?? 'json';
  const exported = rows
    .map((row) => exportConversation(db, row.id, { allVersions: format === 'json' && query.versions === '1' }))
    .filter((c): c is ExportedConversation => c !== undefined);
  const day = new Date().toISOString().slice(0, 10);
  const headers = (type: string, extension: string) => ({
    'Content-Type': `${type}; charset=utf-8`,
    'Content-Disposition': `attachment; filename="cortexchat-conversations-${day}.${extension}"`,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  if (format === 'md') return new Response(exported.map(conversationMarkdown).join('\n\n---\n\n'), { headers: headers('text/markdown', 'md') });
  return new Response(JSON.stringify({ format: EXPORT_BUNDLE_FORMAT, version: EXPORT_VERSION, exportedAt: Date.now(), conversations: exported }, null, 2), {
    headers: headers('application/json', 'json'),
  });
});
