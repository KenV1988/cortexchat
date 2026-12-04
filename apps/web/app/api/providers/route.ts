import { getProviders } from '../../../lib/server/providers';
import { getRegistry } from '../../../lib/server/runtime';

import { route } from '../../../lib/server/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export const GET = route('api/providers', async (req: Request): Promise<Response> => {
  const url = new URL(req.url);
  const discover = url.searchParams.get('discover') === 'true';

  const providers = getProviders();
  // The live registry: installed models included, cloud-backed ones never reported as local.
  const registry = await getRegistry();

  const providerStatus = await Promise.all(
    [...providers.values()].map(async (adapter) => ({
      id: adapter.id,
      configured: adapter.isConfigured(),
      discoveredModels: discover ? await adapter.discoverModels() : undefined,
    })),
  );

  const modelStatus = registry.entries.map((e) => ({
    id: e.model.id,
    provider: e.model.provider,
    tier: e.model.tier,
    local: e.model.local,
    capabilities: e.model.capabilities,
    available: e.available,
    costPerMTokIn: e.model.costPerMTokIn,
    costPerMTokOut: e.model.costPerMTokOut,
  }));

  return Response.json({ providers: providerStatus, models: modelStatus });
});
