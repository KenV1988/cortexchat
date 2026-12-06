import 'server-only';
import QRCode from 'qrcode';
import { DeviceStore } from '@cortexchat/db';
import { encodeOffer, PairingRegistry, RemoteHost, toBase64Url, type ClientKind, type HostStatus } from '@cortexchat/remote';
import { getDb } from '../db';
import { isLocalOnly } from '../privacy';
import { processState } from '../processState';
import { getSettings, onPrivacyChange } from '../runtime';
import { PublicError } from '../http';
import { authorizeDeviceKey, dispatchRemote, type RemoteAuth } from './dispatcher';
import { isRemoteTestMode, loadPcIdentity, type KeySource } from './keys';

/**
 * Remote access on this PC (Phase 8A): the connector to the relay, pairing,
 * and the off switch. Off by default. It runs only while all hold:
 *  - the owner switched it on (Settings → Remote access);
 *  - neither Private Offline mode nor CORTEXCHAT_LOCAL_ONLY is on;
 *  - the PC has its remote key (desktop key store, .env, or local test mode).
 * Switching it off, or offline mode coming on, ends every session at once.
 */

interface RemoteState {
  host: RemoteHost<RemoteAuth> | null;
  hostKey: string | null;
  registry: PairingRegistry;
  problem: 'no_key' | 'invalid_key' | null;
  listening: boolean;
}

const state = processState<RemoteState>('remoteAccess', () => ({ host: null, hostKey: null, registry: new PairingRegistry(), problem: null, listening: false }));

/** Connector events worth keeping in the local audit (ids and reasons only). */
const AUDITED: Record<string, string> = {
  session_open: 'remote_session_open',
  session_closed: 'remote_session_closed',
  session_refused: 'remote_session_refused',
  pairing_refused: 'pairing_refused',
  pairing_approved: 'pairing_approved',
  pairing_awaiting_approval: 'pairing_awaiting_approval',
};

function hostLog(event: string, fields?: Record<string, string | number | boolean>): void {
  const name = AUDITED[event];
  if (!name) return;
  const device = typeof fields?.device === 'string' ? fields.device : undefined;
  new DeviceStore(getDb()).audit({
    actor: device ? `device:${device}` : 'remote',
    event: name,
    ...(typeof fields?.reason === 'string' ? { reason: fields.reason } : {}),
    detail: { conn: typeof fields?.conn === 'number' ? fields.conn : null },
  });
}

function stopHost(): void {
  state.registry.cancel();
  if (state.host) {
    state.host.terminateAll('disabled');
    state.host.stop();
  }
  state.host = null;
  state.hostKey = null;
}

/** Brings the connector in line with the settings, the privacy mode and the key. Safe to call at any time. */
export function applyRemoteAccess(): void {
  if (!state.listening) {
    state.listening = true;
    onPrivacyChange(() => applyRemoteAccess());
  }
  const settings = getSettings().remoteAccess;
  if (!settings.enabled || isLocalOnly()) {
    stopHost();
    return;
  }
  const loaded = loadPcIdentity();
  if (!loaded.identity) {
    state.problem = loaded.reason;
    stopHost();
    return;
  }
  state.problem = null;
  const identity = loaded.identity;
  const key = `${settings.relayUrl}|${identity.fingerprint}`;
  if (state.host && state.hostKey === key) return;
  stopHost();
  const host = new RemoteHost<RemoteAuth>({
    relayUrl: settings.relayUrl,
    rendezvousId: identity.rendezvousId,
    keys: identity.keys,
    // Presented to a relay that only admits known PCs (CORTEXCHAT_RELAY_HOST_TOKENS there). Not a secret of the encryption.
    ...(relayHostToken() ? { hostToken: relayHostToken()! } : {}),
    authorize: (deviceKey) => {
      const auth = authorizeDeviceKey(deviceKey);
      // A test client is served only in local test mode, never in production.
      if (auth?.device.clientKind === 'test' && !isRemoteTestMode()) return null;
      return auth;
    },
    dispatch: dispatchRemote,
    pairing: state.registry,
    log: hostLog,
  });
  state.host = host;
  state.hostKey = key;
  host.start();
}

export interface RemoteStatusView {
  enabled: boolean;
  offline: boolean;
  relayUrl: string;
  keySource: KeySource | null;
  keyFingerprint: string | null;
  problem: 'no_key' | 'invalid_key' | null;
  testMode: boolean;
  connection: HostStatus['state'];
  connectionSince: number | null;
  lastError: string | null;
  sessions: Array<{ deviceId: string; deviceName: string; openedAt: number; lastActivityAt: number; inFlight: number }>;
  pairing: { state: string; expiresAt: number } | null;
  pendingApproval: { id: string; name: string; kind: ClientKind; sas: string } | null;
  devices: Array<{
    id: string;
    name: string;
    clientKind: string;
    createdAt: number;
    lastSeenAt: number | null;
    revokedAt: number | null;
    expiresAt: number | null;
    keyFingerprint: string | null;
    agent: Record<string, boolean>;
    grants: Array<{ projectId: string | null; read: boolean; write: boolean; memory: boolean; documents: boolean; uploads: boolean }>;
  }>;
  history: Array<{ at: number; actor: string; event: string; reason: string | null; allowed: boolean | null }>;
}

