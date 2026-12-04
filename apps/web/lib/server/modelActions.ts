import { isOllamaCloudModel, isValidOllamaModelName } from '@cortexchat/providers';
import type { DynamicRegistry, RegistryEntry } from './modelRegistry';

/**
 * Rules for installing and removing models, kept pure so they are tested
 * without a runtime. Models are only ever fetched by the local Ollama from
 * the registry it is configured for (the official library at ollama.com by
 * default); cortexchat itself downloads nothing.
 */

export const PULL_SOURCE = 'the Ollama model library (ollama.com), through your local Ollama';

/** Free space kept on the disk beyond the model itself. */
const DISK_MARGIN_MB = 2048;

export interface PullRequest {
  model: string;
  /** The user saw the size and compatibility information and confirmed. */
  confirm: boolean;
  /** Needed for a model the catalog does not describe (size unknown beforehand). */
  allowUncatalogued?: boolean;
  /** Needed for a model that is not expected to fit this computer's memory. */
  acknowledgeTooLarge?: boolean;
}

export interface PullVerdict {
  ok: boolean;
  status?: number;
  reason?: string;
  entry?: RegistryEntry;
  /** Warnings the user accepted, repeated back in the response. */
  warnings: string[];
}

export function findByName(registry: DynamicRegistry, name: string): RegistryEntry | undefined {
  const bare = name.endsWith(':latest') ? name.slice(0, -':latest'.length) : name;
  return registry.entries.find((e) => e.model.provider === 'ollama' && (e.model.id === name || e.model.id === bare || e.key === name));
}

export function checkPull(
  request: PullRequest,
  context: { registry: DynamicRegistry; ollamaReachable: boolean; freeDiskMb?: number },
): PullVerdict {
  const warnings: string[] = [];
  const refuse = (status: number, reason: string): PullVerdict => ({ ok: false, status, reason, warnings });

  if (!isValidOllamaModelName(request.model)) return refuse(400, `"${request.model.slice(0, 80)}" is not a valid model name.`);
  if (isOllamaCloudModel({ name: request.model })) {
    return refuse(400, 'Cloud-backed models run on someone else’s servers and are not installed from cortexchat.');
  }
  if (!request.confirm) return refuse(400, 'Downloading a model needs your confirmation.');
  if (!context.ollamaReachable) return refuse(503, 'Ollama is not running. Start Ollama, then try again.');

  const entry = findByName(context.registry, request.model);
  if (entry?.installed) return refuse(409, `${request.model} is already installed.`);

  if (!entry) {
    if (!request.allowUncatalogued) {
      return refuse(
        409,
        `${request.model} is not in the cortexchat catalog, so its size and memory needs are not known in advance. Confirm that you want to download it anyway.`,
      );
    }
    warnings.push('Not in the catalog: download size and memory needs are unknown until the download starts.');
    return { ok: true, warnings };
  }

  const sizeMb = entry.model.sizeBytes ? entry.model.sizeBytes / (1024 * 1024) : undefined;
  if (sizeMb !== undefined && context.freeDiskMb !== undefined && context.freeDiskMb < sizeMb + DISK_MARGIN_MB) {
    return refuse(
      507,
      `Not enough disk space: ${request.model} needs about ${(sizeMb / 1024).toFixed(1)} GB plus ${DISK_MARGIN_MB / 1024} GB of headroom, and ${(context.freeDiskMb / 1024).toFixed(1)} GB is free.`,
    );
  }
  if (entry.fit?.fit === 'no') {
    if (!request.acknowledgeTooLarge) {
      return refuse(
        409,
        `${request.model} is not expected to fit this computer's memory (it needs about ${(entry.fit.requiredMb / 1024).toFixed(1)} GB). Confirm that you want to download it anyway.`,
      );
    }
    warnings.push('Not expected to fit this computer’s memory; cortexchat will not load it unless memory is freed.');
  } else if (entry.fit?.fit === 'tight') {
    warnings.push('Close to this computer’s memory limit; it will run with a small context window.');
  }
  return { ok: true, entry, warnings };
}

export function checkRemove(model: string, confirm: boolean, registry: DynamicRegistry): { ok: boolean; status?: number; reason?: string; name?: string } {
  if (!isValidOllamaModelName(model)) return { ok: false, status: 400, reason: 'That is not a valid model name.' };
  if (!confirm) return { ok: false, status: 400, reason: 'Removing a model needs your confirmation.' };
  const entry = findByName(registry, model);
  if (!entry?.installed) return { ok: false, status: 404, reason: `${model} is not installed.` };
  return { ok: true, name: entry.model.id };
}

/** Overall progress of a pull, summed over its layers. */
export class PullProgress {
  private readonly layers = new Map<string, { total: number; completed: number }>();

  update(event: { digest?: string; totalBytes?: number; completedBytes?: number }): { completedBytes: number; totalBytes: number; percent: number } {
    if (event.digest && event.totalBytes) {
      this.layers.set(event.digest, { total: event.totalBytes, completed: Math.min(event.completedBytes ?? 0, event.totalBytes) });
    }
    let total = 0;
    let completed = 0;
    for (const layer of this.layers.values()) {
      total += layer.total;
      completed += layer.completed;
    }
    return { completedBytes: completed, totalBytes: total, percent: total > 0 ? Math.floor((completed / total) * 100) : 0 };
  }
}
