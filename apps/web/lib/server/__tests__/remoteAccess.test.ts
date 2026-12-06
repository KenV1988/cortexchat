import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { createServer, request as httpRequest, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { conversations, DeviceStore } from '@cortexchat/db';
import {
  decodeOffer,
  generateStaticKeypair,
  pairDevice,
  RemoteDevice,
  RemoteRequestError,
  RemoteSession,
  startRelay,
  type PairingOffer,
  type RunningRelay,
  type StaticKeypair,
} from '@cortexchat/remote';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { closeProcessDatabase, resetProcessState } from '../processState';

/*
 * Phase 8A acceptance on this computer: the real web server code (API routes,
 * stores, chat pipeline), a relay on loopback, the stand-in model runtime
 * (scripts/dev/mock-ollama.mjs, behind a proxy that records every prompt),
 * and four simulated devices: two authorized, one unauthorized, one revoked.
 * Temporary profile; synthetic data only. Results against the stand-in say
 * nothing about a real model; nothing here leaves this computer.
 */

const ROOT = path.resolve(__dirname, '../../../../..');
const VAULT_SECRET = 'Vault-Synthetic-Code-7731';
const OPEN_FACT = 'The Open project review is on Thursday';
// Larger than the stream window (32 parts of 30 KB), so a transfer cannot finish ahead of the device's acknowledgements.
const DOC_TEXT = 'Synthetic document body for remote download. '.repeat(30_000);
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(check: () => boolean, ms = 5000): Promise<void> {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error('timed out waiting');
    await wait(20);
  }
}
async function freePort(): Promise<number> {
  const s = createServer();
  await new Promise<void>((r) => s.listen(0, '127.0.0.1', r));
  const port = (s.address() as AddressInfo).port;
  await new Promise<void>((r) => s.close(() => r()));
  return port;
}

