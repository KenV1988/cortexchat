import 'server-only';
import { conversations } from '@cortexchat/db';
import { eq } from 'drizzle-orm';
import { getDb } from './db';
import { getImageProvider } from './imageGenerationRuntime';
import { enqueueImageGeneration } from './jobs';
import { createPictureTurnHandler, type PictureTurnHandler } from './pictureTurn';
import { isLocalOnly } from './privacy';

/** The chat hook for pictures, wired to this process's picture generator, job queue and database. */
export function getPictureTurnHandler(): PictureTurnHandler {
  return createPictureTurnHandler({
    async availability() {
      const provider = getImageProvider();
      if (!provider) return undefined;
      if (!provider.local && isLocalOnly()) return { available: false, reason: 'the picture generator is a hosted service, and hosted services are off in local-only mode.' };
      const state = await provider.availability().catch((error: unknown) => ({ available: false as const, reason: error instanceof Error ? error.message : String(error) }));
      return state.available ? { available: true } : { available: false, reason: state.reason };
    },
    temporary: (id) => getDb().select({ temporary: conversations.temporary }).from(conversations).where(eq(conversations.id, id)).get()?.temporary === true,
    projectId: (id) => getDb().select({ projectId: conversations.projectId }).from(conversations).where(eq(conversations.id, id)).get()?.projectId ?? undefined,
    enqueue: (job) => enqueueImageGeneration(job),
  });
}
