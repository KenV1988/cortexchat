import { z } from 'zod';
import { PublicError, publicErrorMessage, readJson, route } from '../../../../lib/server/http';
import { PULL_SOURCE, PullProgress, checkPull } from '../../../../lib/server/modelActions';
import { getHardware, getOllamaRuntime, getRegistry, getRuntimeSnapshot, invalidateRuntime } from '../../../../lib/server/runtime';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const bodySchema = z
  .object({
    model: z.string().min(1).max(200),
    confirm: z.literal(true),
    allowUncatalogued: z.boolean().optional(),
    acknowledgeTooLarge: z.boolean().optional(),
  })
  .strict();

/**
 * Downloads a model through the local Ollama, streaming progress as NDJSON.
 * Nothing is downloaded without `"confirm": true`; size, disk space and
 * memory fit are checked first. Closing the request stops the download
 * (Ollama resumes it next time).
 */
export const POST = route('api/models/pull', async (req: Request): Promise<Response> => {
  const body = await readJson(req, bodySchema);
  const [registry, snapshot, hardware] = await Promise.all([getRegistry(true), getRuntimeSnapshot(), getHardware()]);
  const verdict = checkPull(
    {
      model: body.model,
      confirm: body.confirm,
      ...(body.allowUncatalogued !== undefined ? { allowUncatalogued: body.allowUncatalogued } : {}),
      ...(body.acknowledgeTooLarge !== undefined ? { acknowledgeTooLarge: body.acknowledgeTooLarge } : {}),
    },
    { registry, ollamaReachable: snapshot.ollama.reachable, ...(hardware.disk ? { freeDiskMb: hardware.disk.freeMb } : {}) },
  );
  if (!verdict.ok) throw new PublicError(verdict.reason ?? 'The model cannot be downloaded.', verdict.status ?? 400);

  const abort = new AbortController();
  const stop = () => abort.abort();
  if (req.signal.aborted) stop();
  req.signal.addEventListener('abort', stop, { once: true });
  const encoder = new TextEncoder();

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      let open = true;
      const send = (event: unknown) => {
        if (!open) return;
        try {
          controller.enqueue(encoder.encode(JSON.stringify(event) + '\n'));
        } catch {
          open = false;
          stop();
        }
      };
      send({ type: 'start', model: body.model, source: PULL_SOURCE, warnings: verdict.warnings });
      const progress = new PullProgress();
      let lastPercent = -1;
      let lastStatus = '';
      try {
        for await (const event of getOllamaRuntime().pull(body.model, abort.signal)) {
          const overall = progress.update(event);
          // One line per percent or per phase, not one per chunk.
          if (overall.percent !== lastPercent || event.status !== lastStatus) {
            lastPercent = overall.percent;
            lastStatus = event.status;
            send({ type: 'progress', status: event.status, ...overall });
          }
        }
        send({ type: 'done', model: body.model });
      } catch (error) {
        if (abort.signal.aborted) send({ type: 'stopped' });
        else send({ type: 'error', message: error instanceof Error && error.name === 'ProviderError' ? error.message.slice(0, 400) : publicErrorMessage(error, 'api/models/pull') });
      } finally {
        invalidateRuntime();
        req.signal.removeEventListener('abort', stop);
        if (open) {
          try {
            controller.close();
          } catch {
            // already closed
          }
        }
      }
    },
    cancel() {
      stop();
    },
  });

  return new Response(stream, {
    headers: { 'Content-Type': 'application/x-ndjson; charset=utf-8', 'Cache-Control': 'no-store', 'X-Accel-Buffering': 'no' },
  });
});
