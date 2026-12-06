import { randomUUID } from 'node:crypto';
import { and, desc, eq, isNull } from 'drizzle-orm';
import type { Db } from './client.js';
import { accessAudit, deviceGrants, devices, LOCAL_OWNER } from './schema.js';

/**
 * Paired devices, their grants and the local access audit (Phase 8A-0).
 * Structural mirror of core's `DevicePrincipal` / `DeviceGrant` (this package
 * does not depend on core). Remote access is not implemented: nothing in the
 * application creates a device yet; the store exists so the single access
 * decision can be built and tested on the real schema.
 */

export interface StoredDeviceGrant {
  projectId: string | null;
  read: boolean;
  write: boolean;
  memory: boolean;
  documents: boolean;
  uploads: boolean;
}

export interface StoredAgentPermissions {
  readFiles: boolean;
  createFiles: boolean;
  editFiles: boolean;
  executeCommands: boolean;
  git: boolean;
  network: boolean;
}

export type StoredClientKind = 'native' | 'pwa' | 'test';

export interface StoredDevice {
  id: string;
  name: string;
  /** Unknown stored values read as 'pwa', the lowest assurance. */
  clientKind: StoredClientKind;
  /** The device's static public key (X25519, base64url); public, never a secret. */
  agreementKey: string | null;
  createdAt: number;
  lastSeenAt: number | null;
  expiresAt: number | null;
  revokedAt: number | null;
  revokedReason: string | null;
  agent: StoredAgentPermissions;
  grants: StoredDeviceGrant[];
}

export interface AuditEvent {
  actor: string;
  event: string;
  projectId?: string | null;
  allowed?: boolean;
  reason?: string;
  /** Ids and kinds only — never text the user wrote. */
  detail?: Record<string, string | number | boolean | null>;
}

const AGENT_KEYS: Array<keyof StoredAgentPermissions> = ['readFiles', 'createFiles', 'editFiles', 'executeCommands', 'git', 'network'];

function parseAgent(raw: string): StoredAgentPermissions {
  let value: Record<string, unknown> = {};
  try {
    const parsed: unknown = JSON.parse(raw);
    if (parsed && typeof parsed === 'object') value = parsed as Record<string, unknown>;
  } catch {
    // An unreadable value grants nothing.
  }
  return Object.fromEntries(AGENT_KEYS.map((k) => [k, value[k] === true])) as unknown as StoredAgentPermissions;
}

export class DeviceStore {
  constructor(
    private readonly db: Db,
    readonly ownerId: string = LOCAL_OWNER,
    private readonly now: () => number = Date.now,
  ) {}

  create(input: { name: string; expiresAt?: number | null; agent?: Partial<StoredAgentPermissions>; signingKey?: string; agreementKey?: string; credentialId?: string; clientKind?: StoredClientKind }): StoredDevice {
    const id = randomUUID();
    const agent = Object.fromEntries(AGENT_KEYS.map((k) => [k, input.agent?.[k] === true]));
    this.db
      .insert(devices)
      .values({
        id,
        ownerId: this.ownerId,
        name: input.name.slice(0, 120),
        createdAt: this.now(),
        expiresAt: input.expiresAt ?? null,
        agent: JSON.stringify(agent),
        signingKey: input.signingKey ?? null,
        agreementKey: input.agreementKey ?? null,
        credentialId: input.credentialId ?? null,
        clientKind: input.clientKind ?? 'pwa',
      })
      .run();
    this.audit({ actor: 'local', event: 'device_added', detail: { deviceId: id } });
    return this.get(id)!;
  }

  get(id: string): StoredDevice | undefined {
    const row = this.db.select().from(devices).where(and(eq(devices.id, id), eq(devices.ownerId, this.ownerId))).get();
    if (!row) return undefined;
    const grants = this.db.select().from(deviceGrants).where(and(eq(deviceGrants.deviceId, id), eq(deviceGrants.ownerId, this.ownerId))).all();
    return {
      id: row.id,
      name: row.name,
      clientKind: row.clientKind === 'native' || row.clientKind === 'test' ? row.clientKind : 'pwa',
      agreementKey: row.agreementKey,
      createdAt: row.createdAt,
      lastSeenAt: row.lastSeenAt,
      expiresAt: row.expiresAt,
      revokedAt: row.revokedAt,
      revokedReason: row.revokedReason,
      agent: parseAgent(row.agent),
      grants: grants.map((g) => ({ projectId: g.projectId, read: g.canRead, write: g.canWrite, memory: g.memory, documents: g.documents, uploads: g.uploads })),
    };
  }

