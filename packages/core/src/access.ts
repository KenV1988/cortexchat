/**
 * The one access decision for project data (Phase 8A-0). Pure and
 * synchronous: no database, no network. Every read and write of project data
 * — recall, exact values, message recall, documents, extraction, summaries,
 * agent tasks, and later every remote request — asks `decideAccess`.
 *
 * Two independent checks, both must allow:
 *
 * 1. **Who** asks (the principal). The person at the PC (`local_owner`) may
 *    read and change all of their own data. A paired device (`device`, Phase
 *    8A) gets nothing unless remote access is on, the device is neither
 *    revoked nor expired, and it holds a grant for exactly that project and
 *    kind of data. Default deny.
 * 2. **On whose behalf** data is read (`via`): a conversation or a task.
 *    A confidential project's data reaches only conversations and tasks
 *    inside that project; never a general conversation, never another
 *    project's conversation, whatever the message names. Nothing outside
 *    can be written into a confidential project (no automatic assignment,
 *    no extracted memory).
 */

export type DataKind = 'conversation' | 'memory' | 'summary' | 'document' | 'artifact' | 'task' | 'upload' | 'project';
export type AccessAction = 'read' | 'write';

/** What a device may do with the data of one project (or, with `projectId: null`, with data that belongs to no project). */
export interface DeviceGrant {
  projectId: string | null;
  read: boolean;
  write: boolean;
  memory: boolean;
  documents: boolean;
  uploads: boolean;
}

/** Agent permissions of a device; every one off by default. High-impact operations are approved at the PC only. */
export interface DeviceAgentPermissions {
  readFiles: boolean;
  createFiles: boolean;
  editFiles: boolean;
  executeCommands: boolean;
  git: boolean;
  network: boolean;
}

export const NO_AGENT_PERMISSIONS: DeviceAgentPermissions = Object.freeze({
  readFiles: false,
  createFiles: false,
  editFiles: false,
  executeCommands: false,
  git: false,
  network: false,
});

export interface LocalOwnerPrincipal {
  kind: 'local_owner';
}

export interface DevicePrincipal {
  kind: 'device';
  deviceId: string;
  revokedAt?: number | null;
  expiresAt?: number | null;
  grants: readonly DeviceGrant[];
  agent: DeviceAgentPermissions;
}

export type Principal = LocalOwnerPrincipal | DevicePrincipal;

export const LOCAL_OWNER_PRINCIPAL: LocalOwnerPrincipal = Object.freeze({ kind: 'local_owner' });

/** The facts about a project the decision needs. */
export interface ProjectAccessInfo {
  id: string;
  confidential: boolean;
}

/** The conversation or task on whose behalf data is read or written. */
export interface AccessVia {
  /** Its project; null for a general conversation. */
  projectId: string | null;
}

export interface AccessRequest {
  principal: Principal;
  action: AccessAction;
  kind: DataKind;
  /** The project the data belongs to; null for data that belongs to no project. */
  project: ProjectAccessInfo | null;
  /** Absent: the principal looks at their data directly (a list in the interface, an export). */
  via?: AccessVia;
  now: number;
  /** Whether remote access is switched on at all. While it is off, no device gets anything. */
  remoteAccessEnabled: boolean;
}

export type DenyReason =
  | 'remote_access_disabled'
  | 'device_revoked'
  | 'device_expired'
  | 'no_grant'
  | 'grant_lacks_action'
  | 'grant_lacks_kind'
  | 'confidential_project';

export type AccessDecision = { allowed: true } | { allowed: false; reason: DenyReason };

const ALLOW: AccessDecision = Object.freeze({ allowed: true });
const deny = (reason: DenyReason): AccessDecision => ({ allowed: false, reason });

