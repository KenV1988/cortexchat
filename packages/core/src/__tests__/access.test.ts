import { describe, expect, it } from 'vitest';
import {
  canReadUnscoped,
  decideAccess,
  decideAgentOperation,
  deniedProjectIds,
  LOCAL_OWNER_PRINCIPAL,
  NO_AGENT_PERMISSIONS,
  type AccessRequest,
  type DeviceGrant,
  type DevicePrincipal,
} from '../access.js';

const NOW = 1_800_000_000_000;
const secret = { id: 'p-secret', confidential: true };
const plain = { id: 'p-plain', confidential: false };
const full = (projectId: string | null): DeviceGrant => ({ projectId, read: true, write: true, memory: true, documents: true, uploads: true });
const device = (extra: Partial<DevicePrincipal> = {}): DevicePrincipal => ({ kind: 'device', deviceId: 'd1', grants: [], agent: NO_AGENT_PERMISSIONS, ...extra });
const ask = (extra: Partial<AccessRequest>): ReturnType<typeof decideAccess> =>
  decideAccess({ principal: LOCAL_OWNER_PRINCIPAL, action: 'read', kind: 'memory', project: null, now: NOW, remoteAccessEnabled: false, ...extra });

describe('decideAccess — confidential projects', () => {
  it('the owner looking at their own data directly is always allowed', () => {
    expect(ask({ project: secret })).toEqual({ allowed: true });
    expect(ask({ project: secret, action: 'write' })).toEqual({ allowed: true });
  });

  it('confidential data is read only on behalf of its own project', () => {
    expect(ask({ project: secret, via: { projectId: secret.id } })).toEqual({ allowed: true });
    expect(ask({ project: secret, via: { projectId: null } })).toEqual({ allowed: false, reason: 'confidential_project' });
    expect(ask({ project: secret, via: { projectId: plain.id } })).toEqual({ allowed: false, reason: 'confidential_project' });
    for (const kind of ['conversation', 'memory', 'summary', 'document', 'artifact', 'task', 'upload'] as const) {
      expect(ask({ kind, project: secret, via: { projectId: null } }).allowed).toBe(false);
    }
  });

  it('ordinary projects and general data are unaffected', () => {
    expect(ask({ project: plain, via: { projectId: null } })).toEqual({ allowed: true });
    expect(ask({ project: null, via: { projectId: secret.id } })).toEqual({ allowed: true });
  });

  it('deniedProjectIds lists exactly the confidential projects other than the conversation\'s own', () => {
    const ctx = { principal: LOCAL_OWNER_PRINCIPAL, kind: 'memory' as const, now: NOW, remoteAccessEnabled: false };
    expect([...deniedProjectIds([secret, plain], { ...ctx, via: { projectId: null } })]).toEqual([secret.id]);
    expect([...deniedProjectIds([secret, plain], { ...ctx, via: { projectId: secret.id } })]).toEqual([]);
    expect(canReadUnscoped({ ...ctx, via: { projectId: null } })).toBe(true);
  });
});

