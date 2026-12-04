import { providerErrorKind } from '@cortexchat/core';
import { z } from 'zod';
import { PublicError, readJson, route } from '../../../../lib/server/http';
import { getProviderFor } from '../../../../lib/server/providers';
import {
  acquireSlot,
  findEntry,
  getModelStats,
  getOllamaRuntime,
  invalidateRuntime,
  prepareCall,
  recordModelFailure,
  recordModelSuccess,
} from '../../../../lib/server/runtime';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const bodySchema = z.object({ model: z.string().min(1).max(200) }).strict();
const TEST_TIMEOUT_MS = 5 * 60_000;

/**
 * A short real inference with one installed local model: proves it loads
 * and answers on this machine, and measures load time, first-token time and
 * speed. Also clears a failure pause so a fixed model can be used again.
 */
export const POST = route('api/models/test', async (req: Request): Promise<Response> => {
  const body = await readJson(req, bodySchema);
  const entry = await findEntry(body.model);
  if (!entry) throw new PublicError('Unknown model.', 404);
  if (entry.hosted) throw new PublicError('Only models that run on this computer are tested here.', 400);
  if (!entry.installed) throw new PublicError(`${entry.model.id} is not installed.`, 409);

  const model = entry.model;
  getModelStats().resetHealth(entry.key);
  invalidateRuntime();

  const signal = AbortSignal.any([req.signal, AbortSignal.timeout(TEST_TIMEOUT_MS)]);
  const release = await acquireSlot('agent', { signal, modelKey: entry.key, label: 'model test' });
  const startedAt = Date.now();
  try {
    const prepared = await prepareCall(model, 1024);
    let reply = '';
    let ttftMs: number | undefined;
    let usage: { promptTokens: number; completionTokens: number } | undefined;
    let timing: { loadMs?: number; evalMs?: number } | undefined;
    for await (const chunk of getProviderFor(model).chat({
      model: model.id,
      messages: [{ role: 'user', content: 'Reply with exactly one word: OK' }],
      options: {
        signal,
        maxTokens: 48,
        temperature: 0,
        contextWindow: prepared.contextWindow,
        ...(prepared.threads ? { threads: prepared.threads } : {}),
        ...(prepared.keepAliveSeconds !== undefined ? { keepAliveSeconds: prepared.keepAliveSeconds } : {}),
        ...(model.features?.includes('thinking') ? { think: false } : {}),
      },
    })) {
      if (chunk.delta) {
        ttftMs ??= Date.now() - startedAt;
        reply += chunk.delta;
      }
      if (chunk.usage) usage = chunk.usage;
      if (chunk.timing) timing = chunk.timing;
      if (chunk.done) break;
    }
    const totalMs = Date.now() - startedAt;
    const tokensPerSecond =
      usage && usage.completionTokens > 0 && timing?.evalMs ? usage.completionTokens / (timing.evalMs / 1000) : undefined;
    recordModelSuccess(model, {
      ...(tokensPerSecond !== undefined ? { tokensPerSecond } : {}),
      ...(ttftMs !== undefined ? { ttftMs } : {}),
      ...(timing?.loadMs !== undefined ? { loadMs: timing.loadMs } : {}),
    });
    const loaded = (await getOllamaRuntime().loaded()).find((m) => m.name === model.id || m.name === `${model.id}:latest`);
    return Response.json({
      ok: reply.trim().length > 0,
      model: model.id,
      reply: reply.trim().slice(0, 200),
      totalMs,
      ...(ttftMs !== undefined ? { ttftMs } : {}),
      ...(timing?.loadMs !== undefined ? { loadMs: timing.loadMs } : {}),
      ...(tokensPerSecond !== undefined ? { tokensPerSecond: Math.round(tokensPerSecond * 10) / 10 } : {}),
      contextWindow: prepared.contextWindow,
      ...(loaded
        ? {
            memoryMb: Math.round(loaded.sizeBytes / (1024 * 1024)),
            vramMb: Math.round(loaded.sizeVramBytes / (1024 * 1024)),
            placement: loaded.sizeVramBytes <= 0 ? 'cpu' : loaded.sizeVramBytes >= loaded.sizeBytes ? 'gpu' : 'gpu+cpu',
          }
        : {}),
    });
  } catch (error) {
    const kind = recordModelFailure(model, error);
    return Response.json(
      {
        ok: false,
        model: model.id,
        kind: req.signal.aborted ? 'cancelled' : (kind ?? providerErrorKind(error)),
        error: error instanceof Error ? error.message.slice(0, 400) : 'the test failed',
        totalMs: Date.now() - startedAt,
      },
      { status: 200 },
    );
  } finally {
    release();
    invalidateRuntime();
  }
});
