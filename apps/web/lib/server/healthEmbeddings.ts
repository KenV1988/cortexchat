import type { EmbeddingResolution } from '@cortexchat/memory';

/**
 * Longest time /api/health waits for the embedding check. The desktop app
 * waits for /api/health before it opens its window, and right after the
 * computer starts the check can hang for up to a minute while Ollama loads
 * the embedding model. Health reports "still checking" instead; the check
 * itself carries on and its result is cached for the next request.
 */
export const HEALTH_EMBEDDING_WAIT_MS = 1500;

/** The `embeddings` line of /api/health, never waiting longer than `waitMs`. */
export async function describeEmbeddings(
  resolve: () => Promise<EmbeddingResolution>,
  options: { waitMs?: number; uptimeSeconds: number; starting: boolean },
): Promise<string> {
  const waitMs = options.waitMs ?? HEALTH_EMBEDDING_WAIT_MS;
  const pending = resolve();
  // Settled later, nothing to report then; a late rejection must not become an unhandled one.
  pending.catch(() => undefined);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<'late'>((done) => {
    timer = setTimeout(() => done('late'), waitMs);
  });
  try {
    const result = await Promise.race([pending, late]);
    if (result === 'late') return `still checking — the app started ${options.uptimeSeconds} s ago; the result is reported on the next request`;
    if (!result.provider && options.starting) return `not found yet — the app started ${options.uptimeSeconds} s ago and checks again every 10 s (${result.reason})`;
    return result.reason;
  } finally {
    clearTimeout(timer);
  }
}
