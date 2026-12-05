import 'server-only';
import {
  createArtifactTurnHandler,
  reviseArtifact,
  type ArtifactTurnHandler,
  type RevisionModelDeps,
  type RevisionOutcome,
} from './artifactRevision';
import { getArtifactStore } from './knowledge';
import { getProviderFor, isLocalOnly } from './providers';
import {
  acquireSlot,
  getModelStats,
  getRouter,
  getSettings,
  invalidateRuntime,
  prepareCall,
  recordModelFailure,
  recordModelSuccess,
} from './runtime';

/*
 * Wires file revision (artifactRevision.ts) to this process's singletons:
 * the artifact store, the router, the provider adapters, the resource guard
 * and the inference scheduler. The same pieces a chat reply uses.
 */

function stallTimeoutMs(): number {
  const configured = Number(process.env.CORTEXCHAT_STALL_TIMEOUT_MS);
  return Number.isFinite(configured) && configured >= 1000 ? configured : 180_000;
}

/** The chat hook: handles a message that asks to change a file generated in its conversation. */
export function getArtifactTurnHandler(): ArtifactTurnHandler {
  return createArtifactTurnHandler(getArtifactStore());
}

async function revisionDeps(): Promise<RevisionModelDeps> {
  const router = await getRouter();
  return {
    route: (messages, options) => router.route(messages, options),
    chat: (model, params) => getProviderFor(model).chat(params),
    prepare: (model, neededTokens, contextOverride) =>
      prepareCall(model, neededTokens, contextOverride),
    tokenScale: (model) => {
      try {
        const ratio = getModelStats().get(`${model.provider}:${model.id}`)?.tokenRatio;
        return ratio ? ratio * 1.05 : 1;
      } catch {
        return 1;
      }
    },
    recordSuccess: (model, measurement) => recordModelSuccess(model, measurement),
    recordFailure: (model, error) => {
      invalidateRuntime();
      return recordModelFailure(model, error);
    },
    stallTimeoutMs: stallTimeoutMs(),
  };
}

/**
 * Revises a stored file outside a chat (the Files page): waits for an
 * inference slot like a chat reply, then runs the revision. Hosted models
 * follow the same rules as in chat: never in local-only or Private mode.
 */
export async function reviseStoredArtifact(
  artifactId: string,
  instruction: string,
  signal?: AbortSignal,
): Promise<RevisionOutcome> {
  const settings = getSettings();
  const release = await acquireSlot('user', {
    ...(signal ? { signal } : {}),
    label: 'file revision',
  });
  try {
    const run = reviseArtifact(await revisionDeps(), getArtifactStore(), {
      artifactId,
      instruction,
      localOnly: isLocalOnly() || settings.mode === 'private',
      mode: settings.mode,
      ...(settings.defaultModel ? { explicitModel: settings.defaultModel } : {}),
      ...(signal ? { signal } : {}),
    });
    for (;;) {
      const step = await run.next();
      if (step.done) return step.value;
    }
  } finally {
    release();
  }
}
