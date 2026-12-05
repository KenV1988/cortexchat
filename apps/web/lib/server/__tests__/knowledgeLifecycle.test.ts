import { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { closeProcessDatabase, resetProcessState } from '../processState';

// What happens to uploaded and generated files when the thing they belong
// to goes away: an attachment nobody sent, a deleted conversation, a
// temporary conversation at the next start. Real SQLite and real files in a
// temporary data directory; no model and no network.
describe('uploaded and generated files: lifecycle', () => {
  let dir: string;
  let dataDir: string;
  const saved = { ...process.env };
  const text = (value: string) => new TextEncoder().encode(value);
  const DAY = 24 * 60 * 60 * 1000;

  beforeAll(() => {
    dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'cortexchat-knowledge-')));
    dataDir = path.join(dir, 'data');
    mkdirSync(dataDir);
    process.env.DATABASE_PATH = path.join(dataDir, 'k.sqlite');
    process.env.DB_MIGRATIONS_DIR = path.resolve(__dirname, '../../../../../packages/db/drizzle');
    process.env.OLLAMA_BASE_URL = 'http://127.0.0.1:9';
    for (const name of ['CORTEXCHAT_LOCAL_ONLY', 'OPENAI_API_KEY', 'ANTHROPIC_API_KEY', 'OPENROUTER_API_KEY']) delete process.env[name];
    resetProcessState();
  });
  afterAll(() => {
    closeProcessDatabase();
    resetProcessState();
    process.env = saved;
    if (existsSync(dir)) rmSync(dir, { recursive: true, force: true });
  });

  async function conversation(temporary = false): Promise<string> {
    const { getDb } = await import('../db');
    const { conversations } = await import('@cortexchat/db');
    const id = randomUUID();
    getDb().insert(conversations).values({ id, title: 'c', createdAt: Date.now(), updatedAt: Date.now(), temporary }).run();
    return id;
  }

  /** Stores a text file and processes it to the end, without the background queue. */
  async function attach(content: string, filename: string, where: { conversationId?: string; collectionId?: string; temporary?: boolean } = {}) {
    const { getDocumentPipeline, getDocumentStore } = await import('../knowledge');
    const { document } = await getDocumentPipeline().ingest({ bytes: text(content), filename, source: where.collectionId ? 'upload' : 'attachment', ...where });
    await getDocumentPipeline().process(document.id);
    return getDocumentStore().getDocument(document.id)!;
  }

  const rows = async (table: string, where = '', ...args: unknown[]) => {
    const { getDocumentStore } = await import('../knowledge');
    return getDocumentStore().sqlite.prepare(`SELECT COUNT(*) AS n FROM ${table} ${where}`).get(...args) as { n: number };
  };
  const fileDir = (id: string) => path.join(dataDir, 'files', 'documents', id);

  it('the data directory is the folder of the database, and files are kept inside it', async () => {
    const { dataDir: resolved } = await import('../knowledge');
    expect(resolved()).toBe(dataDir);
    const doc = await attach('kept inside the data folder', 'inside.txt', { conversationId: await conversation() });
    expect(existsSync(path.join(fileDir(doc.id), 'original'))).toBe(true);
  });

  it('removes an attachment that was uploaded for a message nobody sent, after a day — and nothing else', async () => {
    const { getDocumentStore, purgeAbandonedAttachments } = await import('../knowledge');
    const store = getDocumentStore();
    const bound = await attach('bound to a conversation', 'bound.txt', { conversationId: await conversation() });
    const collection = store.createCollection({ name: 'Library' });
    const inCollection = await attach('in a collection', 'library.txt', { collectionId: collection.id });
    const abandoned = await attach('uploaded and never sent: zebra crossing', 'abandoned.txt');
    expect(abandoned.conversationId).toBeUndefined();
    expect(abandoned.chunkCount).toBeGreaterThan(0);

    // Younger than a day: kept. The user may still be writing the message.
    expect(purgeAbandonedAttachments(abandoned.createdAt + DAY - 1000)).toBe(0);
    expect(store.getDocument(abandoned.id)).toBeDefined();

    expect(purgeAbandonedAttachments(abandoned.createdAt + DAY + 1000)).toBe(1);
    expect(store.getDocument(abandoned.id)).toBeUndefined();
    expect(existsSync(fileDir(abandoned.id))).toBe(false);
    expect((await rows('document_chunks', 'WHERE document_id = ?', abandoned.id)).n).toBe(0);
    const { getDocumentRetriever } = await import('../knowledge');
    expect(getDocumentRetriever().search('zebra crossing', { documentIds: [abandoned.id] }).chunks).toEqual([]);

    // However old, a bound attachment and a collection document are never touched.
    expect(purgeAbandonedAttachments(Date.now() + 400 * DAY)).toBe(0);
    expect(store.getDocument(bound.id)).toBeDefined();
    expect(store.getDocument(inCollection.id)).toBeDefined();
    expect(existsSync(fileDir(bound.id))).toBe(true);
  });

  it('deleting a conversation leaves no attachment, extracted text, index entry, stored source, file or generated file behind', async () => {
    const { getArtifactStore, getDocumentRetriever, getDocumentStore, removeFilesOfConversation } = await import('../knowledge');
    const { getDb } = await import('../db');
    const { messages } = await import('@cortexchat/db');
    const { getTurnDocuments } = await import('../chatOrchestrator');
    const store = getDocumentStore();
    const id = await conversation();
    const other = await conversation();
    const doc = await attach('The quarterly xylophone budget is 4 200 euros.', 'budget.txt', { conversationId: id });
    const survivor = await attach('The quarterly xylophone budget of the other chat.', 'other.txt', { conversationId: other });
    getDb().insert(messages).values([{ id: `${id}-u`, conversationId: id, role: 'user', content: 'q', createdAt: 1 }, { id: `${id}-a`, conversationId: id, role: 'assistant', content: 'r', createdAt: 2 }]).run();
    store.attachToMessage(`${id}-u`, [doc.id]);
    const turn = getTurnDocuments();
    const found = await turn.gather({ conversationId: id, messageId: `${id}-u`, text: 'xylophone budget', hosted: false });
    expect(found.sources.length).toBeGreaterThan(0);
    turn.record(`${id}-a`, found.sources, [1]);
    const artifact = await getArtifactStore().create({ conversationId: id, filename: 'notes.md', format: 'md', spec: { kind: 'text', content: '# Notes\n\nxylophone' } });
    const kept = await getArtifactStore().create({ conversationId: other, filename: 'kept.md', format: 'md', spec: { kind: 'text', content: 'kept' } });
    expect(artifact.status).toBe('ready');
    const artifactDir = path.join(dataDir, 'artifacts', artifact.id);
    expect(existsSync(artifactDir)).toBe(true);

    removeFilesOfConversation(id);

    expect(store.getDocument(doc.id)).toBeUndefined();
    expect(store.listDocuments({ conversationId: id, includeSuperseded: true })).toEqual([]);
    expect(existsSync(fileDir(doc.id))).toBe(false);
    for (const table of ['document_chunks', 'message_sources', 'message_documents']) {
      expect((await rows(table, 'WHERE document_id = ?', doc.id)).n, table).toBe(0);
    }
    expect(getDocumentRetriever().search('xylophone budget', { conversationId: id }).chunks).toEqual([]);
    expect(turn.sourcesOf(`${id}-a`)).toEqual([]);
    expect(getArtifactStore().get(artifact.id)).toBeUndefined();
    expect(getArtifactStore().list({ conversationId: id })).toEqual([]);
    expect(existsSync(artifactDir)).toBe(false);

    // The other conversation is untouched.
    expect(store.getDocument(survivor.id)).toBeDefined();
    expect(getDocumentRetriever().search('xylophone budget', { conversationId: other }).chunks.length).toBeGreaterThan(0);
    expect(getArtifactStore().get(kept.id)?.status).toBe('ready');
  });

  it('a temporary conversation leaves nothing behind when it is deleted completely', async () => {
    const { getArtifactStore, getDocumentStore } = await import('../knowledge');
    const { deleteConversationCompletely } = await import('../jobs');
    const { getDb } = await import('../db');
    const { conversations } = await import('@cortexchat/db');
    const { eq } = await import('drizzle-orm');
    const id = await conversation(true);
    const doc = await attach('temporary marmalade recipe', 'recipe.txt', { conversationId: id, temporary: true });
    const artifact = await getArtifactStore().create({ conversationId: id, temporary: true, filename: 'recipe.txt', format: 'txt', spec: { kind: 'text', content: 'marmalade' } });
    expect(doc.status).toBe('ready');

    deleteConversationCompletely(id);

    expect(getDb().select().from(conversations).where(eq(conversations.id, id)).get()).toBeUndefined();
    expect(getDocumentStore().getDocument(doc.id)).toBeUndefined();
    expect(getArtifactStore().get(artifact.id)).toBeUndefined();
    expect(existsSync(fileDir(doc.id))).toBe(false);
    expect(existsSync(path.join(dataDir, 'artifacts', artifact.id))).toBe(false);
    expect((await rows('document_chunks', 'WHERE document_id = ?', doc.id)).n).toBe(0);
    // Nothing of it is left anywhere in the stored files.
    const left = existsSync(path.join(dataDir, 'files', 'documents')) ? readdirSync(path.join(dataDir, 'files', 'documents')) : [];
    expect(left).not.toContain(doc.id);
  });

  it('deleting a document that is queued or being processed takes it out of the queue', async () => {
    const { deleteDocument, getDocumentPipeline, getDocumentStore, processingState, cancelDocument } = await import('../knowledge');
    const { document } = await getDocumentPipeline().ingest({ bytes: text('never processed'), filename: 'queued.txt', conversationId: await conversation(), source: 'attachment' });
    expect(deleteDocument(document.id)).toBe(true);
    expect(getDocumentStore().getDocument(document.id)).toBeUndefined();
    expect(deleteDocument(document.id)).toBe(false);
    expect(cancelDocument(document.id)).toBe(false);
    expect(processingState().queued).toBe(0);
  });

  it('the report for diagnostics holds counts and capabilities only — no file names, paths or text', async () => {
    const { knowledgeReport } = await import('../knowledge');
    await attach('report secret phrase', 'very-private-name.txt', { conversationId: await conversation() });
    const report = JSON.stringify(await knowledgeReport());
    expect(report).not.toMatch(/very-private-name|secret phrase/);
    expect(report).not.toContain(dataDir);
    expect(report).not.toContain(tmpdir());
  });
});
