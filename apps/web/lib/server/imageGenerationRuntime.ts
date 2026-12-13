import 'server-only';
import type { ImageGenerationProvider, ImageGenerationRequest } from '@cortexchat/core';
import { createSdCppImageProvider } from '@cortexchat/providers';
import { runImageGeneration, type ImageGenerationOutcome } from './imageGeneration';
import { isLocalOnly } from './privacy';
import { processState } from './processState';
import { getScheduler, prepareImageCall } from './runtime';

const images = processState<{ provider: ImageGenerationProvider | undefined; created: boolean }>('imageGeneration', () => ({
  provider: undefined,
  created: false,
}));

/** Forgets the configured picture generator, so the next call reads the environment again. For tests. */
export function resetImageProviderForTests(): void {
  images.created = false;
  images.provider = undefined;
}

/** The configured picture generator (a local sd-server), or undefined when none is set up. */
export function getImageProvider(): ImageGenerationProvider | undefined {
  if (!images.created) {
    images.created = true;
    images.provider = process.env.CORTEXCHAT_SDSERVER_URL?.trim() ? createSdCppImageProvider(process.env) : undefined;
  }
  return images.provider;
}

/**
 * Generates one picture through the scheduler and the resource guard.
 * Priority `agent`: foreground work that is not interrupted half-way (a
 * restarted picture would cost minutes), but a user's chat reply still ranks
 * above it in the queue. Not reachable from any route yet.
 */
export function generateImage(request: ImageGenerationRequest): Promise<ImageGenerationOutcome> {
  return runImageGeneration(request, {
    provider: getImageProvider(),
    localOnly: isLocalOnly,
    schedule: (task, signal) => getScheduler().run('agent', task, { ...(signal ? { signal } : {}), modelKey: 'sdcpp', label: 'picture' }),
    prepare: async (size) => ({ notes: (await prepareImageCall(size)).notes }),
  });
}
