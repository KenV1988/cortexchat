/**
 * One picture generation, with its dependencies passed in so it can be
 * tested without Next, a runtime or a model (docs/adr/0004-image-generation.md).
 * `imageGenerationRuntime.ts` wires the real scheduler, resource guard and
 * provider; the job runs through the durable queue (`jobs.ts`).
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
import type { ArtifactStore } from '@cortexchat/artifacts';
import {
  IMAGE_GENERATION_LIMITS,
  normalizeImageSize,
  ProviderError,
  providerErrorKind,
  type GeneratedImage,
  type ImageGenerationProvider,
  type ImageGenerationRequest,
  type ProviderErrorKind,
} from '@cortexchat/core';
import type { Job } from '@cortexchat/db';
import { z } from 'zod';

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

// ---------------------------------------------------------------------------
// The durable job
// ---------------------------------------------------------------------------

export const JOB_GENERATE_IMAGE = 'generate_image';

/** What a picture job carries. The seed is fixed when the job is queued, so a retry makes the same picture. */
export const imageJobPayloadSchema = z
  .object({
    prompt: z.string().trim().min(1).max(IMAGE_GENERATION_LIMITS.maxPromptChars),
    width: z.number().int().min(IMAGE_GENERATION_LIMITS.minSize).max(IMAGE_GENERATION_LIMITS.maxSize),
    height: z.number().int().min(IMAGE_GENERATION_LIMITS.minSize).max(IMAGE_GENERATION_LIMITS.maxSize),
    seed: z.number().int().min(0).max(2 ** 31 - 1),
    conversationId: z.string().min(1).max(100).optional(),
    projectId: z.string().min(1).max(100).optional(),
    previousId: z.string().uuid().optional(),
  })
  .strict();
export type ImageJobPayload = z.infer<typeof imageJobPayloadSchema>;

export interface ImageJobDeps {
  generate: (request: ImageGenerationRequest) => Promise<ImageGenerationOutcome>;
  store: Pick<ArtifactStore, 'get' | 'storePicture' | 'recordPictureFailure'>;
  /** True when the conversation no longer exists (deleted while the picture waited). */
  conversationGone: (conversationId: string) => boolean;
}

/** Failures a retry cannot fix: recorded at once instead of being tried again. */
const FINAL_KINDS = new Set<ProviderErrorKind>(['bad_request', 'out_of_memory', 'auth', 'model_not_found']);

/**
 * Runs one picture job. The picture is stored under the job's own id, so a
 * crash between storing and finishing the job never makes it twice. A
 * failure the user must see is recorded as a failed picture with its reason;
 * a passing failure (the generator not answering) is thrown, and the queue
 * retries it with backoff, until the last attempt, which is recorded.
 */
export async function runImageJob(job: Pick<Job, 'id' | 'payload' | 'attempts' | 'maxAttempts'>, deps: ImageJobDeps): Promise<void> {
  const parsed = imageJobPayloadSchema.safeParse(job.payload);
  if (!parsed.success) return; // malformed job: nothing recoverable to do
  const payload = parsed.data;
  if (deps.store.get(job.id)) return; // already stored before an interruption
  if (payload.conversationId && deps.conversationGone(payload.conversationId)) return; // deleted stays deleted

  const record = {
    id: job.id,
    prompt: payload.prompt,
    width: payload.width,
    height: payload.height,
    seed: payload.seed,
    ...(payload.conversationId ? { conversationId: payload.conversationId } : {}),
    ...(payload.projectId ? { projectId: payload.projectId } : {}),
    ...(payload.previousId ? { previousId: payload.previousId } : {}),
  };
  let outcome: ImageGenerationOutcome;
  try {
    outcome = await deps.generate({ prompt: payload.prompt, width: payload.width, height: payload.height, seed: payload.seed });
  } catch (error) {
    const kind = providerErrorKind(error);
    const last = job.attempts >= job.maxAttempts;
    if (FINAL_KINDS.has(kind) || last) {
      deps.store.recordPictureFailure(record, error instanceof Error ? error.message : String(error));
      return;
    }
    throw error;
  }
  const { image } = outcome;
  await deps.store.storePicture({
    ...record,
    // What was really produced, which the provider may have rounded.
    width: image.width,
    height: image.height,
    ...(image.seed !== undefined ? { seed: image.seed } : {}),
    bytes: image.bytes,
    model: image.model,
    local: image.local,
  });
}
