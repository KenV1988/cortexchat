import { z } from 'zod';
import { PublicError, readJson, route } from '../../../lib/server/http';
import { PULL_SOURCE, checkRemove } from '../../../lib/server/modelActions';
import { recommendModels } from '../../../lib/server/modelRegistry';
import { getEmbeddingResolution } from '../../../lib/server/memory';
import { getOllamaRuntime, getRegistry, getSettings, invalidateRuntime } from '../../../lib/server/runtime';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Every model the app knows: catalog, installed, hosted — with fit, health and measurements. */
export const GET = route('api/models', async (req: Request): Promise<Response> => {
  const refresh = new URL(req.url).searchParams.get('refresh') === 'true';
  if (refresh) invalidateRuntime();
  const registry = await getRegistry(refresh);
  const settings = getSettings();
  let embeddings = 'unknown';
  try {
    embeddings = (await getEmbeddingResolution()).reason;
  } catch {
    // reported as unknown
  }
  return Response.json({
    models: registry.entries.map((e) => ({
      key: e.key,
      id: e.model.id,
      provider: e.model.provider,
      tier: e.model.tier,
      /** True only when inference runs on this machine. */
      local: e.model.local,
      hosted: e.hosted,
      installed: e.installed,
      available: e.available,
      ...(e.unavailableReason ? { unavailableReason: e.unavailableReason } : {}),
      disabled: e.disabled,
      origin: e.model.origin ?? 'catalog',
      capabilities: e.model.capabilities,
      features: e.model.features ?? [],
      contextWindow: e.model.contextWindow,
      ...(e.model.usableContextWindow ? { usableContextWindow: e.model.usableContextWindow } : {}),
      ...(e.model.maxContextWindow ? { maxContextWindow: e.model.maxContextWindow } : {}),
      ...(e.contextReason ? { contextReason: e.contextReason } : {}),
      ...(settings.modelOverrides[e.key]?.contextWindow ? { contextOverride: settings.modelOverrides[e.key]?.contextWindow } : {}),
      ...(e.model.parametersB !== undefined ? { parametersB: e.model.parametersB } : {}),
      ...(e.model.quantization ? { quantization: e.model.quantization } : {}),
      ...(e.model.sizeBytes ? { sizeBytes: e.model.sizeBytes } : {}),
      ...(e.model.family ? { family: e.model.family } : {}),
      ...(e.model.license ? { license: e.model.license } : {}),
      ...(e.model.source ? { source: e.model.source } : {}),
      ...(e.model.verifiedAt ? { verifiedAt: e.model.verifiedAt } : {}),
      ...(e.model.note ? { note: e.model.note } : {}),
      ...(e.model.suitability ? { suitability: e.model.suitability } : {}),
      costPerMTokIn: e.model.costPerMTokIn,
      costPerMTokOut: e.model.costPerMTokOut,
      ...(e.fit ? { fit: e.fit } : {}),
      /** `basis` says whether the memory figure is measured or estimated. */
      ...(e.footprint ? { footprint: e.footprint } : {}),
      health: e.health,
      ...(e.measured ? { measured: e.measured } : {}),
      ...(e.loaded ? { loaded: e.loaded } : {}),
    })),
    embeddingModels: registry.embeddingModels,
    embeddings,
    recommendations: recommendModels(registry),
    downloadSource: PULL_SOURCE,
    defaultModel: settings.defaultModel,
  });
});

const deleteSchema = z.object({ model: z.string().min(1).max(200), confirm: z.literal(true) }).strict();

/** Removes an installed model from Ollama. Requires `"confirm": true`. */
export const DELETE = route('api/models', async (req: Request): Promise<Response> => {
  const body = await readJson(req, deleteSchema);
  const verdict = checkRemove(body.model, body.confirm, await getRegistry(true));
  if (!verdict.ok || !verdict.name) throw new PublicError(verdict.reason ?? 'The model cannot be removed.', verdict.status ?? 400);
  try {
    await getOllamaRuntime().remove(verdict.name);
  } catch (error) {
    throw new PublicError(`Ollama could not remove ${verdict.name}: ${error instanceof Error ? error.message.slice(0, 300) : 'unknown error'}`, 502);
  } finally {
    invalidateRuntime();
  }
  return Response.json({ removed: verdict.name });
});