function relayHostToken(): string | undefined {
  const token = (process.env.CORTEXCHAT_RELAY_HOST_TOKEN ?? '').trim();
  return token.length >= 32 ? token : undefined;
}

export function remoteStatus(): RemoteStatusView {
  const settings = getSettings().remoteAccess;
  const loaded = loadPcIdentity();
  const host = state.host?.status();
  const store = new DeviceStore(getDb());
  const devices = store.list();
  const names = new Map(devices.map((d) => [d.id, d.name]));
  const registryState = state.registry.state();
  const pending = state.registry.pendingApproval();
  return {
    enabled: settings.enabled,
    offline: isLocalOnly(),
    relayUrl: settings.relayUrl,
    keySource: loaded.identity?.source ?? null,
    keyFingerprint: loaded.identity?.fingerprint ?? null,
    problem: loaded.identity ? null : loaded.reason,
    testMode: isRemoteTestMode(),
    connection: host?.state ?? 'stopped',
    connectionSince: host?.since ?? null,
    lastError: host?.lastError ?? null,
    sessions: (host?.sessions ?? []).map((s) => ({ deviceId: s.deviceId, deviceName: names.get(s.deviceId) ?? '', openedAt: s.openedAt, lastActivityAt: s.lastActivityAt, inFlight: s.inFlight })),
    pairing: registryState ? { state: registryState.state, expiresAt: registryState.expiresAt } : null,
    pendingApproval: pending ? { id: pending.id, name: pending.name, kind: pending.kind, sas: pending.sas } : null,
    devices: devices.map((d) => ({
      id: d.id,
      name: d.name,
      clientKind: d.clientKind,
      createdAt: d.createdAt,
      lastSeenAt: d.lastSeenAt,
      revokedAt: d.revokedAt,
      expiresAt: d.expiresAt,
      keyFingerprint: d.agreementKey ? d.agreementKey.slice(0, 8) : null,
      agent: { ...d.agent },
      grants: d.grants,
    })),
    history: store
      .auditLog(400)
      .filter((e) => /^(remote_|pairing_|device_)/.test(e.event))
      .slice(0, 50)
      .map((e) => ({ at: e.at, actor: e.actor, event: e.event, reason: e.reason, allowed: e.allowed })),
  };
}

/** Opens a pairing offer and returns what the QR code shows. The secret is in it: it is shown on this screen only. */
export async function startPairing(): Promise<{ code: string; modules: string[]; expiresAt: number }> {
  const settings = getSettings().remoteAccess;
  const loaded = loadPcIdentity();
  if (!state.host || !loaded.identity) throw new PublicError('Switch remote access on first.', 409);
  const { secret, expiresAt } = state.registry.createOffer();
  const code = encodeOffer({ relayUrl: settings.relayUrl, rendezvousId: loaded.identity.rendezvousId, pcPublicKey: loaded.identity.keys.publicKey, secret, expiresAt });
  secret.fill(0);
  const qr = QRCode.create(code, { errorCorrectionLevel: 'M' });
  const size = qr.modules.size;
  const modules: string[] = [];
  for (let r = 0; r < size; r++) {
    let row = '';
    for (let c = 0; c < size; c++) row += qr.modules.get(r, c) ? '1' : '0';
    modules.push(row);
  }
  new DeviceStore(getDb()).audit({ actor: 'local', event: 'pairing_offered' });
  return { code, modules, expiresAt };
}

export function cancelPairing(): void {
  state.registry.cancel();
}

/** The owner's decision on a device waiting at the pairing step. A new device starts with no grants and no agent permission. */
export function decidePairing(approvalId: string, decision: 'approve' | 'refuse', name?: string): { deviceId: string | null } {
  if (decision === 'refuse') {
    if (!state.registry.refuse(approvalId)) throw new PublicError('There is no such pairing request.', 404);
    new DeviceStore(getDb()).audit({ actor: 'local', event: 'pairing_refused_by_owner' });
    return { deviceId: null };
  }
  const store = new DeviceStore(getDb());
  let created: string | null = null;
  try {
    created = state.registry.approve(approvalId, (a) => {
      if (store.findByAgreementKey(toBase64Url(a.deviceKey))) throw new PublicError('This device is already paired.', 409);
      return store.create({ name: (name?.trim() || a.name).slice(0, 60), agreementKey: toBase64Url(a.deviceKey), clientKind: a.kind }).id;
    });
  } catch (error) {
    state.registry.refuse(approvalId);
    throw error;
  }
  if (!created) throw new PublicError('There is no such pairing request.', 404);
  return { deviceId: created };
}

/** Revokes a device and ends its sessions now. Permanent. */
export function revokeDevice(deviceId: string): void {
  const store = new DeviceStore(getDb());
  if (!store.get(deviceId)) throw new PublicError('device not found', 404);
  store.revoke(deviceId);
  state.host?.terminateDevice(deviceId, 'revoked');
}


/** Tests only: stop everything and forget the state. */
export function shutdownRemoteAccess(): void {
  stopHost();
}