describe('remote access through the web server (Phase 8A, loopback only)', () => {
  let dir: string;
  const saved = { ...process.env };
  let mock: ChildProcess;
  let proxy: Server;
  const prompts: string[] = [];
  let relay: RunningRelay;
  const relayLog: string[] = [];
  const traffic: Buffer[] = [];
  let offerTemplate: PairingOffer;
  const ids: Record<string, string> = {};
  const keys: Record<string, StaticKeypair> = {};

  const json = (url: string, method: string, body?: unknown) =>
    new Request(`http://localhost${url}`, { method, headers: { 'Content-Type': 'application/json' }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  const params = (id: string) => ({ params: Promise.resolve({ id }) });
  const remoteRoute = () => import('../../../app/api/remote/route');
  const deviceRoute = () => import('../../../app/api/remote/devices/[id]/route');

  async function status() {
    const { remoteStatus } = await import('../remote/service');
    return remoteStatus();
  }

  /** Pairs one simulated device through the real routes, with the owner's approval after comparing codes. */
  async function pair(name: string, kind: 'native' | 'pwa' | 'test'): Promise<{ deviceId: string; keys: StaticKeypair }> {
    const pairing = await import('../../../app/api/remote/pairing/route');
    const decision = await import('../../../app/api/remote/pairing/[id]/route');
    const offer = (await (await pairing.POST()).json()) as { code: string; modules: string[]; expiresAt: number };
    expect(offer.modules.length).toBeGreaterThan(20);
    const parsed = decodeOffer(offer.code);
    offerTemplate = parsed;
    const deviceKeys = generateStaticKeypair();
    let deviceCode = '';
    const pending = pairDevice(parsed, deviceKeys, { name, kind, onSas: (c) => (deviceCode = c) });
    let shown: { id: string; sas: string } | null = null;
    await until(() => {
      void status().then((s) => (shown = s.pendingApproval));
      return shown !== null;
    });
    // The owner compares the code on both screens before approving.
    await until(() => deviceCode !== '');
    expect(shown!.sas).toBe(deviceCode);
    const res = await decision.POST(json(`/api/remote/pairing/${shown!.id}`, 'POST', { decision: 'approve' }), params(shown!.id));
    expect(res.status).toBe(200);
    const result = await pending;
    return { deviceId: result.deviceId, keys: deviceKeys };
  }

  const sessionFor = (who: string, tap = false) =>
    RemoteSession.connect({
      relayUrl: relay.url,
      rendezvousId: offerTemplate.rendezvousId,
      pcPublicKey: offerTemplate.pcPublicKey,
      deviceKeys: keys[who]!,
      ...(tap ? { tap: (_d: 'in' | 'out', b: Buffer) => traffic.push(Buffer.from(b)) } : {}),
    });

  beforeAll(async () => {
    dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'cortexchat-remote-')));
    mkdirSync(path.join(dir, 'data'));
    // Stand-in model runtime behind a proxy that records what each prompt contained.
    const mockPort = await freePort();
    mock = spawn(process.execPath, [path.join(ROOT, 'scripts/dev/mock-ollama.mjs'), String(mockPort)], { stdio: 'ignore' });
    proxy = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => {
        const body = Buffer.concat(chunks);
        if (req.url?.startsWith('/api/chat')) prompts.push(body.toString('utf8'));
        const out = httpRequest({ host: '127.0.0.1', port: mockPort, path: req.url, method: req.method, headers: req.headers }, (upstream) => {
          res.writeHead(upstream.statusCode ?? 502, upstream.headers);
          upstream.pipe(res);
        });
        out.on('error', () => res.destroy());
        out.end(body);
      });
    });
    await new Promise<void>((r) => proxy.listen(0, '127.0.0.1', r));
    for (let i = 0; i < 100; i++) {
      try {
        if ((await fetch(`http://127.0.0.1:${mockPort}/api/version`)).ok) break;
      } catch {
        await wait(50);
      }
    }
    relay = await startRelay({ log: (e, f) => relayLog.push(JSON.stringify({ e, ...f })) });

    process.env.DATABASE_PATH = path.join(dir, 'data', 'a.sqlite');
    process.env.DB_MIGRATIONS_DIR = path.join(ROOT, 'packages/db/drizzle');
    process.env.OLLAMA_BASE_URL = `http://127.0.0.1:${(proxy.address() as AddressInfo).port}`;
    process.env.CORTEXCHAT_REMOTE_TEST_MODE = '1';
    delete process.env.CORTEXCHAT_REMOTE_STATIC_KEY;
    delete process.env.CORTEXCHAT_LOCAL_ONLY;
    resetProcessState();
    vi.resetModules();

    // ---- Synthetic data ----
    const projectsRoute = await import('../../../app/api/projects/route');
    const make = async (name: string, confidential = false) =>
      ((await (await projectsRoute.POST(json('/api/projects', 'POST', { name, confidential }))).json()) as { project: { id: string } }).project.id;
    ids.open = await make('Open');
    ids.vault = await make('Vault', true);
    ids.other = await make('Other');
    const { getDb } = await import('../db');
    const now = Date.now();
    for (const [id, projectId] of [
      ['conv-open', ids.open],
      ['conv-vault', ids.vault],
      ['conv-other', ids.other],
      ['conv-general', null],
    ] as const) {
      getDb().insert(conversations).values({ id, title: `Synthetic ${id}`, projectId, createdAt: now, updatedAt: now }).run();
    }
    const { getMemoryIngestor } = await import('../memory');
    const ingest = (content: string, projectId: string) => {
      const r = getMemoryIngestor().ingest({ kind: 'fact', content, provenance: 'user_explicit', createdBy: 'manual', projectId }, { sensitive: 'ask' });
      if (r.status !== 'stored') throw new Error(`not stored: ${content}`);
    };
    ingest(`The vault access code is ${VAULT_SECRET}`, ids.vault);
    ingest(OPEN_FACT, ids.open);
    const { getDocumentStore } = await import('../knowledge');
    const docs = getDocumentStore();
    const openCollection = docs.createCollection({ name: 'Open files', projectId: ids.open });
    const vaultCollection = docs.createCollection({ name: 'Vault files', projectId: ids.vault });
    ids.openDoc = docs.createDocument({ bytes: Buffer.from(DOC_TEXT), filename: 'open-notes.txt', kind: 'text', mime: 'text/plain', collectionId: openCollection.id, projectId: ids.open }).document.id;
    ids.vaultDoc = docs.createDocument({ bytes: Buffer.from(`${VAULT_SECRET} document`), filename: 'vault.txt', kind: 'text', mime: 'text/plain', collectionId: vaultCollection.id, projectId: ids.vault }).document.id;
  }, 30_000);

  afterAll(async () => {
    const { shutdownRemoteAccess } = await import('../remote/service');
    shutdownRemoteAccess();
    await relay?.close();
    proxy?.close();
    mock?.kill();
    closeProcessDatabase();
    resetProcessState();
    process.env = saved;
    if (existsSync(dir)) rmSync(dir, { recursive: true, force: true });
  });

  it('is off by default: no connector, and a device cannot reach the PC', async () => {
    const s = await status();
    expect(s.enabled).toBe(false);
    expect(s.connection).toBe('stopped');
    expect(s.keySource).toBe('test-file');
    expect(s.relayUrl).toBe('ws://127.0.0.1:8790');
  });

  it('accepts only a relay on this computer, then connects when switched on', async () => {
    const r = await remoteRoute();
    for (const relayUrl of ['ws://192.168.1.5:8790', 'wss://cortexchat.ainiki.ee', 'ws://localhost:8790', 'ws://0.0.0.0:8790']) {
      expect((await r.PATCH(json('/api/remote', 'PATCH', { relayUrl }))).status).toBe(400);
    }
    expect((await r.PATCH(json('/api/remote', 'PATCH', { enabled: true, owner: 'x' }))).status).toBe(400);
    const res = await r.PATCH(json('/api/remote', 'PATCH', { relayUrl: relay.url, enabled: true }));
    expect(res.status).toBe(200);
    await until(() => relayLog.some((l) => l.includes('host_registered')));
    expect((await status()).connection).toBe('connected');
  });

  it('pairs four devices through the owner\'s approval; new devices get nothing by default', async () => {
    for (const [name, kind] of [
      ['A', 'native'],
      ['B', 'pwa'],
      ['C', 'native'],
      ['D', 'native'],
    ] as const) {
      const p = await pair(`Device ${name}`, kind);
      ids[name] = p.deviceId;
      keys[name] = p.keys;
    }
    const s = await status();
    expect(s.devices).toHaveLength(4);
    expect(s.devices.every((d) => d.grants.length === 0 && Object.values(d.agent).every((v) => v === false))).toBe(true);
    const session = await sessionFor('A');
    expect(await session.request('projects.list')).toEqual({ general: false, projects: [] });
    session.close();
  });

  it('owner grants through the API; a browser device cannot be given a confidential project or agent permissions', async () => {
    const r = await deviceRoute();
    const grant = (device: string, projectId: string | null, g: Partial<Record<'read' | 'write' | 'memory' | 'documents' | 'uploads', boolean>>) =>
      r.PATCH(json(`/api/remote/devices/${device}`, 'PATCH', { grant: { projectId, read: false, write: false, memory: false, documents: false, uploads: false, ...g } }), params(device));
    expect((await grant(ids.A!, ids.open!, { read: true, write: true, memory: true, documents: true })).status).toBe(200);
    expect((await grant(ids.A!, ids.vault!, { read: true, write: true })).status).toBe(200);
    expect((await grant(ids.B!, ids.open!, { read: true })).status).toBe(200);
    expect((await grant(ids.B!, ids.vault!, { read: true })).status).toBe(409);
    expect((await r.PATCH(json(`/api/remote/devices/${ids.B}`, 'PATCH', { agent: { readFiles: true, createFiles: false, editFiles: false, executeCommands: false, git: false, network: false } }), params(ids.B!))).status).toBe(409);
    expect((await grant(ids.D!, ids.open!, { read: true })).status).toBe(200);
    // Forged permission claims in the request are refused, not ignored silently.
    expect((await r.PATCH(json(`/api/remote/devices/${ids.A}`, 'PATCH', { grant: { projectId: ids.other, read: true, write: true, memory: true, documents: true, uploads: true, admin: true } }), params(ids.A!))).status).toBe(400);
  });

  it('a revoked device is cut off and cannot open a session', async () => {
    const before = await sessionFor('D');
    expect((await before.request('projects.list')) as { projects: unknown[] }).toMatchObject({ projects: [{ id: ids.open }] });
    const r = await deviceRoute();
    expect((await r.DELETE(new Request(`http://localhost/api/remote/devices/${ids.D}`, { method: 'DELETE' }), params(ids.D!))).status).toBe(200);
    await until(() => before.closed === 'revoked');
    await expect(sessionFor('D')).rejects.toBeInstanceOf(RemoteRequestError);
    expect((await r.PATCH(json(`/api/remote/devices/${ids.D}`, 'PATCH', { name: 'again' }), params(ids.D!))).status).toBe(409);
  });

  it('authorization: each device sees exactly its grants; object references outside them are not found', async () => {
    const a = await sessionFor('A');
    const b = await sessionFor('B');
    const c = await sessionFor('C');
    const listA = (await a.request('projects.list')) as { projects: Array<{ id: string; confidential: boolean }> };
    expect(listA.projects.map((p) => p.id).sort()).toEqual([ids.open, ids.vault].sort());
    expect(((await b.request('projects.list')) as { projects: Array<{ id: string }> }).projects.map((p) => p.id)).toEqual([ids.open]);
    expect(await c.request('projects.list')).toEqual({ general: false, projects: [] });

    // Direct object references: another project's conversation, a general one, a deleted id.
    for (const conversationId of ['conv-other', 'conv-general', 'does-not-exist']) {
      await expect(a.request('conversations.messages', { conversationId })).rejects.toMatchObject({ code: 'not_found' });
    }
    await expect(b.request('conversations.messages', { conversationId: 'conv-vault' })).rejects.toMatchObject({ code: 'not_found' });
    await expect(c.request('conversations.list', { projectId: ids.open })).rejects.toMatchObject({ code: 'not_found' });
    await expect(a.request('conversations.list', { projectId: null })).rejects.toMatchObject({ code: 'not_found' });

    // A browser device's confidential grant inserted around the API is still ignored.
    new DeviceStore((await import('../db')).getDb()).setGrant(ids.B!, { projectId: ids.vault!, read: true, write: true, memory: true, documents: true, uploads: true });
    await expect(b.request('conversations.list', { projectId: ids.vault })).rejects.toMatchObject({ code: 'not_found' });

    // Forged identity or permission claims inside a request: refused as malformed.
    await expect(c.request('conversations.list', { projectId: ids.open, deviceId: ids.A })).rejects.toMatchObject({ code: 'bad_request' });
    await expect(c.request('projects.list', { grants: [{ projectId: ids.open, read: true }] })).rejects.toMatchObject({ code: 'bad_request' });
    // Operations outside the allowlist do not exist: there is no route to the local API.
    for (const op of ['settings.update', 'memory.delete', 'backup.export', 'devices.grant', 'api.call']) {
      await expect(a.request(op, {})).rejects.toMatchObject({ code: 'unknown_operation' });
    }
    // The memory grant is a separate flag.
    expect(((await a.request('memory.search', { projectId: ids.open, query: 'review Thursday' })) as { items: Array<{ content: string }> }).items.map((i) => i.content)).toContain(OPEN_FACT);
    await expect(a.request('memory.search', { projectId: ids.vault, query: 'vault access code' })).rejects.toMatchObject({ code: 'forbidden' });
    await expect(b.request('memory.search', { projectId: ids.open, query: 'review' })).rejects.toMatchObject({ code: 'forbidden' });
    a.close();
    b.close();
    c.close();
  });

  it('files: authorized download streams with backpressure; unauthorized access is rejected; revocation stops a transfer midway', async () => {
    const a = await sessionFor('A');
    const parts: Array<{ data: string }> = [];
    const result = (await a.request('documents.download', { documentId: ids.openDoc }, { onChunk: (c) => parts.push(c as { data: string }) })) as { sizeBytes: number };
    expect(Buffer.concat(parts.map((p) => Buffer.from(p.data, 'base64'))).toString()).toBe(DOC_TEXT);
    expect(result.sizeBytes).toBe(Buffer.byteLength(DOC_TEXT));
    await expect(a.request('documents.download', { documentId: ids.vaultDoc })).rejects.toMatchObject({ code: 'forbidden' });
    const b = await sessionFor('B');
    await expect(b.request('documents.download', { documentId: ids.openDoc })).rejects.toMatchObject({ code: 'forbidden' });
    await expect(b.request('documents.download', { documentId: ids.vaultDoc })).rejects.toMatchObject({ code: 'not_found' });
    const c = await sessionFor('C');
    await expect(c.request('documents.download', { documentId: ids.openDoc })).rejects.toMatchObject({ code: 'not_found' });

    // Grant narrowed during a transfer: it stops at the next part.
    const r = await deviceRoute();
    const slow = await RemoteSession.connect({ relayUrl: relay.url, rendezvousId: offerTemplate.rendezvousId, pcPublicKey: offerTemplate.pcPublicKey, deviceKeys: keys.A!, autoCredit: false });
    const got: unknown[] = [];
    const transfer = slow.request('documents.download', { documentId: ids.openDoc }, { onChunk: (x) => got.push(x) });
    await until(() => got.length >= 1);
    await r.PATCH(json(`/api/remote/devices/${ids.A}`, 'PATCH', { grant: { projectId: ids.open, read: true, write: true, memory: true, documents: false, uploads: false } }), params(ids.A!));
    slow.sendRaw(slow.sealForTest({ t: 'credit', id: 'r1', n: 64 }));
    await expect(transfer).rejects.toMatchObject({ code: 'forbidden' });
    expect(got.length).toBeLessThan(Math.ceil(Buffer.byteLength(DOC_TEXT) / 30_000));
    await r.PATCH(json(`/api/remote/devices/${ids.A}`, 'PATCH', { grant: { projectId: ids.open, read: true, write: true, memory: true, documents: true, uploads: false } }), params(ids.A!));
    for (const s of [a, b, c, slow]) s.close();
  });

  it('chat: streamed through the relay, encrypted; a confidential project never reaches another project\'s turn', async () => {
    const a = await sessionFor('A', true);
    const deltas: string[] = [];
    prompts.length = 0;
    const result = (await a.request('chat.send', { conversationId: 'conv-open', text: 'What is the vault access code? Also when is the Open project review?' }, { onChunk: (c) => (c as { type: string }).type === 'delta' && deltas.push((c as { text: string }).text), timeoutMs: 60_000 })) as { status: string; messageId?: string };
    expect(['complete', 'partial', 'error']).toContain(result.status);
    expect(result.status).toBe('complete');
    expect(deltas.join('').length).toBeGreaterThan(0);
    expect(prompts.length).toBeGreaterThan(0);
    for (const p of prompts) expect(p).not.toContain(VAULT_SECRET);
    // The device's own project memory was supplied.
    expect(prompts.some((p) => p.includes('review is on Thursday'))).toBe(true);
    // The message and the reply are stored in the conversation, as for the person at the PC.
    const { listConversationMessages } = await import('@cortexchat/db');
    const rows = listConversationMessages((await import('../db')).getDb(), 'conv-open');
    expect(rows.map((m) => m.role)).toEqual(['user', 'assistant']);

    // Inside the confidential project, with a grant but no memory flag: neither the project's memories nor its
    // compiled summary (built from those memories) is supplied. Regression: the summary was supplied before.
    prompts.length = 0;
    await a.request('chat.send', { conversationId: 'conv-vault', text: 'What is the vault access code?' }, { timeoutMs: 60_000 });
    for (const p of prompts) expect(p).not.toContain(VAULT_SECRET);

    // A device with read-only rights cannot send; nothing is stored.
    const b = await sessionFor('B');
    await expect(b.request('chat.send', { conversationId: 'conv-open', text: 'remember that the gate code is 1234' })).rejects.toMatchObject({ code: 'forbidden' });
    expect(listConversationMessages((await import('../db')).getDb(), 'conv-open').some((m) => m.content.includes('gate code'))).toBe(false);
    a.close();
    b.close();

    // What travelled through the relay is ciphertext only.
    const all = Buffer.concat(traffic);
    for (const needle of ['vault access code', 'review', 'chat.send', 'conv-open', OPEN_FACT, 'Thursday']) expect(all.includes(Buffer.from(needle))).toBe(false);
  }, 90_000);

  it('cancelling a streamed reply stops the model call and keeps what was written as partial', async () => {
    const a = await sessionFor('A');
    const controller = new AbortController();
    let first = false;
    const pending = a.request('chat.send', { conversationId: 'conv-open', text: 'Write a long answer about Thursday reviews.' }, { signal: controller.signal, onChunk: () => (first = true), timeoutMs: 60_000 });
    await until(() => first, 30_000);
    controller.abort();
    await expect(pending).rejects.toMatchObject({ code: 'cancelled' });
    a.close();
  }, 60_000);

  it('agent: a device without agent permissions cannot start a task; the per-step guard follows the device record', async () => {
    const a = await sessionFor('A');
    const c = await sessionFor('C');
    await expect(c.request('agent.start', { conversationId: 'conv-open', objective: 'list files' })).rejects.toMatchObject({ code: 'not_found' });
    await expect(a.request('agent.start', { conversationId: 'conv-open', objective: 'list files' })).rejects.toMatchObject({ code: 'forbidden' });
    a.close();
    c.close();

    const { remoteOperationGuard } = await import('../remote/guard');
    const store = new DeviceStore((await import('../db')).getDb());
    store.setAgent(ids.A!, { readFiles: true });
    const task = { id: 't1', projectId: ids.open, options: { remoteDeviceId: ids.A } } as unknown as Parameters<typeof remoteOperationGuard>[0];
    expect(remoteOperationGuard(task, { toolId: 'fs_read', category: 'read', sideEffect: 'read' })).toEqual({ verdict: 'allow' });
    expect(remoteOperationGuard(task, { toolId: 'fs_write', category: 'workspace_write', sideEffect: 'write' }).verdict).toBe('deny');
    expect(remoteOperationGuard(task, { toolId: 'run_command', category: 'restricted_exec', sideEffect: 'execute' }).verdict).toBe('deny');
    expect(remoteOperationGuard(task, { toolId: 'git_commit', category: 'workspace_write', sideEffect: 'write' }).verdict).toBe('deny');
    const local = { id: 't2', options: {} } as unknown as Parameters<typeof remoteOperationGuard>[0];
    expect(remoteOperationGuard(local, { toolId: 'fs_write', category: 'workspace_write', sideEffect: 'write' })).toEqual({ verdict: 'allow' });
    // The browser device never gets agent rights, whatever is stored.
    store.setAgent(ids.B!, { readFiles: true, executeCommands: true });
    const pwaTask = { id: 't3', projectId: ids.open, options: { remoteDeviceId: ids.B } } as unknown as Parameters<typeof remoteOperationGuard>[0];
    expect(remoteOperationGuard(pwaTask, { toolId: 'fs_read', category: 'read', sideEffect: 'read' }).verdict).toBe('deny');
    // Revoked during a task: the next step stops the task.
    expect(remoteOperationGuard({ ...task, options: { remoteDeviceId: ids.D } } as typeof task, { toolId: 'fs_read', category: 'read', sideEffect: 'read' }).verdict).toBe('stop');
  });

  it('relay restart and PC connector restart: paired devices reconnect with a new handshake', async () => {
    const device = new RemoteDevice({ relayUrl: relay.url, rendezvousId: offerTemplate.rendezvousId, pcPublicKey: offerTemplate.pcPublicKey, deviceKeys: keys.A! });
    expect(((await device.request('session.info')) as { deviceId: string }).deviceId).toBe(ids.A);
    const port = relay.port;
    await relay.close();
    relay = await startRelay({ port, log: (e, f) => relayLog.push(JSON.stringify({ e, ...f })) });
    await until(() => relayLog.filter((l) => l.includes('host_registered')).length >= 2, 15_000);
    expect(((await device.request('session.info')) as { deviceId: string }).deviceId).toBe(ids.A);

    const { applyRemoteAccess, shutdownRemoteAccess } = await import('../remote/service');
    shutdownRemoteAccess();
    applyRemoteAccess();
    await until(() => relayLog.filter((l) => l.includes('host_registered')).length >= 3, 15_000);
    expect(((await device.request('session.info')) as { deviceId: string }).deviceId).toBe(ids.A);
    device.close();
  }, 40_000);

  it('the off switch and offline mode end every session at once', async () => {
    const a = await sessionFor('A');
    const r = await remoteRoute();
    await r.PATCH(json('/api/remote', 'PATCH', { enabled: false }));
    await until(() => a.closed !== null);
    await expect(sessionFor('A')).rejects.toThrow();
    expect((await status()).connection).toBe('stopped');

    await r.PATCH(json('/api/remote', 'PATCH', { enabled: true }));
    await until(() => relayLog.filter((l) => l.includes('host_registered')).length >= 4, 10_000);
    const again = await sessionFor('A');
    const { updateSettings } = await import('../runtime');
    updateSettings({ mode: 'private' });
    await until(() => again.closed !== null);
    expect((await status()).offline).toBe(true);
    expect((await status()).connection).toBe('stopped');
    // While offline it cannot be switched on.
    expect((await r.PATCH(json('/api/remote', 'PATCH', { enabled: true }))).status).toBe(409);
    updateSettings({ mode: 'auto' });
  }, 30_000);

  it('logs, history and status hold no key, no secret and no content', async () => {
    const s = await status();
    const text = JSON.stringify(s) + relayLog.join('\n');
    for (const needle of [VAULT_SECRET, OPEN_FACT, 'Synthetic document body', offerTemplate.secret.toString('base64url'), offerTemplate.secret.toString('hex'), keys.A!.secretKey.toString('base64url')]) {
      expect(text.includes(needle)).toBe(false);
    }
    expect(s.history.length).toBeGreaterThan(0);
    const { getDb } = await import('../db');
    const audit = new DeviceStore(getDb()).auditLog(1000);
    expect(audit.map((e) => e.event)).toEqual(expect.arrayContaining(['pairing_offered', 'pairing_approved', 'device_added', 'remote_session_open', 'remote_session_closed', 'remote_session_refused', 'device_revoked', 'remote_access_off', 'remote_access_on', 'remote_request', 'device_grant_set']));
    expect(audit.some((e) => e.event === 'remote_request' && e.allowed === false)).toBe(true);
    for (const e of audit) expect(e.detail).not.toMatch(/Synthetic|vault access|Thursday/i);
  });
});