export function decideAccess(request: AccessRequest): AccessDecision {
  const { principal, project, via } = request;

  // ---- 1. The principal ----
  if (principal.kind === 'device') {
    const decision = decideDevice(principal, request);
    if (!decision.allowed) return decision;
  }

  // ---- 2. The conversation or task the data is read for or written from ----
  if (via && project?.confidential && project.id !== via.projectId) return deny('confidential_project');
  return ALLOW;
}

function decideDevice(device: DevicePrincipal, request: AccessRequest): AccessDecision {
  if (!request.remoteAccessEnabled) return deny('remote_access_disabled');
  if (device.revokedAt != null) return deny('device_revoked');
  if (device.expiresAt != null && request.now >= device.expiresAt) return deny('device_expired');
  const projectId = request.project?.id ?? null;
  // A grant names one project (or "no project"); a confidential project needs its own grant, never a general one.
  const grant = device.grants.find((g) => g.projectId === projectId);
  if (!grant) return deny('no_grant');
  if (request.action === 'read' ? !grant.read : !grant.write) return deny('grant_lacks_action');
  const kindAllowed =
    request.kind === 'memory' || request.kind === 'summary'
      ? grant.memory
      : request.kind === 'document'
        ? grant.documents
        : request.kind === 'upload'
          ? grant.uploads && grant.documents
          : true; // conversations, artifacts, tasks and the project itself follow read/write
  if (!kindAllowed) return deny('grant_lacks_kind');
  return ALLOW;
}

/**
 * The projects whose data must not reach a conversation or task: every
 * confidential project other than its own, and for a device every project it
 * holds no read grant for. Used where a whole query is filtered at once.
 */
export function deniedProjectIds(
  projects: readonly ProjectAccessInfo[],
  context: { principal: Principal; via?: AccessVia; kind: DataKind; now: number; remoteAccessEnabled: boolean },
): Set<string> {
  const denied = new Set<string>();
  for (const project of projects) {
    const decision = decideAccess({ ...context, action: 'read', project });
    if (!decision.allowed) denied.add(project.id);
  }
  return denied;
}

/** Whether data that belongs to no project may be read under this context (a device needs a grant for it). */
export function canReadUnscoped(context: { principal: Principal; via?: AccessVia; kind: DataKind; now: number; remoteAccessEnabled: boolean }): boolean {
  return decideAccess({ ...context, action: 'read', project: null }).allowed;
}

export type AgentOperation = 'read_file' | 'create_file' | 'edit_file' | 'execute_command' | 'git' | 'network';

export type AgentDecision = { allowed: true; desktopApprovalRequired: boolean } | { allowed: false; reason: DenyReason | 'agent_permission_missing' };

/**
 * Whether a principal may start one agent operation — asked again for every
 * tool call when it is executed, not only when the task is created, so a
 * revoked device stops a running task at its next step. The existing
 * permission engine (`packages/agent` `decide`) still classifies the
 * operation and asks for approval; this only narrows who may ask. A device
 * never gets an approval for a high-impact operation: that is given at the PC.
 */
export function decideAgentOperation(
  principal: Principal,
  operation: AgentOperation,
  context: { highImpact: boolean; now: number; remoteAccessEnabled: boolean; project: ProjectAccessInfo | null },
): AgentDecision {
  if (principal.kind === 'local_owner') return { allowed: true, desktopApprovalRequired: false };
  const base = decideDevice(principal, { principal, action: operation === 'read_file' ? 'read' : 'write', kind: 'task', project: context.project, now: context.now, remoteAccessEnabled: context.remoteAccessEnabled });
  if (!base.allowed) return base;
  const needed: Record<AgentOperation, keyof DeviceAgentPermissions> = {
    read_file: 'readFiles',
    create_file: 'createFiles',
    edit_file: 'editFiles',
    execute_command: 'executeCommands',
    git: 'git',
    network: 'network',
  };
  if (!principal.agent[needed[operation]]) return { allowed: false, reason: 'agent_permission_missing' };
  return { allowed: true, desktopApprovalRequired: context.highImpact || operation === 'execute_command' };
}
