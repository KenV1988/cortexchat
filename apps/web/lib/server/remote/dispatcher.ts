import 'server-only';
import { randomUUID } from 'node:crypto';
import { and, desc, eq, isNull } from 'drizzle-orm';
import { z } from 'zod';
import { decideAccess, NO_AGENT_PERMISSIONS, type AccessAction, type DataKind, type DenyReason, type DevicePrincipal } from '@cortexchat/core';
import { conversations, DeviceStore, LOCAL_OWNER, listConversationMessages, lastActiveMessageId, messages, type Db, type StoredDevice } from '@cortexchat/db';
import { RemoteError, toBase64Url, type Authorized, type DispatchContext } from '@cortexchat/remote';
import { projectAccessInfo, remoteAccessEnabled } from '../access';
import { applyAutomaticTitle, deriveTitle } from '../conversations';
import { getDb } from '../db';
import { getDocumentStore } from '../knowledge';
import { getMemoryStore, getProjectStore } from '../memory';

/**
 * Everything a paired device can ask the PC to do (Phase 8A). It is an
 * allowlist: an operation not named here does not exist for a device, and
 * none of the local HTTP routes is reachable. Each operation validates its
 * arguments, finds the data's project on the PC (never from the request),
 * and asks `decideAccess` with the device as principal — at the start and,
 * for anything streamed, again before every part.
 *
 * Who the device is comes from the key that completed the handshake
 * (`authorizeDeviceKey`). A request cannot name a device, an owner, a
 * permission or a grant: unknown fields are refused.
 */

export interface RemoteAuth extends Authorized {
  device: StoredDevice;
  principal: DevicePrincipal;
}

/** The device's effective rights: a browser (PWA) device never gets confidential projects or agent permissions in this version. */
export function effectivePrincipal(db: Db, device: StoredDevice): DevicePrincipal {
  const lowAssurance = device.clientKind === 'pwa';
  const confidential = lowAssurance ? projectAccessInfo(db, device.grants.map((g) => g.projectId).filter((id): id is string => Boolean(id))) : new Map();
  return {
    kind: 'device',
    deviceId: device.id,
    revokedAt: device.revokedAt,
    expiresAt: device.expiresAt,
    grants: lowAssurance ? device.grants.filter((g) => !(g.projectId && confidential.get(g.projectId)?.confidential)) : device.grants,
    agent: lowAssurance ? NO_AGENT_PERMISSIONS : device.agent,
  };
}

let lastTouch = new Map<string, number>();

/** The device whose static key completed a handshake, if it may be served at all right now. */
export function authorizeDeviceKey(deviceKey: Buffer, now = Date.now()): RemoteAuth | null {
  if (!remoteAccessEnabled()) return null;
  const db = getDb();
  const store = new DeviceStore(db);
  const device = store.findByAgreementKey(toBase64Url(deviceKey));
  if (!device || device.revokedAt != null || (device.expiresAt != null && now >= device.expiresAt)) return null;
  // Last-seen is recorded at most once a minute per device.
  if (now - (lastTouch.get(device.id) ?? 0) > 60_000) {
    lastTouch.set(device.id, now);
    store.touch(device.id);
  }
  return { deviceId: device.id, device, principal: effectivePrincipal(db, device) };
}

/** Tests only. */
export function resetRemoteTouches(): void {
  lastTouch = new Map();
}

// ---------------------------------------------------------------- helpers

const id = z.string().min(1).max(100);
const projectRef = z.union([id, z.null()]);

const ARGS = {
  'session.info': z.object({}).strict().optional(),
  'projects.list': z.object({}).strict().optional(),
  'conversations.list': z.object({ projectId: projectRef }).strict(),
  'conversations.messages': z.object({ conversationId: id }).strict(),
  'chat.send': z
    .object({
      conversationId: id.optional(),
      projectId: projectRef.optional(),
      // Bounded so that one request always fits in one encrypted frame.
      text: z.string().trim().min(1).max(12_000),
    })
    .strict()
    .refine((a) => !(a.conversationId && a.projectId !== undefined), { message: 'conversationId or projectId, not both' }),
  'memory.search': z.object({ projectId: projectRef, query: z.string().trim().min(1).max(500) }).strict(),
  'documents.list': z.object({ projectId: projectRef }).strict(),
  'documents.download': z.object({ documentId: id }).strict(),
  'agent.start': z.object({ conversationId: id, objective: z.string().trim().min(3).max(4000) }).strict(),
  'agent.status': z.object({ taskId: id }).strict(),
} as const;

export type RemoteOperation = keyof typeof ARGS;
export const REMOTE_OPERATIONS = Object.keys(ARGS) as RemoteOperation[];

