import { isValidOllamaModelName } from '@cortexchat/providers';
import { z } from 'zod';
import { PublicError, readJson, route } from '../../../../lib/server/http';
import { getOllamaRuntime, invalidateRuntime } from '../../../../lib/server/runtime';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const bodySchema = z.object({ model: z.string().min(1).max(200) }).strict();

/** Unloads a model from memory right away (it stays installed). */
export const POST = route('api/models/unload', async (req: Request): Promise<Response> => {
  const body = await readJson(req, bodySchema);
  if (!isValidOllamaModelName(body.model)) throw new PublicError('That is not a valid model name.', 400);
  const runtime = getOllamaRuntime();
  const loaded = await runtime.loaded();
  const target = loaded.find((m) => m.name === body.model || m.name === `${body.model}:latest`);
  if (!target) return Response.json({ unloaded: false, reason: 'not loaded' });
  try {
    await runtime.unload(target.name);
  } catch (error) {
    throw new PublicError(`Ollama could not unload ${target.name}: ${error instanceof Error ? error.message.slice(0, 300) : 'unknown error'}`, 502);
  } finally {
    invalidateRuntime();
  }
  return Response.json({ unloaded: true, model: target.name });
});
