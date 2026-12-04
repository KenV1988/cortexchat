import { runAnalysis } from '@cortexchat/artifacts';
import { z } from 'zod';
import { PublicError, readJson, route } from '../../../lib/server/http';
import { getDocumentStore } from '../../../lib/server/knowledge';
import { publicError, requireDocument } from '../../../lib/server/knowledgeApi';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const schema = z
  .object({
    documentId: z.string().min(1).max(100),
    table: z.string().max(200).optional(),
    /** profile | describe | query | duplicates | quality — validated by the analysis engine. */
    request: z.record(z.string(), z.unknown()),
  })
  .strict();

/**
 * Exact calculations over a table of a stored spreadsheet or CSV file.
 * The application computes every number; no model is involved and no
 * generated code is run.
 */
export const POST = route('api/analysis', async (req: Request): Promise<Response> => {
  const body = await readJson(req, schema, 64 * 1024);
  const doc = requireDocument(body.documentId);
  if (doc.status !== 'ready') throw new PublicError('That file has not been read yet.', 409);
  const tables = getDocumentStore().tables(doc.id);
  if (!tables.length) throw new PublicError('That file contains no table.', 422);
  const table = body.table ? tables.find((t) => t.name.toLowerCase() === body.table!.toLowerCase()) : tables[0];
  if (!table) throw new PublicError(`There is no table named "${body.table}". Tables: ${tables.map((t) => t.name).join(', ')}`, 404);
  try {
    const result = runAnalysis(table, body.request);
    return Response.json({
      table: table.name,
      columns: result.table.columns,
      rows: result.table.rows.slice(0, 1000),
      totalRows: result.table.rows.length,
      computed: result.computed,
      warnings: [...result.warnings, ...(table.truncated ? ['The stored table does not hold every row of the file.'] : [])],
    });
  } catch (error) {
    throw publicError(error);
  }
});