function parseArgs<K extends RemoteOperation>(op: K, args: unknown): z.infer<(typeof ARGS)[K]> {
  const parsed = ARGS[op].safeParse(args);
  if (!parsed.success) throw new RemoteError('bad_request');
  return parsed.data as z.infer<(typeof ARGS)[K]>;
}

interface Ctx {
  db: Db;
  auth: RemoteAuth;
  signal: AbortSignal;
  emit: (data: unknown) => Promise<void>;
  audit(op: string, projectId: string | null, allowed: boolean, reason?: DenyReason | string): void;
}

/** Fresh device record each time: a grant removed while a stream runs takes effect at its next part. */
function currentPrincipal(ctx: Ctx): DevicePrincipal {
  const device = new DeviceStore(ctx.db).get(ctx.auth.deviceId);
  if (!device) throw new RemoteError('forbidden');
  return effectivePrincipal(ctx.db, device);
}

function decide(ctx: Ctx, op: string, kind: DataKind, action: AccessAction, projectId: string | null, principal: DevicePrincipal = currentPrincipal(ctx)): void {
  const project = projectId ? (projectAccessInfo(ctx.db, [projectId]).get(projectId) ?? null) : null;
  if (projectId && !project) throw new RemoteError('not_found');
  const decision = decideAccess({ principal, action, kind, project, now: Date.now(), remoteAccessEnabled: remoteAccessEnabled() });
  if (!decision.allowed) {
    ctx.audit(op, projectId, false, decision.reason);
    // The same answer whether the data exists in a project the device cannot see or not at all.
    throw new RemoteError(decision.reason === 'no_grant' ? 'not_found' : 'forbidden');
  }
}

function grantFor(principal: DevicePrincipal, projectId: string | null) {
  return principal.grants.find((g) => g.projectId === projectId);
}

function conversationRow(db: Db, conversationId: string) {
  const row = db.select().from(conversations).where(and(eq(conversations.id, conversationId), eq(conversations.ownerId, LOCAL_OWNER))).get();
  // Deleted and temporary conversations do not exist for a device.
  if (!row || row.deletedAt != null || row.temporary) throw new RemoteError('not_found');
  return row;
}

/** Splits long text so that every part fits in one frame, whatever its characters. */
const PART_CHARS = 8_000;
async function emitText(ctx: Ctx, base: Record<string, unknown>, text: string, check: () => void): Promise<void> {
  for (let at = 0; at === 0 || at < text.length; at += PART_CHARS) {
    check();
    await ctx.emit({ ...base, text: text.slice(at, at + PART_CHARS), part: Math.floor(at / PART_CHARS) });
    if (text.length === 0) break;
  }
}

// ---------------------------------------------------------------- operations

type Handler = (ctx: Ctx, args: unknown) => Promise<unknown>;

