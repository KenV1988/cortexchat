import { AnalysisError, runFinance } from '@cortexchat/artifacts';
import { z } from 'zod';
import { PublicError, readJson, route } from '../../../../lib/server/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** The operation and its fields are validated by `runFinance` (strict, bounded); this bounds the envelope. */
const schema = z.object({ request: z.record(z.string().max(40), z.union([z.string().max(40), z.number(), z.boolean()])) }).strict();

/**
 * Exact decimal arithmetic for common money questions (VAT, margin,
 * percentage change, growth, loan payment). The application computes the
 * result; no model is involved. Every answer carries a note that it is a
 * calculation and not financial advice.
 */
export const POST = route('api/analysis/finance', async (req: Request): Promise<Response> => {
  const body = await readJson(req, schema, 4 * 1024);
  try {
    return Response.json(runFinance(body.request));
  } catch (error) {
    if (error instanceof AnalysisError) throw new PublicError(error.message, 422);
    throw error;
  }
});
