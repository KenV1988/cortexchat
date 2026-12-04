import { describeLocator } from '@cortexchat/core';
import { z } from 'zod';
import { getDb } from '../../../lib/server/db';
import { PublicError, readQuery, route } from '../../../lib/server/http';
import { documentQueryEmbedding, getDocumentRetriever, getDocumentStore } from '../../../lib/server/knowledge';
import { getMemoryStore } from '../../../lib/server/memory';
import { getSettings } from '../../../lib/server/runtime';
import { SEARCH_MAX_LIMIT, SEARCH_TYPES, searchEverything, type SearchType } from '../../../lib/server/search';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const schema = z
  .object({
    q: z.string().trim().min(1).max(500),
    /** Comma-separated: conversation, message, project, memory, document, collection, task, artifact. Absent: all. */
    types: z.string().max(200).optional(),
    project: z.string().min(1).max(100).optional(),
    /** Start and end of a period: `YYYY-MM-DD` (local day boundaries are the client's to compute) or epoch milliseconds. `to` is exclusive. */
    from: z.string().max(40).optional(),
    to: z.string().max(40).optional(),
    /** Per type, at most 50. */
    limit: z.coerce.number().int().min(1).max(SEARCH_MAX_LIMIT).optional(),
    offset: z.coerce.number().int().min(0).max(10_000).optional(),
    archived: z.enum(['0', '1']).optional(),
    /** `1`: also compare document passages by meaning, when a local embedding model has indexed them. Nothing is sent to a hosted model. */
    semantic: z.enum(['0', '1']).optional(),
  })
  .strict();

function when(value: string | undefined, name: string): number | undefined {
  if (value === undefined) return undefined;
  const at = /^\d{1,16}$/.test(value) ? Number(value) : Date.parse(value);
  if (!Number.isFinite(at)) throw new PublicError(`Invalid request: ${name} is not a date.`, 400);
  return at;
}

/**
 * Search across conversations, messages, projects, memories, documents,
 * collections, agent tasks and generated files. Read-only and local: no
 * model writes anything and nothing leaves the computer.
 */
export const GET = route('api/search', async (req: Request): Promise<Response> => {
  const query = readQuery(req, schema);
  const types = query.types
    ?.split(',')
    .map((t) => t.trim())
    .filter((t): t is SearchType => (SEARCH_TYPES as readonly string[]).includes(t));
  if (query.types && !types?.length) throw new PublicError('Invalid request: types names no known kind of result.', 400);
  const from = when(query.from, 'from');
  const to = when(query.to, 'to');

  const wantsDocuments = !types || types.includes('document');
  const embedding = query.semantic === '1' && wantsDocuments ? await documentQueryEmbedding(query.q, req.signal) : undefined;
  const documents = getDocumentStore();

  const found = searchEverything(
    {
      db: getDb(),
      // Memory switched off for the whole app: nothing stored in memory is surfaced, here as in a reply.
      memories: (q, options) =>
        getSettings().memory.mode === 'disabled'
          ? []
          : getMemoryStore()
              .list({ query: q, statuses: ['current'], ...(options.projectId ? { projectId: options.projectId } : {}), limit: options.limit, offset: options.offset })
              .items.map((m) => ({ id: m.id, content: m.content, kind: m.kind, projectId: m.projectId ?? null, createdAt: m.createdAt, updatedAt: m.updatedAt, confirmation: m.confirmation })),
      passages: (q, collectionIds, limit) =>
        getDocumentRetriever()
          .search(q, { collectionIds }, { limit, tokenBudget: 6000, ...(embedding ?? {}) })
          .chunks.map((c) => {
            const doc = documents.getDocument(c.documentId);
            return {
              chunkId: String(c.chunkId),
              documentId: c.documentId,
              filename: c.filename,
              where: describeLocator(c.locator),
              text: c.text,
              collectionId: doc?.collectionId ?? null,
              projectId: doc?.projectId ?? null,
              at: doc?.createdAt ?? 0,
            };
          }),
    },
    {
      q: query.q,
      ...(types ? { types } : {}),
      ...(query.project ? { projectId: query.project } : {}),
      ...(from !== undefined ? { from } : {}),
      ...(to !== undefined ? { to } : {}),
      ...(query.limit ? { limit: query.limit } : {}),
      ...(query.offset ? { offset: query.offset } : {}),
      includeArchived: query.archived !== '0',
    },
  );
  return Response.json({ ...found, semantic: embedding !== undefined });
});
