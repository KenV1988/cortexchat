import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { conversations, DeviceStore } from '@cortexchat/db';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { closeProcessDatabase, resetProcessState } from '../processState';

/*
 * The confidential flag through the real API routes and task creation, on a
 * temporary database. No model is involved and nothing reaches the network.
 */
describe('confidential projects through the API', () => {
  let dir: string;
  const saved = { ...process.env };

  beforeAll(() => {
    dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'cortexchat-confapi-')));
    mkdirSync(path.join(dir, 'data'));
    process.env.DATABASE_PATH = path.join(dir, 'data', 'a.sqlite');
    process.env.DB_MIGRATIONS_DIR = path.resolve(__dirname, '../../../../../packages/db/drizzle');
    process.env.OLLAMA_BASE_URL = 'http://127.0.0.1:9';
    delete process.env.CORTEXCHAT_LOCAL_ONLY;
    vi.stubGlobal('fetch', async () => {
      throw new Error('no network in tests');
    });
    resetProcessState();
    vi.resetModules();
  });
  afterAll(() => {
    vi.unstubAllGlobals();
    closeProcessDatabase();
    resetProcessState();
    process.env = saved;
    if (existsSync(dir)) rmSync(dir, { recursive: true, force: true });
  });

  const json = (url: string, method: string, body?: unknown) =>
    new Request(`http://localhost${url}`, { method, headers: { 'Content-Type': 'application/json' }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  const params = (id: string) => ({ params: Promise.resolve({ id }) });

  it('creates, switches and audits the flag; refuses unknown fields', async () => {
    const list = await import('../../../app/api/projects/route');
    const one = await import('../../../app/api/projects/[id]/route');
    const created = await list.POST(json('/api/projects', 'POST', { name: 'Vault', confidential: true }));
    expect(created.status).toBe(201);
    const vault = ((await created.json()) as { project: { id: string; confidential: boolean } }).project;
    expect(vault.confidential).toBe(true);

    const plain = ((await (await list.POST(json('/api/projects', 'POST', { name: 'Open' }))).json()) as { project: { id: string; confidential: boolean } }).project;
    expect(plain.confidential).toBe(false);

    const off = await one.PATCH(json(`/api/projects/${vault.id}`, 'PATCH', { confidential: false }), params(vault.id));
    expect(((await off.json()) as { project: { confidential: boolean } }).project.confidential).toBe(false);
    await one.PATCH(json(`/api/projects/${vault.id}`, 'PATCH', { confidential: true }), params(vault.id));

    // A wrong type is refused, not coerced.
    expect((await one.PATCH(json(`/api/projects/${vault.id}`, 'PATCH', { confidential: 'yes' }), params(vault.id))).status).toBe(400);
    expect((await one.PATCH(json(`/api/projects/${vault.id}`, 'PATCH', { confidental: false }), params(vault.id))).status).toBe(400);

    const { getDb } = await import('../db');
    const events = new DeviceStore(getDb()).auditLog().map((e) => [e.event, e.projectId]);
    expect(events).toEqual([
      ['project_confidential_on', vault.id],
      ['project_confidential_off', vault.id],
    ]);
  });

  it('refuses to delete a confidential project, so its data cannot silently become general', async () => {
    const { getProjectStore } = await import('../memory');
    const one = await import('../../../app/api/projects/[id]/route');
    const vault = getProjectStore().findByName('Vault')!;
    const res = await one.DELETE(new Request(`http://localhost/api/projects/${vault.id}`, { method: 'DELETE' }), params(vault.id));
    expect(res.status).toBe(409);
    expect(getProjectStore().get(vault.id)).toBeDefined();
    const open = getProjectStore().findByName('Open')!;
    expect((await one.DELETE(new Request(`http://localhost/api/projects/${open.id}`, { method: 'DELETE' }), params(open.id))).status).toBe(200);
  });

  it('moving a conversation into a confidential project takes what was learned from it along; moving it out leaves that inside', async () => {
    const { getDb } = await import('../db');
    const { getProjectStore, getMemoryStore, getMemoryIngestor } = await import('../memory');
    const conv = await import('../../../app/api/conversations/[id]/route');
    const vault = getProjectStore().findByName('Vault')!;
    const now = Date.now();
    getDb().insert(conversations).values({ id: 'mover', title: 'm', createdAt: now, updatedAt: now }).run();
    const stored = getMemoryIngestor().ingest({ kind: 'fact', content: 'The Pier 9 gate code is 5521', provenance: 'user_explicit', createdBy: 'manual', conversationId: 'mover' }, { sensitive: 'ask' });
    if (stored.status !== 'stored') throw new Error('not stored');

    expect((await conv.PATCH(json('/api/conversations/mover', 'PATCH', { projectId: vault.id }), params('mover'))).status).toBe(200);
    expect(getMemoryStore().getRecord(stored.record.id)?.projectId).toBe(vault.id);

    expect((await conv.PATCH(json('/api/conversations/mover', 'PATCH', { projectId: null }), params('mover'))).status).toBe(200);
    expect(getMemoryStore().getRecord(stored.record.id)?.projectId).toBe(vault.id);
    const events = new DeviceStore(getDb()).auditLog().map((e) => e.event);
    expect(events).toEqual(expect.arrayContaining(['conversation_into_confidential', 'conversation_out_of_confidential']));
  });

  it('an agent task cannot cross a confidential boundary or read another project\'s confidential collection', async () => {
    const { getDb } = await import('../db');
    const { getProjectStore } = await import('../memory');
    const { getDocumentStore } = await import('../knowledge');
    const { createTask } = await import('../agentApi');
    const { getAgentStore, isTaskActive } = await import('../agents');
    const vault = getProjectStore().findByName('Vault')!;
    const now = Date.now();
    getDb().insert(conversations).values({ id: 'general', title: 'g', createdAt: now, updatedAt: now }).run();
    getDb().insert(conversations).values({ id: 'vaulted', title: 'v', projectId: vault.id, createdAt: now, updatedAt: now }).run();

    expect(() => createTask({ objective: 'summarise', conversationId: 'general', projectId: vault.id })).toThrow(/confidential/);
    const other = getProjectStore().create({ name: 'Elsewhere' });
    expect(() => createTask({ objective: 'summarise', conversationId: 'vaulted', projectId: other.id })).toThrow(/confidential/);

    const secretDocs = getDocumentStore().createCollection({ name: 'Vault docs', projectId: vault.id });
    expect(() => createTask({ objective: 'summarise', collectionIds: [secretDocs.id] })).toThrow(/confidential/);
    expect(() => createTask({ objective: 'summarise', conversationId: 'general', collectionIds: [secretDocs.id] })).toThrow(/confidential/);

    // Inside the project the same task is allowed and gets the project's collection.
    const task = createTask({ objective: 'summarise', conversationId: 'vaulted' });
    expect(task.projectId).toBe(vault.id);
    expect(task.options.collectionIds).toEqual([secretDocs.id]);
    for (let i = 0; i < 200 && (isTaskActive(task.id) || getAgentStore().getTask(task.id)?.state === 'CREATED'); i++) await new Promise((r) => setTimeout(r, 25));
  });
});