describe('decideAccess — devices (default deny)', () => {
  it('no device gets anything while remote access is off, whatever its grants', () => {
    expect(ask({ principal: device({ grants: [full(null), full(plain.id)] }), project: plain })).toEqual({ allowed: false, reason: 'remote_access_disabled' });
  });

  it('a device without a grant for that project is refused', () => {
    expect(ask({ principal: device(), project: plain, remoteAccessEnabled: true })).toEqual({ allowed: false, reason: 'no_grant' });
    expect(ask({ principal: device({ grants: [full(plain.id)] }), project: null, remoteAccessEnabled: true })).toEqual({ allowed: false, reason: 'no_grant' });
  });

  it('a general grant ("no project") does not reach a confidential project', () => {
    expect(ask({ principal: device({ grants: [full(null)] }), project: secret, remoteAccessEnabled: true }).allowed).toBe(false);
  });

  it('revoked and expired devices are refused', () => {
    const grants = [full(plain.id)];
    expect(ask({ principal: device({ grants, revokedAt: NOW - 5 }), project: plain, remoteAccessEnabled: true })).toEqual({ allowed: false, reason: 'device_revoked' });
    expect(ask({ principal: device({ grants, expiresAt: NOW }), project: plain, remoteAccessEnabled: true })).toEqual({ allowed: false, reason: 'device_expired' });
    expect(ask({ principal: device({ grants, expiresAt: NOW + 1 }), project: plain, remoteAccessEnabled: true })).toEqual({ allowed: true });
  });

  it('each grant flag is checked separately', () => {
    const only = (patch: Partial<DeviceGrant>) => device({ grants: [{ ...full(plain.id), ...patch }] });
    const base = { project: plain, remoteAccessEnabled: true };
    expect(ask({ ...base, principal: only({ read: false }) })).toEqual({ allowed: false, reason: 'grant_lacks_action' });
    expect(ask({ ...base, principal: only({ write: false }), action: 'write' })).toEqual({ allowed: false, reason: 'grant_lacks_action' });
    expect(ask({ ...base, principal: only({ memory: false }), kind: 'summary' })).toEqual({ allowed: false, reason: 'grant_lacks_kind' });
    expect(ask({ ...base, principal: only({ documents: false }), kind: 'document' })).toEqual({ allowed: false, reason: 'grant_lacks_kind' });
    expect(ask({ ...base, principal: only({ uploads: false }), kind: 'upload' })).toEqual({ allowed: false, reason: 'grant_lacks_kind' });
    // Uploads need document access as well.
    expect(ask({ ...base, principal: only({ documents: false }), kind: 'upload' })).toEqual({ allowed: false, reason: 'grant_lacks_kind' });
    expect(ask({ ...base, principal: only({ memory: false }), kind: 'conversation' })).toEqual({ allowed: true });
  });

  it('a device with a grant for a confidential project still reads it only on behalf of that project', () => {
    const p = device({ grants: [full(secret.id)] });
    expect(ask({ principal: p, project: secret, remoteAccessEnabled: true, via: { projectId: secret.id } })).toEqual({ allowed: true });
    expect(ask({ principal: p, project: secret, remoteAccessEnabled: true, via: { projectId: null } })).toEqual({ allowed: false, reason: 'confidential_project' });
  });

  it('the owner principal and the empty agent permissions cannot be altered at run time', () => {
    expect(Object.isFrozen(LOCAL_OWNER_PRINCIPAL)).toBe(true);
    expect(Object.isFrozen(NO_AGENT_PERMISSIONS)).toBe(true);
  });
});

describe('decideAgentOperation', () => {
  const ctx = { highImpact: false, now: NOW, remoteAccessEnabled: true, project: plain };

  it('the owner at the PC is unchanged (the existing permission engine still applies)', () => {
    expect(decideAgentOperation(LOCAL_OWNER_PRINCIPAL, 'execute_command', ctx)).toEqual({ allowed: true, desktopApprovalRequired: false });
  });

  it('every agent permission is off for a device by default', () => {
    for (const op of ['read_file', 'create_file', 'edit_file', 'execute_command', 'git', 'network'] as const) {
      expect(decideAgentOperation(device({ grants: [full(plain.id)] }), op, ctx)).toEqual({ allowed: false, reason: 'agent_permission_missing' });
    }
  });

  it('is re-decided per operation: revocation or switching remote access off stops the next step', () => {
    const p = device({ grants: [full(plain.id)], agent: { ...NO_AGENT_PERMISSIONS, readFiles: true } });
    expect(decideAgentOperation(p, 'read_file', ctx).allowed).toBe(true);
    expect(decideAgentOperation({ ...p, revokedAt: NOW - 1 }, 'read_file', ctx)).toEqual({ allowed: false, reason: 'device_revoked' });
    expect(decideAgentOperation(p, 'read_file', { ...ctx, remoteAccessEnabled: false })).toEqual({ allowed: false, reason: 'remote_access_disabled' });
  });

  it('commands and high-impact operations always need approval at the PC', () => {
    const p = device({ grants: [full(plain.id)], agent: { ...NO_AGENT_PERMISSIONS, executeCommands: true, editFiles: true } });
    expect(decideAgentOperation(p, 'execute_command', ctx)).toEqual({ allowed: true, desktopApprovalRequired: true });
    expect(decideAgentOperation(p, 'edit_file', { ...ctx, highImpact: true })).toEqual({ allowed: true, desktopApprovalRequired: true });
    expect(decideAgentOperation(p, 'edit_file', ctx)).toEqual({ allowed: true, desktopApprovalRequired: false });
  });

  it('a device needs a write grant for the project to change anything there', () => {
    const p = device({ grants: [{ ...full(plain.id), write: false }], agent: { ...NO_AGENT_PERMISSIONS, editFiles: true, readFiles: true } });
    expect(decideAgentOperation(p, 'edit_file', ctx)).toEqual({ allowed: false, reason: 'grant_lacks_action' });
    expect(decideAgentOperation(p, 'read_file', ctx).allowed).toBe(true);
  });
});
