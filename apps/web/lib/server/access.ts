import { decideAccess, LOCAL_OWNER_PRINCIPAL, type DataKind, type Principal, type ProjectAccessInfo } from '@cortexchat/core';
import { LOCAL_OWNER, projects, type Db } from '@cortexchat/db';
import { and, eq } from 'drizzle-orm';

/*
 * Server wiring of the single access decision (`decideAccess`, core). Every
 * path that reads project data on behalf of a conversation or task asks here
 * — or, for memory, through `MemoryRetriever.accessScope`, which calls the
 * same core function. Nothing in the interface is trusted to hide data: the
 * server decides before anything is read into a prompt or returned.
 *
 * Phase 8A-0: the only principal that exists is the person at this PC.
 * Remote access is not implemented and is off; `remoteAccessEnabled()` is the
 * one place that will say otherwise once Phase 8A builds and verifies it.
 */

/** Whether paired devices may be served at all. Always false in this version: nothing remote is implemented. */
export function remoteAccessEnabled(): boolean {
  return false;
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
 * Whether work done for a conversation in `fromProjectId` may be attached to
 * `toProjectId` (an agent task's project, a moved conversation): never
 * across the boundary of a confidential project, in either direction.
 */
export function mayCrossProjects(db: Db, fromProjectId: string | null | undefined, toProjectId: string | null | undefined): boolean {
  if ((fromProjectId ?? null) === (toProjectId ?? null)) return true;
  return !isConfidentialProject(db, fromProjectId) && !isConfidentialProject(db, toProjectId);
}
