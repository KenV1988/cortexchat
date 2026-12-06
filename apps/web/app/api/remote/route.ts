import { z } from 'zod';
import { DeviceStore } from '@cortexchat/db';
import { getDb } from '../../../lib/server/db';
import { PublicError, readJson, route } from '../../../lib/server/http';
import { isLocalOnly } from '../../../lib/server/privacy';
import { applyRemoteAccess, remoteStatus } from '../../../lib/server/remote/service';
import { updateRemoteAccessSettings } from '../../../lib/server/runtime';
import { LOOPBACK_RELAY_URL } from '../../../lib/server/settingsSchema';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * Remote access (Phase 8A), for the person at this PC: status, paired
 * devices, sessions and history. Never contains a key or a pairing secret.
 * This route is part of the local interface; a paired device cannot reach it.
 */
export const GET = route('api/remote', async (): Promise<Response> => {
  return Response.json(remoteStatus(), { headers: { 'Cache-Control': 'no-store' } });
});

const patchSchema = z
  .object({
    enabled: z.boolean().optional(),
    /** This version accepts a relay on this computer only (ws:// on a loopback address). */
    relayUrl: z.string().regex(LOOPBACK_RELAY_URL, 'Only a relay on this computer (ws://127.0.0.1:<port>) can be used in this version.').optional(),
  })
  .strict();

export const PATCH = route('api/remote', async (req: Request): Promise<Response> => {
  const body = await readJson(req, patchSchema);
  if (body.enabled && isLocalOnly()) throw new PublicError('Offline mode is on: remote access cannot be switched on.', 409);
  const before = remoteStatus();
  if (body.enabled && !before.keySource) throw new PublicError('This installation has no remote-access key yet, so remote access cannot be switched on.', 409);
  updateRemoteAccessSettings({ ...(body.enabled !== undefined ? { enabled: body.enabled } : {}), ...(body.relayUrl ? { relayUrl: body.relayUrl } : {}) });
  // Takes effect now: switching off ends every remote session immediately.
  applyRemoteAccess();
  if (body.enabled !== undefined && body.enabled !== before.enabled) {
    new DeviceStore(getDb()).audit({ actor: 'local', event: body.enabled ? 'remote_access_on' : 'remote_access_off' });
  }
  return Response.json(remoteStatus(), { headers: { 'Cache-Control': 'no-store' } });
});
