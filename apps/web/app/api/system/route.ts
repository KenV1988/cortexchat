import { route } from '../../../lib/server/http';
import { getProviders, isLocalOnly, isLocalOnlyByEnv } from '../../../lib/server/providers';
import { getHardware, getResourceState, getRuntimeSnapshot, getScheduler, getSettings } from '../../../lib/server/runtime';
import { memoryPressure } from '@cortexchat/system';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * Hardware, resource limits, runtimes and privacy state. Contains nothing
 * personal: no user name, host name, path or key.
 */
export const GET = route('api/system', async (req: Request): Promise<Response> => {
  const refresh = new URL(req.url).searchParams.get('refresh') === 'true';
  if (refresh) await getHardware(true);
  const snapshot = await getRuntimeSnapshot(refresh);
  const state = await getResourceState(snapshot);
  const settings = getSettings();
  const hosted = [...getProviders().values()].filter((p) => p.id !== 'ollama' && p.id !== 'llamacpp');

  return Response.json({
    hardware: state.hardware,
    limits: {
      ...state.limits,
      automatic: Object.fromEntries(Object.entries(settings.limits).map(([key, value]) => [key, value === null])),
      /** What each limit really does. Nothing here is claimed beyond what the app enforces. */
      enforcement: {
        reserveRamMb: 'Enforced before loading: a model that would leave less than this free is not loaded. The operating system does not cap the runtime afterwards.',
        gpuReserveMb: 'Enforced before loading, for the video-memory part of the same check.',
        maxThreads: 'Passed to Ollama as num_thread for every call. Other runtimes use their own setting.',
        maxConcurrentInference: 'Enforced by the app: model calls wait in a queue.',
        idleUnloadMinutes: 'Passed to Ollama as keep_alive; Ollama unloads the model after this idle time.',
        maxContextTokens: 'Enforced: local models are never given a larger context window.',
      },
    },
    resources: {
      availableMb: state.availableMb,
      pressure: memoryPressure(state.availableMb, state.hardware.memory.totalMb, state.limits.reserveRamMb),
      modelBudgetRamMb: state.budget.ramBudgetMb,
      modelBudgetVramMb: state.budget.vramBudgetMb,
      loadedRamMb: state.loadedRamMb,
      loadedVramMb: state.loadedVramMb,
      ...(state.freeVramMb !== undefined ? { freeVramMb: state.freeVramMb } : {}),
    },
    scheduler: getScheduler().snapshot(),
    /** Agent tasks: what is and is not enforced. Kept truthful — nothing here is a sandbox. */
    agents: {
      isolation: 'none',
      enforcement: {
        workspace: 'Enforced by the app: file tools resolve every path, including through links, and refuse anything outside the approved folder and any password, key or .env file.',
        permissions: 'Enforced by the app, outside the model: changing a file or starting a program needs your approval, bound to the exact operation shown.',
        commands: 'Programs are started directly with an argument list, without a shell, with secret environment variables removed and a time limit. They run under your account as ordinary processes: this is not a sandbox, and a program you approve can do what you can do.',
        limits: 'Enforced by the app: each task stops at its number of model calls, tool calls, rounds and working time.',
        concurrency: 'One task works at a time; its model calls wait in the same queue as chat, below a message you send.',
        offline: 'In local-only mode a tool that needs the network is refused before it starts. A program that is allowed to start is not network-isolated by the app.',
      },
    },
    runtimes: {
      ollama: {
        reachable: snapshot.ollama.reachable,
        ...(snapshot.ollama.version ? { version: snapshot.ollama.version } : {}),
        installedModels: snapshot.ollama.installed.length,
        loadedModels: snapshot.ollama.loaded.map((m) => m.name),
        ...(snapshot.ollama.invalidReason ? { problem: snapshot.ollama.invalidReason } : {}),
      },
      llamacpp: snapshot.llamacpp ? { configured: true, reachable: snapshot.llamacpp.reachable, models: snapshot.llamacpp.models } : { configured: false },
    },
    privacy: {
      localOnly: isLocalOnly(),
      /** Why hosted models are off, when they are. */
      source: isLocalOnlyByEnv() ? 'environment' : settings.mode === 'private' ? 'private-mode' : null,
      hostedProvidersConfigured: hosted.filter((p) => p.isConfigured()).map((p) => p.id),
    },
    mode: settings.mode,
    setupCompleted: settings.setupCompleted,
  });
});
