import { PublicError, readJson, route } from '../../../lib/server/http';
import { isLocalOnly, isLocalOnlyByEnv } from '../../../lib/server/providers';
import { getHardware, getLimits, getRegistry, getSettings, updateSettings } from '../../../lib/server/runtime';
import { settingsPatchSchema } from '../../../lib/server/settingsSchema';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

async function payload() {
  const settings = getSettings();
  return {
    settings,
    effectiveLimits: getLimits(await getHardware()),
    localOnly: isLocalOnly(),
    localOnlyByEnvironment: isLocalOnlyByEnv(),
  };
}

export const GET = route('api/settings', async (): Promise<Response> => Response.json(await payload()));

/** Partial update. API keys are not settings and cannot be stored here. */
export const PUT = route('api/settings', async (req: Request): Promise<Response> => {
  const patch = await readJson(req, settingsPatchSchema);
  if (patch.defaultModel) {
    const registry = await getRegistry();
    const entry = registry.entries.find((e) => e.key === patch.defaultModel);
    if (!entry) throw new PublicError(`Unknown model "${patch.defaultModel}".`, 400);
    if (entry.hosted && (isLocalOnly() || patch.mode === 'private')) {
      throw new PublicError('A hosted model cannot be the default while local-only mode is on.', 409);
    }
  }
  updateSettings(patch);
  return Response.json(await payload());
});
