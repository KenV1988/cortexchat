import { decideAccess, LOCAL_OWNER_PRINCIPAL, type DataKind, type Principal, type ProjectAccessInfo } from '@cortexchat/core';
import { DeviceStore, LOCAL_OWNER, projects, type Db } from '@cortexchat/db';
import { getMemoryStore } from './memory';
import { isLocalOnly } from './privacy';
import { getSettings } from './runtime';
import { and, eq } from 'drizzle-orm';

/*
 * Server wiring of the single access decision (`decideAccess`, core). Every
 * path that reads project data on behalf of a conversation or task asks here
 * — or, for memory, through `MemoryRetriever.accessScope`, which calls the
 * same core function. Nothing in the interface is trusted to hide data: the
 * server decides before anything is read into a prompt or returned.
 *
 * Phase 8A: paired devices exist (lib/server/remote). `remoteAccessEnabled()`
 * is the one switch every device decision reads: off unless the owner
 * switched remote access on, and always off in Private Offline mode or with
 * CORTEXCHAT_LOCAL_ONLY.
 */

/** Whether paired devices may be served at all. Off by default; off whenever offline / local-only mode is on; off if settings cannot be read. */
export function remoteAccessEnabled(): boolean {
  try {
    return getSettings().remoteAccess.enabled && !isLocalOnly();
  } catch {
    return false;
  }
}

/** The person using the app on this computer. */
export function localPrincipal(): Principal {
  return LOCAL_OWNER_PRINCIPAL;
}

/** Confidentiality facts for the given project ids (unknown ids are omitted). */
export function projectAccessInfo(db: Db, ids: Iterable<string>): Map<string, ProjectAccessInfo> {
  const wanted = new Set(ids);
  const out = new Map<string, ProjectAccessInfo>();
  if (wanted.size === 0) return out;
  for (const row of db.select({ id: projects.id, confidential: projects.confidential }).from(projects).where(eq(projects.ownerId, LOCAL_OWNER)).all()) {
    if (wanted.has(row.id)) out.set(row.id, { id: row.id, confidential: row.confidential });
  }
  return out;
}

/** Whether a project is marked confidential. */
export function isConfidentialProject(db: Db, projectId: string | null | undefined): boolean {
  if (!projectId) return false;
  const row = db.select({ confidential: projects.confidential }).from(projects).where(and(eq(projects.id, projectId), eq(projects.ownerId, LOCAL_OWNER))).get();
  return row?.confidential === true;
}

/**
 * Whether data of `dataProjectId` may be read into a conversation or task
 * whose project is `viaProjectId` (null: a general conversation).
 */
export function mayReadInto(db: Db, input: { kind: DataKind; dataProjectId: string | null | undefined; viaProjectId: string | null | undefined; principal?: Principal; now?: number }): boolean {
  const info = input.dataProjectId ? (projectAccessInfo(db, [input.dataProjectId]).get(input.dataProjectId) ?? { id: input.dataProjectId, confidential: false }) : null;
  return decideAccess({
    principal: input.principal ?? localPrincipal(),
    action: 'read',
    kind: input.kind,
    project: info,
    via: { projectId: input.viaProjectId ?? null },
    now: input.now ?? Date.now(),
    remoteAccessEnabled: remoteAccessEnabled(),
  }).allowed;
}

/**
 * After the owner moved a conversation between projects. Entering a
 * confidential project takes along what was learned from the conversation
 * (its summary memory and extracted or saved memories), so that it is
 * protected with it. Leaving a confidential project moves nothing out: what
 * was learned stays confidential. Crossings are audited (ids only).
 */
export function followConversationMove(db: Db, conversationId: string, from: string | null | undefined, to: string | null | undefined): void {
  const fromId = from ?? null;
  const toId = to ?? null;
  if (fromId === toId) return;
  const intoConfidential = isConfidentialProject(db, toId);
  const outOfConfidential = isConfidentialProject(db, fromId);
  if (intoConfidential && toId) getMemoryStore().moveConversationMemories(conversationId, fromId, toId);
  if (intoConfidential || outOfConfidential) {
    new DeviceStore(db).audit({ actor: 'local', event: intoConfidential ? 'conversation_into_confidential' : 'conversation_out_of_confidential', projectId: intoConfidential ? toId : fromId, detail: { conversationId } });
  }
}

/**
 * Whether work done for a conversation in `fromProjectId` may be attached to
 * `toProjectId` (an agent task's project, a moved conversation): never
 * across the boundary of a confidential project, in either direction.
 */
export function mayCrossProjects(db: Db, fromProjectId: string | null | undefined, toProjectId: string | null | undefined): boolean {
  if ((fromProjectId ?? null) === (toProjectId ?? null)) return true;
  return !isConfidentialProject(db, fromProjectId) && !isConfidentialProject(db, toProjectId);
}
