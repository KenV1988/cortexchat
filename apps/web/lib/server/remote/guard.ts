import 'server-only';
import { decideAgentOperation, type AgentOperation } from '@cortexchat/core';
import { DeviceStore } from '@cortexchat/db';
import type { AgentTask, GuardedCall, GuardVerdict } from '@cortexchat/agent';
import { projectAccessInfo, remoteAccessEnabled } from '../access';
import { getDb } from '../db';
import { effectivePrincipal } from './dispatcher';

/** Which device agent permission a tool call needs. Anything not clearly a read needs a write-class permission. */
export function agentOperationFor(call: GuardedCall): AgentOperation {
  if (call.sideEffect === 'external') return 'network';
  if (call.toolId.startsWith('git')) return 'git';
  if (call.category === 'restricted_exec' || call.sideEffect === 'execute') return 'execute_command';
  if (call.category === 'read') return 'read_file';
  if (call.category === 'app_write' || call.toolId === 'fs_write' || call.toolId === 'fs_mkdir') return 'create_file';
  return 'edit_file';
}

const LABEL: Record<AgentOperation, string> = {
  read_file: 'read files',
  create_file: 'create files',
  edit_file: 'change files',
  execute_command: 'run programs',
  git: 'use Git',
  network: 'reach the internet',
};

/**
 * The agent runner's per-call check for tasks a paired device started
 * (Phase 8A). Asked before the permission engine and again at execution.
 * The device's current record decides: revoked, expired or remote access
 * off ends the task; a missing permission refuses the call. Approvals for
 * programs and high-impact operations are still given at the PC — the remote
 * protocol has no way to answer one.
 */
export function remoteOperationGuard(task: AgentTask, call: GuardedCall, now = Date.now()): GuardVerdict {
  const deviceId = task.options.remoteDeviceId;
  if (!deviceId) return { verdict: 'allow' };
  const db = getDb();
  const device = new DeviceStore(db).get(deviceId);
  if (!device || !remoteAccessEnabled() || device.revokedAt != null || (device.expiresAt != null && now >= device.expiresAt)) {
    return { verdict: 'stop', reason: 'The paired device that started this task is no longer allowed (revoked, expired, or remote access switched off).' };
  }
  const operation = agentOperationFor(call);
  const project = task.projectId ? (projectAccessInfo(db, [task.projectId]).get(task.projectId) ?? null) : null;
  const decision = decideAgentOperation(effectivePrincipal(db, device), operation, { highImpact: call.category === 'high_impact', now, remoteAccessEnabled: true, project });
  if (decision.allowed) return { verdict: 'allow' };
  if (decision.reason === 'agent_permission_missing') {
    new DeviceStore(db).audit({ actor: `device:${deviceId}`, event: 'remote_agent_denied', projectId: task.projectId ?? null, allowed: false, reason: decision.reason, detail: { taskId: task.id, operation } });
    return { verdict: 'deny', reason: `this paired device has no permission to ${LABEL[operation]}` };
  }
  return { verdict: 'stop', reason: `The paired device that started this task may no longer use this project (${decision.reason}).` };
}
