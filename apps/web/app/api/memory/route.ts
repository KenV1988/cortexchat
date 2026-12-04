import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { scoreMemoryItem } from '@cortexchat/memory';
import { PublicError, readJson, route } from '../../../lib/server/http';
import { enqueueEmbedding } from '../../../lib/server/jobs';
import { getMemoryStore } from '../../../lib/server/memory';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * Memory inspection + export: every stored item as plain JSON. The raw
 * embedding vectors are left out (hundreds of numbers per item, meaningless
 * to a person and rebuilt automatically); `indexed` says whether one exists.
 */
export const GET = route('api/memory', async (): Promise<Response> => {
  const items = await getMemoryStore().all();
  return Response.json(items.map(({ embedding, embeddingModel: _model, ...item }) => ({ ...item, indexed: Boolean(embedding) })));
});

const kindSchema = z.enum(['fact', 'preference', 'project', 'goal', 'summary', 'entity_relation']);
const itemSchema = z.object({
  id: z.string().min(1).max(200).optional(),
  kind: kindSchema,
  content: z.string().trim().min(1).max(10_000),
});
const bodySchema = z.union([itemSchema.strict(), z.object({ items: z.array(itemSchema).min(1).max(2000) }).strict()]);

/**
 * Manual memory editing (add a fact/preference by hand) and bulk import.
 *
 * Items are stored first and embedded afterwards by a background job, so a
 * new memory is searchable (by keyword) the moment this returns, and an
 * unavailable or failing embedding backend can never lose it.
 */
export const POST = route('api/memory', async (req: Request): Promise<Response> => {
  const store = getMemoryStore();
  const body = await readJson(req, bodySchema);
  const now = Date.now();

  const items = 'items' in body ? body.items : [body];
  const created: string[] = [];
  for (const item of items) {
    const id = item.id ?? randomUUID();
    const existing = item.id ? await store.get(item.id) : undefined;
    await store.upsert({
      id,
      kind: item.kind,
      content: item.content,
      createdAt: existing?.createdAt ?? now,
      lastAccessedAt: now,
      score: scoreMemoryItem(item.kind, item.content),
    });
    created.push(id);
  }

  enqueueEmbedding();
  return Response.json({ ids: created }, { status: 201 });
});

export const DELETE = route('api/memory', async (req: Request): Promise<Response> => {
  const id = new URL(req.url).searchParams.get('id');
  if (!id) throw new PublicError('id query param is required', 400);

  await getMemoryStore().remove(id);
  return Response.json({ ok: true });
});