const HANDLERS: Record<RemoteOperation, Handler> = {
  'session.info': async (ctx, raw) => {
    parseArgs('session.info', raw);
    const principal = currentPrincipal(ctx);
    const names = new Map(getProjectStore().list({ includeArchived: false }).map((p) => [p.id, p.name]));
    return {
      deviceId: ctx.auth.device.id,
      name: ctx.auth.device.name,
      clientKind: ctx.auth.device.clientKind,
      grants: principal.grants
        .filter((g) => g.projectId === null || names.has(g.projectId))
        .map((g) => ({ projectId: g.projectId, projectName: g.projectId ? names.get(g.projectId)!.slice(0, 120) : null, read: g.read, write: g.write, memory: g.memory, documents: g.documents })),
      agent: principal.agent,
    };
  },

  'projects.list': async (ctx, raw) => {
    parseArgs('projects.list', raw);
    const principal = currentPrincipal(ctx);
    const granted = new Set(principal.grants.filter((g) => g.read).map((g) => g.projectId));
    // Only projects the device holds a read grant for; nothing about the others, not even how many there are.
    const projects = getProjectStore()
      .list({ includeArchived: false })
      .filter((p) => granted.has(p.id))
      .map((p) => ({ id: p.id, name: p.name.slice(0, 120), confidential: p.confidential === true }));
    return { general: granted.has(null), projects };
  },

  'conversations.list': async (ctx, raw) => {
    const { projectId } = parseArgs('conversations.list', raw);
    decide(ctx, 'conversations.list', 'conversation', 'read', projectId);
    const rows = ctx.db
      .select({ id: conversations.id, title: conversations.title, updatedAt: conversations.updatedAt })
      .from(conversations)
      .where(and(eq(conversations.ownerId, LOCAL_OWNER), projectId ? eq(conversations.projectId, projectId) : isNull(conversations.projectId), isNull(conversations.deletedAt), eq(conversations.temporary, false)))
      .orderBy(desc(conversations.updatedAt))
      .limit(100)
      .all();
    return { conversations: rows.map((r) => ({ id: r.id, title: r.title.slice(0, 120), updatedAt: r.updatedAt })) };
  },

  'conversations.messages': async (ctx, raw) => {
    const { conversationId } = parseArgs('conversations.messages', raw);
    const row = conversationRow(ctx.db, conversationId);
    decide(ctx, 'conversations.messages', 'conversation', 'read', row.projectId);
    const all = listConversationMessages(ctx.db, conversationId).filter((m) => m.role === 'user' || m.role === 'assistant');
    const recent = all.slice(-200);
    for (const m of recent) {
      await emitText(ctx, { messageId: m.id, role: m.role, createdAt: m.createdAt, status: m.status }, m.content, () => decide(ctx, 'conversations.messages', 'conversation', 'read', row.projectId));
    }
    return { count: recent.length, omitted: all.length - recent.length };
  },

  'chat.send': async (ctx, raw) => {
    const args = parseArgs('chat.send', raw);
    let conversationId = args.conversationId;
    let projectId: string | null;
    if (conversationId) {
      projectId = conversationRow(ctx.db, conversationId).projectId;
    } else {
      projectId = args.projectId ?? null;
      if (projectId && !getProjectStore().get(projectId)) throw new RemoteError('not_found');
    }
    decide(ctx, 'chat.send', 'conversation', 'read', projectId);
    decide(ctx, 'chat.send', 'conversation', 'write', projectId);
    const principal = currentPrincipal(ctx);
    const grant = grantFor(principal, projectId)!;
    const now = Date.now();
    if (!conversationId) {
      conversationId = randomUUID();
      ctx.db.insert(conversations).values({ id: conversationId, title: deriveTitle(args.text), createdAt: now, updatedAt: now, projectId }).run();
    }
    ctx.db.insert(messages).values({ id: randomUUID(), conversationId, role: 'user', content: args.text, createdAt: now, parentId: lastActiveMessageId(ctx.db, conversationId) }).run();
    applyAutomaticTitle(ctx.db, conversationId, args.text);
    ctx.audit('chat.send', projectId, true);

    // The model call stops when the device cancels, disconnects, is revoked or loses the grant.
    const turn = new AbortController();
    const onAbort = () => turn.abort(ctx.signal.reason);
    ctx.signal.addEventListener('abort', onAbort, { once: true });
    const { streamDeviceReply } = await import('../chatOrchestrator');
    const still = () => {
      try {
        decide(ctx, 'chat.send', 'conversation', 'read', projectId);
      } catch (error) {
        turn.abort(error);
        throw error;
      }
    };
    let pending = '';
    let lastFlush = Date.now();
    const flush = async () => {
      if (!pending) return;
      const text = pending;
      pending = '';
      lastFlush = Date.now();
      await emitText(ctx, { type: 'delta' }, text, still);
    };
    let result: Record<string, unknown> = { conversationId, status: 'unknown' };
    try {
      for await (const event of streamDeviceReply(conversationId, turn.signal, {
        access: { principal, remoteAccessEnabled: remoteAccessEnabled() },
        mayChangeMemory: grant.memory && grant.write,
        mayReadDocuments: grant.documents && grant.read,
      })) {
        if (event.type === 'delta') {
          pending += event.text;
          if (pending.length >= 2_000 || Date.now() - lastFlush > 150) await flush();
        } else if (event.type === 'meta') {
          await flush();
          still();
          await ctx.emit({ type: 'meta', model: event.routing.model, local: event.routing.local });
        } else if (event.type === 'done') {
          await flush();
          result = { conversationId, status: event.status, messageId: event.messageId };
        } else if (event.type === 'stopped') {
          await flush();
          result = { conversationId, status: 'partial' };
        } else if (event.type === 'error') {
          await flush();
          result = { conversationId, status: 'error', message: event.message.slice(0, 300) };
        }
      }
    } finally {
      ctx.signal.removeEventListener('abort', onAbort);
    }
    if (turn.signal.aborted) throw turn.signal.reason instanceof RemoteError ? turn.signal.reason : new RemoteError('cancelled');
    return result;
  },

  'memory.search': async (ctx, raw) => {
    const { projectId, query } = parseArgs('memory.search', raw);
    decide(ctx, 'memory.search', 'memory', 'read', projectId);
    const { items } = getMemoryStore().list({ query, projectId, statuses: ['current'], limit: 20 });
    // Sensitive memories are shown at the PC only in this version.
    const shown = items.filter((m) => m.sensitivity !== 'sensitive' && (m.projectId ?? null) === projectId);
    return { items: shown.map((m) => ({ id: m.id, kind: m.kind, content: m.content.slice(0, 2_000), updatedAt: m.updatedAt })) };
  },

  'documents.list': async (ctx, raw) => {
    const { projectId } = parseArgs('documents.list', raw);
    decide(ctx, 'documents.list', 'document', 'read', projectId);
    const store = getDocumentStore();
    const collections = projectId ? store.listCollections({ projectId }) : store.listCollections().filter((c) => !c.projectId);
    const out: Array<{ id: string; filename: string; sizeBytes: number; mime: string; collection: string }> = [];
    for (const c of collections) {
      for (const d of store.listDocuments({ collectionId: c.id, limit: 200 })) {
        if ((d.projectId ?? c.projectId ?? null) !== projectId || d.temporary) continue;
        out.push({ id: d.id, filename: d.filename.slice(0, 200), sizeBytes: d.sizeBytes, mime: d.mime, collection: c.name.slice(0, 120) });
        if (out.length >= 100) break;
      }
    }
    return { documents: out };
  },

  'documents.download': async (ctx, raw) => {
    const { documentId } = parseArgs('documents.download', raw);
    const store = getDocumentStore();
    const doc = store.getDocument(documentId);
    if (!doc || doc.temporary || doc.superseded) throw new RemoteError('not_found');
    const projectId = doc.projectId ?? (doc.collectionId ? (store.getCollection(doc.collectionId)?.projectId ?? null) : null);
    decide(ctx, 'documents.download', 'document', 'read', projectId);
    const bytes = store.readOriginal(documentId);
    if (!bytes) throw new RemoteError('not_found');
    const PART = 30_000;
    for (let at = 0; at < bytes.length; at += PART) {
      // Re-decided before every part: a revoked device or removed grant stops the transfer here.
      decide(ctx, 'documents.download', 'document', 'read', projectId);
      await ctx.emit({ at, data: Buffer.from(bytes.subarray(at, at + PART)).toString('base64') });
    }
    ctx.audit('documents.download', projectId, true);
    return { filename: doc.filename.slice(0, 200), mime: doc.mime, sizeBytes: bytes.length };
  },

  'agent.start': async (ctx, raw) => {
    const { conversationId, objective } = parseArgs('agent.start', raw);
    const row = conversationRow(ctx.db, conversationId);
    decide(ctx, 'agent.start', 'task', 'write', row.projectId);
    const principal = currentPrincipal(ctx);
    if (!Object.values(principal.agent).some(Boolean)) {
      ctx.audit('agent.start', row.projectId, false, 'agent_permission_missing');
      throw new RemoteError('forbidden');
    }
    const { createTask } = await import('../agentApi');
    const task = createTask({ objective, conversationId }, { remoteDeviceId: ctx.auth.deviceId });
    ctx.audit('agent.start', row.projectId, true);
    return { taskId: task.id, state: task.state };
  },

  'agent.status': async (ctx, raw) => {
    const { taskId } = parseArgs('agent.status', raw);
    const { getAgentStore } = await import('../agents');
    const task = getAgentStore().getTask(taskId);
    // A device sees only tasks it started itself.
    if (!task || task.options.remoteDeviceId !== ctx.auth.deviceId) throw new RemoteError('not_found');
    decide(ctx, 'agent.status', 'task', 'read', task.projectId ?? null);
    return { taskId: task.id, state: task.state, error: task.error?.slice(0, 300) ?? null, toolCalls: task.usage.toolCalls, deniedToolCalls: task.usage.deniedToolCalls };
  },
};

/** The single entry point for every device request. */
export async function dispatchRemote(context: DispatchContext<RemoteAuth>): Promise<unknown> {
  const db = getDb();
  const devices = new DeviceStore(db);
  const ctx: Ctx = {
    db,
    auth: context.auth,
    signal: context.signal,
    emit: context.emit,
    audit: (op, projectId, allowed, reason) =>
      devices.audit({ actor: `device:${context.auth.deviceId}`, event: 'remote_request', projectId, allowed, ...(reason ? { reason } : {}), detail: { op } }),
  };
  const handler = (HANDLERS as Record<string, Handler | undefined>)[context.op];
  if (!handler) {
    ctx.audit(context.op.slice(0, 64), null, false, 'unknown_operation');
    throw new RemoteError('unknown_operation');
  }
  return handler(ctx, context.args);
}
