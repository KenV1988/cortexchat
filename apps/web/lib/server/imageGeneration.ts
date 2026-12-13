/**
 * One picture generation, with its dependencies passed in so it can be
 * tested without Next, a runtime or a model (docs/adr/0004-image-generation.md).
 * `imageGenerationRuntime.ts` wires the real scheduler, resource guard and
 * provider. Not reachable from any route or control yet.
 *
 * Order, each step able to stop the generation:
 *  1. a provider exists, and a hosted one is refused in local-only mode;
 *  2. the provider says it can run now (else its reason is reported);
 *  3. an inference slot from the scheduler (a picture competes with the chat
 *     model for memory, so it never runs beside another model call);
 *  4. the resource guard: refuse, or unload the chat models first;
 *  5. the provider generates; the result is real bytes or an error — a
 *     stand-in picture never takes the place of a failure.
 */
import {
  normalizeImageSize,
  ProviderError,
  type GeneratedImage,
  type ImageGenerationProvider,
  type ImageGenerationRequest,
} from '@cortexchat/core';

export interface ImageGenerationDeps {
  provider: ImageGenerationProvider | undefined;
  /** `isLocalOnly()`: hosted providers are off. */
  localOnly: () => boolean;
  /** Runs the task in an inference slot; the signal fires when the slot is taken back or the caller cancels. */
  schedule: <T>(task: (signal: AbortSignal) => Promise<T>, signal?: AbortSignal) => Promise<T>;
  /** Resource guard. Throws `out_of_memory` when the picture cannot fit; may unload chat models. */
  prepare: (size: { width: number; height: number }) => Promise<{ notes: string[] }>;
}

export interface ImageGenerationOutcome {
  image: GeneratedImage;
  /** What the guard did or expects, for the details shown to the user. */
  notes: string[];
}

export async function runImageGeneration(request: ImageGenerationRequest, deps: ImageGenerationDeps): Promise<ImageGenerationOutcome> {
  const { provider } = deps;
  if (!provider) throw new ProviderError('image', 'unreachable', 'No picture generator is set up.');
  if (!provider.local && deps.localOnly()) {
    throw new ProviderError(provider.id, 'auth', 'Picture generation through a hosted service is off in local-only mode.');
  }
  const state = await provider.availability();
  if (!state.available) throw new ProviderError(provider.id, 'unreachable', state.reason);

  const size = normalizeImageSize(request.width, request.height);
  return deps.schedule(async (slotSignal) => {
    const signal = request.signal ? AbortSignal.any([slotSignal, request.signal]) : slotSignal;
    const { notes } = await deps.prepare(size);
    signal.throwIfAborted();
    const image = await provider.generate({ ...request, ...size, signal });
    if (image.local !== provider.local) {
      // The result must be labelled by where it was really made.
      throw new ProviderError(provider.id, 'server', 'The picture generator reported a different origin than it is configured for.');
    }
    return { image, notes };
  }, request.signal);
}
