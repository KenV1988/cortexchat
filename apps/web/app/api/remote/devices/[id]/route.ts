import { z } from 'zod';
import { DeviceStore } from '@cortexchat/db';
import { getDb } from '../../../../../lib/server/db';
import { PublicError, readJson, route } from '../../../../../lib/server/http';
import { getProjectStore } from '../../../../../lib/server/memory';
import { revokeDevice } from '../../../../../lib/server/remote/service';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

interface RouteContext {
  params: Promise<{ id: string }>;
}

const grantSchema = z
  .object({
    projectId: z.union([z.string().min(1).max(100), z.null()]),
    read: z.boolean(),
    write: z.boolean(),
    memory: z.boolean(),
    documents: z.boolean(),
    uploads: z.boolean(),
  })
  .strict();

const agentSchema = z
  .object({ readFiles: z.boolean(), createFiles: z.boolean(), editFiles: z.boolean(), executeCommands: z.boolean(), git: z.boolean(), network: z.boolean() })
  .strict();

const patchSchema = z
  .object({
    name: z.string().trim().min(1).max(60).optional(),
    /** Replaces the grant for one project (or for data in no project). All false removes it. */
    grant: grantSchema.optional(),
    agent: agentSchema.optional(),
  })
  .strict();

/** Changes a device's name or permissions. A narrowed permission applies to the device's very next request or stream part. */
export const PATCH = route('api/remote/devices/[id]', async (req: Request, context: RouteContext): Promise<Response> => {
  const { id } = await context.params;
  const body = await readJson(req, patchSchema);
  const store = new DeviceStore(getDb());
  const device = store.get(id);
  if (!device) throw new PublicError('device not found', 404);
  if (device.revokedAt != null) throw new PublicError('A revoked device cannot be changed; pair the device again.', 409);
  if (body.grant) {
    const { projectId } = body.grant;
    if (projectId) {
      const project = getProjectStore().get(projectId);
      if (!project) throw new PublicError('project not found', 404);
      // A browser (PWA) device never gets a confidential project in this version (docs/PHASE8-PROTOCOL.md).
      if (project.confidential && device.clientKind === 'pwa' && body.grant.read) throw new PublicError('A browser device cannot be given a confidential project.', 409);
    }
    const any = body.grant.read || body.grant.write || body.grant.memory || body.grant.documents || body.grant.uploads;
    if (any) store.setGrant(id, body.grant);
    else store.removeGrant(id, projectId);
  }
  if (body.agent) {
    if (device.clientKind === 'pwa' && Object.values(body.agent).some(Boolean)) throw new PublicError('A browser device cannot be given agent permissions.', 409);
    store.setAgent(id, body.agent);
  }
  if (body.name) store.rename(id, body.name);
  return Response.json({ device: store.get(id) });
});

/** Revokes the device: permanent, and its sessions end now. The record stays as history. */
export const DELETE = route('api/remote/devices/[id]', async (_req: Request, context: RouteContext): Promise<Response> => {
  const { id } = await context.params;
  revokeDevice(id);
  return Response.json({ ok: true });
});
