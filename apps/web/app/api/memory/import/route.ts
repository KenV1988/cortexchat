import { MEMORY_KINDS } from '@cortexchat/core';
import { importMemories, memoryExportSchema, type MemoryExport } from '@cortexchat/memory';
import { z } from 'zod';
import { PublicError, readJson, route } from '../../../../lib/server/http';
import { enqueueEmbedding } from '../../../../lib/server/jobs';
import { getMemoryGraph, getMemoryIngestor, getMemoryStore, getProjectStore } from '../../../../lib/server/memory';
import { getSettings } from '../../../../lib/server/runtime';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** An export from before Phase 3: a bare list of `{ id?, kind, content }`. Those memories were all added by hand, so they stay the user's own statements. */
const legacySchema = z.array(z.object({ id: z.string().max(200).optional(), kind: z.enum(MEMORY_KINDS), content: z.string().trim().min(1).max(10_000) }).passthrough()).max(200_000);
const bodySchema = z.union([memoryExportSchema, legacySchema]);

const MAX_IMPORT_BYTES = 32 * 1024 * 1024;

/**
 * Loads a memory export. Imported data is untrusted input: it passes the
 * same screens as anything else (no secrets, no instruction-like text,
 * nothing the user asked to forget, no duplicates).
 */
export const POST = route('api/memory/import', async (req: Request): Promise<Response> => {
  const body = await readJson(req, bodySchema, MAX_IMPORT_BYTES);
  if (getSettings().memory.mode !== 'normal') {
    throw new PublicError('Memory is turned off or read-only (Settings → Memory), so nothing can be imported.', 409);
  }
  const data: MemoryExport = Array.isArray(body)
    ? { memories: body.map((m, i) => ({ id: m.id ?? `legacy-${i}`, kind: m.kind, content: m.content, provenance: 'user_explicit' as const })) }
    : body;
  const report = importMemories({ store: getMemoryStore(), graph: getMemoryGraph(), projects: getProjectStore(), ingestor: getMemoryIngestor() }, data);
  enqueueEmbedding();
  return Response.json(report, { status: 201 });
});