  /** The device whose static key completed a handshake, if any. */
  findByAgreementKey(agreementKey: string): StoredDevice | undefined {
    const row = this.db.select({ id: devices.id }).from(devices).where(and(eq(devices.agreementKey, agreementKey), eq(devices.ownerId, this.ownerId))).get();
    return row ? this.get(row.id) : undefined;
  }

  /** Records when the device was last served. */
  touch(deviceId: string): void {
    this.db.update(devices).set({ lastSeenAt: this.now() }).where(and(eq(devices.id, deviceId), eq(devices.ownerId, this.ownerId))).run();
  }

  rename(deviceId: string, name: string): void {
    this.db.update(devices).set({ name: name.slice(0, 120) }).where(and(eq(devices.id, deviceId), eq(devices.ownerId, this.ownerId))).run();
    this.audit({ actor: 'local', event: 'device_renamed', detail: { deviceId } });
  }

  /** Replaces the device's agent permissions; anything not given true is off. */
  setAgent(deviceId: string, agent: Partial<StoredAgentPermissions>): void {
    const value = Object.fromEntries(AGENT_KEYS.map((k) => [k, agent[k] === true]));
    this.db.update(devices).set({ agent: JSON.stringify(value) }).where(and(eq(devices.id, deviceId), eq(devices.ownerId, this.ownerId))).run();
    this.audit({ actor: 'local', event: 'device_agent_set', detail: { deviceId, ...value } });
  }

  list(): StoredDevice[] {
    return this.db
      .select({ id: devices.id })
      .from(devices)
      .where(eq(devices.ownerId, this.ownerId))
      .all()
      .map((r) => this.get(r.id)!)
      .filter(Boolean);
  }

  /** Sets (replaces) the device's grant for one project, or for data in no project when `projectId` is null. */
  setGrant(deviceId: string, grant: StoredDeviceGrant): void {
    if (!this.get(deviceId)) throw new Error('device not found');
    this.db.transaction((tx) => {
      tx.delete(deviceGrants)
        .where(and(eq(deviceGrants.deviceId, deviceId), eq(deviceGrants.ownerId, this.ownerId), grant.projectId === null ? isNull(deviceGrants.projectId) : eq(deviceGrants.projectId, grant.projectId)))
        .run();
      tx.insert(deviceGrants)
        .values({ id: randomUUID(), ownerId: this.ownerId, deviceId, projectId: grant.projectId, canRead: grant.read, canWrite: grant.write, memory: grant.memory, documents: grant.documents, uploads: grant.uploads, createdAt: this.now() })
        .run();
    });
    this.audit({ actor: 'local', event: 'device_grant_set', projectId: grant.projectId, detail: { deviceId, read: grant.read, write: grant.write, memory: grant.memory, documents: grant.documents, uploads: grant.uploads } });
  }

  removeGrant(deviceId: string, projectId: string | null): void {
    this.db
      .delete(deviceGrants)
      .where(and(eq(deviceGrants.deviceId, deviceId), eq(deviceGrants.ownerId, this.ownerId), projectId === null ? isNull(deviceGrants.projectId) : eq(deviceGrants.projectId, projectId)))
      .run();
    this.audit({ actor: 'local', event: 'device_grant_removed', projectId, detail: { deviceId } });
  }

  /** Revocation is permanent for this device record; its grants stay as history but no decision ever allows it again. */
  revoke(deviceId: string, reason = 'revoked by the owner'): void {
    this.db
      .update(devices)
      .set({ revokedAt: this.now(), revokedReason: reason.slice(0, 200) })
      .where(and(eq(devices.id, deviceId), eq(devices.ownerId, this.ownerId), isNull(devices.revokedAt)))
      .run();
    this.audit({ actor: 'local', event: 'device_revoked', detail: { deviceId } });
  }

  audit(event: AuditEvent): void {
    this.db
      .insert(accessAudit)
      .values({
        id: randomUUID(),
        ownerId: this.ownerId,
        at: this.now(),
        actor: event.actor,
        event: event.event,
        projectId: event.projectId ?? null,
        allowed: event.allowed ?? null,
        reason: event.reason ?? null,
        detail: JSON.stringify(event.detail ?? {}),
      })
      .run();
  }

  auditLog(limit = 200): Array<{ at: number; actor: string; event: string; projectId: string | null; allowed: boolean | null; reason: string | null; detail: string }> {
    return this.db
      .select({ at: accessAudit.at, actor: accessAudit.actor, event: accessAudit.event, projectId: accessAudit.projectId, allowed: accessAudit.allowed, reason: accessAudit.reason, detail: accessAudit.detail })
      .from(accessAudit)
      .where(eq(accessAudit.ownerId, this.ownerId))
      .orderBy(desc(accessAudit.at))
      .limit(limit)
      .all();
  }
}
