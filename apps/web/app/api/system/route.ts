import { getExecutionRouter } from '../../../lib/server/agents';
import { route } from '../../../lib/server/http';
import { knowledgeReport } from '../../../lib/server/knowledge';
import { researchReport } from '../../../lib/server/research';
import { getProviders, isLocalOnly, isLocalOnlyByEnv } from '../../../lib/server/providers';
import { getHardware, getResourceState, getRuntimeSnapshot, getScheduler, getSettings } from '../../../lib/server/runtime';
import { IMAGE_GENERATION_STATUS } from '@cortexchat/core';
import { getImageProvider } from '../../../lib/server/imageGenerationRuntime';
import { memoryPressure } from '@cortexchat/system';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * Hardware, resource limits, runtimes and privacy state. Contains nothing
 * personal: no user name, host name, path or key.
 */
/** Whether a picture can be generated now, and if not, why. Never claims more than the generator answered. */
async function imageGenerationStatus(): Promise<{ configured: boolean; available: boolean; local?: boolean; reason?: string }> {
  const provider = getImageProvider();
  if (!provider) return { configured: false, available: false, reason: IMAGE_GENERATION_STATUS.reason };
  const state = await provider.availability().catch((error: unknown) => ({ available: false as const, reason: error instanceof Error ? error.message : String(error) }));
  return state.available ? { configured: true, available: true, local: provider.local } : { configured: true, available: false, local: provider.local, reason: state.reason };
}

export const GET = route('api/system', async (req: Request): Promise<Response> => {
  const refresh = new URL(req.url).searchParams.get('refresh') === 'true';
  if (refresh) await getHardware(true);
  const snapshot = await getRuntimeSnapshot(refresh);
  const state = await getResourceState(snapshot);
  const settings = getSettings();
  const execution = getExecutionRouter().report();
  const isolation = getExecutionRouter().status();
  const knowledge = await knowledgeReport();
  const research = researchReport();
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
      /** The backend a program runs in when it must be isolated; 'none' when this computer has no such backend. */
      isolation: isolation.active ?? 'none',
      enforcement: {
        workspace: 'Enforced by the app: file tools resolve every path, including through links, and refuse anything outside the approved folder and any password, key or .env file.',
        permissions: 'Enforced by the app, outside the model: changing a file or starting a program needs your approval, bound to the exact operation shown.',
        commands: 'Programs are started directly with an argument list, without a shell, with secret environment variables removed, their own temporary folder and a time limit. Unless a program must be isolated (see isolation), it runs under your account as an ordinary process: that is not a sandbox, and a program you approve can do what you can do.',
        isolation: isolation.summary,
        limits: 'Enforced by the app: each task stops at its number of model calls, tool calls, rounds and working time.',
        concurrency: 'One task works at a time; its model calls wait in the same queue as chat, below a message you send.',
        offline: execution.networkIsolationAvailable
          ? 'In local-only mode a tool that needs the network is refused, and a program is started only inside a network namespace with no network interface (verified at start on this computer). Without that, programs are not started at all in local-only mode.'
          : `In local-only mode a tool that needs the network is refused, and programs are not started at all, because this computer offers no way for the app to cut a program off from the network (${execution.reason}).`,
        untrustedContent: isolation.policy === 'approval_only'
          ? 'After a task has read content from outside (a web page, an imported document, an MCP result), starting a program or anything that sends data out needs a fresh approval; standing grants no longer apply to it. You chose not to require isolation, so such a program runs as an ordinary, not isolated process.'
          : 'After a task has read content from outside (a web page, an imported document, an MCP result), starting a program or anything that sends data out needs a fresh approval, and the program is started only where this computer can isolate it. Where it cannot, the program is refused rather than run unprotected.',
      },
      /** Where programs run and what each place really isolates. Nothing here is a sandbox. */
      execution,
      /** Per-control detail for Settings: what is enforced for an isolated program on this computer, and by what. */
      isolationStatus: isolation,
    },
    /** Documents: counts, the limits enforced while reading files, and local text recognition. No names, paths or text. */
    knowledge: {
      ...knowledge,
      enforcement: {
        types: 'A file is accepted by what its bytes are, not by its name. Programs, scripts and unknown binary data are refused.',
        parsing: `Each file is read in a separate process that exists for that one file, with a time limit of ${Math.round(knowledge.limits.parseTimeoutMs / 1000)} s${knowledge.parseIsolation.memoryLimitEnforced ? `, a memory limit of ${knowledge.limits.parseMemoryMb} MB for its heap and a ceiling on its total memory` : '; NO memory limit applies because the app is running from source without its compiled parsing process'}, its own temporary folder and no access to the app's keys. The process is ended when a limit is reached. It runs under your account: this limits damage from a broken file, it is not a sandbox.`,
        archives: 'Office and OpenDocument files are unpacked in memory only, with limits on entries, total size and compression ratio; paths inside them are never written to disk.',
        macros: 'Macros, scripts, embedded objects and external references inside documents are never run or followed.',
        ocr: knowledge.ocr.available ? 'Text in pictures and scanned pages is recognised on this computer. Nothing is sent to an OCR service.' : 'Text recognition is not available; pictures and scanned pages are stored but not readable.',
        embeddings: 'Document text is embedded by the local embedding model only. Without one, documents are found by keyword search.',
        folders: 'Only folders you approved are read, and never password stores, key files, browser profiles or system folders.',
      },
    },
    /** Internet research: off unless a search service is configured and the task switched internet on; never in local-only mode. */
    research: {
      ...research,
      enforcement: {
        offline: 'In local-only / offline mode internet research is refused before any request is made. This is a rule of the app; it does not cut the computer off from the network.',
        addresses: research.fetch.privateAddresses,
        privacy: 'A search query or address that contains text the task read from your memory, documents or files is not sent without your approval of exactly that text; passwords and keys are never sent.',
        limits: `A research run stops at its limits (${research.limits.research.maxSearches} searches / ${research.limits.research.maxSources} sources; deep research ${research.limits.deep_research.maxSearches} / ${research.limits.deep_research.maxSources}; never more than ${research.limits.ceiling.maxSearches} / ${research.limits.ceiling.maxSources}).`,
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
    /** Picture generation: asked of the configured picture generator now (docs/adr/0004). No control in the interface yet. */
    imageGeneration: await imageGenerationStatus(),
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
