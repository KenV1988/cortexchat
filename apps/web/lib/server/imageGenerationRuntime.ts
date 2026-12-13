import 'server-only';
import type { ImageGenerationProvider, ImageGenerationRequest } from '@cortexchat/core';
import { mkdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { createManagedSdServer, createSdCppImageProvider, resolveManagedSdServer, type ManagedSdServer } from '@cortexchat/providers';
import { runImageGeneration, type ImageGenerationOutcome } from './imageGeneration';
import { dataDir } from './knowledge';
import { isLocalOnly } from './privacy';
import { processState } from './processState';
import { getScheduler, prepareImageCall } from './runtime';

type Prepare = (size: { width: number; height: number }) => Promise<{ notes: string[] }>;

const images = processState<{
  provider: ImageGenerationProvider | undefined;
  created: boolean;
  managed: ManagedSdServer | undefined;
  weightsBytes: number | undefined;
  prepareOverride: Prepare | undefined;
}>('imageGeneration', () => ({ provider: undefined, created: false, managed: undefined, weightsBytes: undefined, prepareOverride: undefined }));

/**
 * For tests of the route and job wiring only: replaces the memory check,
 * which otherwise reads this computer's free memory at that moment. The
 * check itself is tested on its own (packages/system imageFit, runtime).
 */
export function setImagePrepareForTests(prepare: Prepare | undefined): void {
  images.prepareOverride = prepare;
}

/** Forgets the configured picture generator, so the next call reads the environment again. For tests. */
export function resetImageProviderForTests(): void {
  void images.managed?.stop();
  images.created = false;
  images.provider = undefined;
  images.managed = undefined;
  images.weightsBytes = undefined;
}

/**
 * The configured picture generator, or undefined when none is set up:
 * - `CORTEXCHAT_SDSERVER_URL`: an sd-server the user runs themselves;
 * - otherwise `CORTEXCHAT_SDSERVER_EXE` + `CORTEXCHAT_SDSERVER_MODEL`: an
 *   sd-server this app starts when a picture is asked for and stops when idle.
 */
export function getImageProvider(): ImageGenerationProvider | undefined {
  if (!images.created) {
    images.created = true;
    if (process.env.CORTEXCHAT_SDSERVER_URL?.trim()) {
      images.provider = createSdCppImageProvider(process.env);
    } else {
      const config = resolveManagedSdServer(process.env);
      if (config.configured) {
        const folder = dataDir();
        mkdirSync(folder, { recursive: true });
        images.managed = createManagedSdServer(config, { stateFile: path.join(folder, 'sd-server.json') });
        images.provider = images.managed;
        try {
          images.weightsBytes = config.model ? statSync(config.model).size : undefined;
        } catch {
          images.weightsBytes = undefined;
        }
      }
    }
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
    prepare: async (size) => images.prepareOverride ? images.prepareOverride(size) : ({ notes: (await prepareImageCall({ ...size, ...(images.weightsBytes ? { weightsBytes: images.weightsBytes } : {}) })).notes }),
  });
}
