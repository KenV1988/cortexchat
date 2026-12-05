import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { conversations, createDb, messageSources, messages, projects } from '@cortexchat/db';
import { DEFAULT_LIMITS, DocumentPipeline, DocumentRetriever, DocumentStore, type StoredDocument } from '@cortexchat/documents';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { TurnDocumentSource } from '../documentTurn';

const MIGRATIONS = path.resolve(__dirname, '../../../../../packages/db/drizzle');
const FIXTURES = path.resolve(__dirname, '../../../../../packages/documents/fixtures');
const fixture = (name: string) => new Uint8Array(readFileSync(path.join(FIXTURES, name)));
const text = (value: string) => new TextEncoder().encode(value);

describe('TurnDocumentSource', () => {
  let dir: string;
  let ctx: ReturnType<typeof createDb>;
  let store: DocumentStore;
  let retriever: DocumentRetriever;
  let pipeline: DocumentPipeline;
  let source: TurnDocumentSource;
  let waited: string[];

  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'cortexchat-docturn-'));
    ctx = createDb(path.join(dir, 'data', 't.sqlite'));
    migrate(ctx.db, { migrationsFolder: MIGRATIONS });
    store = new DocumentStore(ctx.db, { dataDir: path.join(dir, 'data') });
    retriever = new DocumentRetriever(store);
    pipeline = new DocumentPipeline({ store, limits: DEFAULT_LIMITS });
    waited = [];
    source = new TurnDocumentSource({
      db: ctx.db,
      store,
      retriever,
      waitFor: async (id) => {
        waited.push(id);
        return store.getDocument(id);
      },
      attachmentWaitMs: 50,
    });
    ctx.db.insert(projects).values({ id: 'p1', name: 'Nordwind', normalizedName: 'nordwind', createdAt: 1, updatedAt: 1 }).run();
    ctx.db.insert(conversations).values({ id: 'c1', title: 't', projectId: 'p1', createdAt: 1, updatedAt: 1 }).run();
    ctx.db.insert(conversations).values({ id: 'c2', title: 'other', createdAt: 1, updatedAt: 1 }).run();
    ctx.db.insert(messages).values({ id: 'u1', conversationId: 'c1', role: 'user', content: 'q', createdAt: 10 }).run();
    ctx.db.insert(messages).values({ id: 'a1', conversationId: 'c1', role: 'assistant', content: 'r', createdAt: 11 }).run();
  });
  afterEach(() => {
    ctx.sqlite.close();
    if (existsSync(dir)) rmSync(dir, { recursive: true, force: true });
  });

  async function add(bytes: Uint8Array, filename: string, where: { collectionId?: string; conversationId?: string } = {}, process = true): Promise<StoredDocument> {
    const { document } = await pipeline.ingest({ bytes, filename, ...where, ...(where.conversationId ? { source: 'attachment' as const } : {}) });
    if (process) await pipeline.process(document.id);
    return store.getDocument(document.id)!;
  }

  const gather = (overrides: Partial<Parameters<TurnDocumentSource['gather']>[0]> = {}) =>
    source.gather({ conversationId: 'c1', messageId: 'u1', text: 'which port does the staging server run on?', hosted: false, ...overrides });

  describe('scope', () => {
    it('is the conversation’s attachments, its project’s collections and the collections picked for the turn', async () => {
      const ofProject = store.createCollection({ name: 'Project docs', projectId: 'p1' });
      const picked = store.createCollection({ name: 'Picked' });
      const unrelated = store.createCollection({ name: 'Unrelated' });
      const attachment = await add(text('attached text about ferries'), 'a.txt', { conversationId: 'c1' });
      await add(text('someone else’s attachment'), 'b.txt', { conversationId: 'c2' });

      const result = source.scope('c1', [picked.id]);
      expect(result.scope.conversationId).toBe('c1');
      expect([...(result.scope.collectionIds ?? [])].sort()).toEqual([ofProject.id, picked.id].sort());
      expect(result.scope.collectionIds).not.toContain(unrelated.id);
      expect(result.attachments.map((d) => d.id)).toEqual([attachment.id]);
      expect(result.withheldCollections).toBe(0);
    });

    it('a conversation with no project and nothing picked reads only its own attachments', () => {
      store.createCollection({ name: 'Project docs', projectId: 'p1' });
      const result = source.scope('c2');
      expect(result.scope).toEqual({ conversationId: 'c2' });
      expect(result.attachments).toEqual([]);
    });

    it('ignores a picked collection that does not exist', () => {
      expect(source.scope('c2', ['no-such-collection']).scope).toEqual({ conversationId: 'c2' });
    });

    it('a hosted model gets only the collections the user picked; project collections are withheld and counted', () => {
      const ofProject = store.createCollection({ name: 'Project docs', projectId: 'p1' });
      const second = store.createCollection({ name: 'Project docs 2', projectId: 'p1' });
      const picked = store.createCollection({ name: 'Picked' });

      const hosted = source.scope('c1', [picked.id], true);
      expect(hosted.scope.collectionIds).toEqual([picked.id]);
      expect(hosted.withheldCollections).toBe(2);

      // A project collection the user picked for this message is not withheld.
      const explicit = source.scope('c1', [ofProject.id], true);
      expect(explicit.scope.collectionIds).toEqual([ofProject.id]);
      expect(explicit.withheldCollections).toBe(1);
      expect(explicit.scope.collectionIds).not.toContain(second.id);
    });
  });

  describe('gather', () => {
    it('finds evidence in a project collection, numbered from 1, and never in documents outside the scope', async () => {
      const collection = store.createCollection({ name: 'Project docs', projectId: 'p1' });
      const other = store.createCollection({ name: 'Unrelated' });
      const doc = await add(fixture('notes.md'), 'notes.md', { collectionId: collection.id });
      await add(text('The staging server runs on port 1111 in the unrelated collection.'), 'decoy.txt', { collectionId: other.id });
      await add(text('The staging server runs on port 2222 in another conversation.'), 'decoy2.txt', { conversationId: 'c2' });

      const result = await gather();
      expect(result.inScope).toBe(true);
      expect(result.sources.length).toBeGreaterThan(0);
      expect(result.sources.map((s) => s.n)).toEqual(result.sources.map((_, i) => i + 1));
      expect(new Set(result.sources.map((s) => s.documentId))).toEqual(new Set([doc.id]));
      expect(result.sources.some((s) => s.snippet.includes('8443'))).toBe(true);
      expect(result.sources.every((s) => s.kind === 'document')).toBe(true);
      expect(JSON.stringify(result.sources)).not.toMatch(/1111|2222/);
    });

    it('supplies nothing and says the evidence is insufficient when no passage is about the question', async () => {
      const collection = store.createCollection({ name: 'Project docs', projectId: 'p1' });
      await add(fixture('notes.md'), 'notes.md', { collectionId: collection.id });

      // Ordinary words the notes share ("server"), but nothing in them answers this.
      const result = await gather({ text: 'Which airline delivers the insurance premium to the Helsinki server?' });
      expect(result.inScope).toBe(true);
      expect(result.sources).toEqual([]);
      expect(result.insufficient).toBe(true);
      expect(result.notes.join(' ')).toMatch(/no passage in them is about this question/);

      // A question the notes do answer is not marked.
      const answered = await gather();
      expect(answered.insufficient).toBe(false);
      expect(answered.sources.length).toBeGreaterThan(0);
    });

    it('withholds project collections from a hosted model and says so', async () => {
      const collection = store.createCollection({ name: 'Project docs', projectId: 'p1' });
      await add(fixture('notes.md'), 'notes.md', { collectionId: collection.id });

      const hosted = await gather({ hosted: true });
      expect(hosted.sources).toEqual([]);
      expect(hosted.inScope).toBe(false);
      expect(hosted.notes.join(' ')).toMatch(/1 project collection\(s\) were not searched because this reply comes from a hosted model/);

      const picked = await gather({ hosted: true, collectionIds: [collection.id] });
      expect(picked.sources.some((s) => s.snippet.includes('8443'))).toBe(true);
      expect(picked.notes.join(' ')).not.toMatch(/hosted model/);
    });

    it('a greeting does not search the collections', async () => {
      const collection = store.createCollection({ name: 'Project docs', projectId: 'p1' });
      await add(fixture('notes.md'), 'notes.md', { collectionId: collection.id });
      const result = await gather({ text: 'staging port', trivial: true });
      expect(result).toMatchObject({ sources: [], inScope: false });
    });

    it('a file attached to the message is read even when the message is a greeting or shares no word with it', async () => {
      const doc = await add(fixture('notes.md'), 'notes.md', { conversationId: 'c1' });
      store.attachToMessage('u1', [doc.id]);

      const result = await gather({ text: 'tere!', trivial: true });
      expect(waited).toEqual([doc.id]);
      expect(result.inScope).toBe(true);
      expect(result.sources.length).toBeGreaterThan(0);
      expect(result.sources.every((s) => s.documentId === doc.id)).toBe(true);
      // The opening of the file, not a keyword hit.
      expect(result.sources.map((s) => s.snippet).join('\n')).toMatch(/Deployment notes|staging server/i);
    });

    it('an overview question about earlier attachments supplies their opening when keyword search finds nothing', async () => {
      await add(fixture('notes.md'), 'notes.md', { conversationId: 'c1' });
      const none = await gather({ text: 'zzzqqq xxyyzz' });
      expect(none).toMatchObject({ sources: [], inScope: true });
      for (const question of ['Summarize it', 'Tee kokkuvõte']) {
        const result = await gather({ text: question });
        expect(result.sources.length, question).toBeGreaterThan(0);
      }
    });

    it('says why an attachment contributed nothing: failed, cancelled, still processing, no text', async () => {
      const failed = await add(text('unreadable'), 'broken.txt', { conversationId: 'c1' }, false);
      store.setStatus(failed.id, 'failed', { error: 'the file is damaged', extractionStatus: 'failed' });
      const cancelled = await add(text('cancelled text'), 'cancelled.txt', { conversationId: 'c1' }, false);
      store.cancel(cancelled.id);
      const queued = await add(text('queued text'), 'queued.txt', { conversationId: 'c1' }, false);
      store.attachToMessage('u1', [failed.id, cancelled.id, queued.id]);
      expect(store.getDocument(failed.id)!.status).toBe('failed');

      const result = await gather({ text: 'what do these say?' });
      const notes = result.notes.join('\n');
      expect(notes).toMatch(/"broken\.txt" could not be read: the file is damaged/);
      expect(notes).toMatch(/Processing of "cancelled\.txt" was cancelled/);
      expect(notes).toMatch(/"queued\.txt" is still being processed/);
      expect(result.sources).toEqual([]);
      expect(JSON.stringify(result)).not.toMatch(/queued text|cancelled text|unreadable/);
    });

    it('an attachment deleted while the reply waited is skipped without a failure', async () => {
      const doc = await add(text('soon gone'), 'gone.txt', { conversationId: 'c1' });
      store.attachToMessage('u1', [doc.id]);
      const racing = new TurnDocumentSource({
        db: ctx.db,
        store,
        retriever,
        waitFor: async (id) => {
          store.deleteDocument(id);
          return undefined;
        },
      });
      const result = await racing.gather({ conversationId: 'c1', messageId: 'u1', text: 'what is in it?', hosted: false });
      expect(result).toMatchObject({ sources: [], inScope: false, images: [] });
    });

    it('a failing embedding model does not cost the keyword search', async () => {
      const collection = store.createCollection({ name: 'Project docs', projectId: 'p1' });
      await add(fixture('notes.md'), 'notes.md', { collectionId: collection.id });
      const broken = new TurnDocumentSource({
        db: ctx.db,
        store,
        retriever,
        waitFor: async (id) => store.getDocument(id),
        embedQuery: async () => {
          throw new Error('embedding runtime is down');
        },
      });
      const result = await broken.gather({ conversationId: 'c1', messageId: 'u1', text: 'staging server port', hosted: false });
      expect(result.sources.some((s) => s.snippet.includes('8443'))).toBe(true);
    });

    it('offers an attached picture’s model copy and nothing for a picture of another message', async () => {
      const picture = await add(fixture('receipt.png'), 'receipt.png', { conversationId: 'c1' });
      const earlier = await add(fixture('photo.jpg'), 'photo.jpg', { conversationId: 'c1' });
      store.attachToMessage('u1', [picture.id]);
      expect(earlier.kind).toBe('image');

      const result = await gather({ text: 'what is this?' });
      expect(result.images.map((i) => i.documentId)).toEqual([picture.id]);
      expect(result.images[0]!.filename).toBe('receipt.png');
      expect(Buffer.from(result.images[0]!.base64, 'base64').byteLength).toBeGreaterThan(100);
    });
  });

  describe('record and sourcesOf', () => {
    it('stores what was supplied with its marker and whether the reply cited it', async () => {
      const collection = store.createCollection({ name: 'Project docs', projectId: 'p1' });
      await add(fixture('notes.md'), 'notes.md', { collectionId: collection.id });
      const { sources } = await gather();
      expect(sources.length).toBeGreaterThan(0);

      source.record('a1', sources, [1]);
      const stored = source.sourcesOf('a1');
      expect(stored.map((s) => s.n)).toEqual(sources.map((s) => s.n));
      expect(stored[0]).toMatchObject({ n: 1, kind: 'document', cited: true, refId: sources[0]!.refId, documentId: sources[0]!.documentId, snippet: sources[0]!.snippet, title: sources[0]!.title });
      expect(stored[0]!.locator).toEqual(sources[0]!.locator ?? {});
      expect(stored.slice(1).every((s) => !s.cited)).toBe(true);

      // Recording the same reply twice does not duplicate or overwrite.
      source.record('a1', sources, []);
      expect(source.sourcesOf('a1')).toEqual(stored);
      expect(source.sourcesOf('u1')).toEqual([]);
    });

    it('recording nothing writes nothing', () => {
      source.record('a1', [], [1]);
      expect(ctx.db.select().from(messageSources).all()).toEqual([]);
    });

    it('deleting a document removes the copies of its text kept beside replies (deleted stays deleted)', async () => {
      const collection = store.createCollection({ name: 'Project docs', projectId: 'p1' });
      const notes = await add(fixture('notes.md'), 'notes.md', { collectionId: collection.id });
      const kept = await add(text('The staging server certificate expires in March.'), 'cert.txt', { collectionId: collection.id });
      const { sources } = await gather({ text: 'staging server' });
      expect(new Set(sources.map((s) => s.documentId))).toEqual(new Set([notes.id, kept.id]));
      source.record('a1', sources, sources.map((s) => s.n));

      expect(store.deleteDocument(notes.id)).toBe(true);

      const left = source.sourcesOf('a1');
      expect(left.length).toBeGreaterThan(0);
      expect(left.every((s) => s.documentId === kept.id)).toBe(true);
      expect(JSON.stringify(ctx.db.select().from(messageSources).all())).not.toContain('8443');
      // And it is not found again.
      const again = await gather({ text: 'staging server port 8443' });
      expect(again.sources.every((s) => s.documentId === kept.id)).toBe(true);
      expect(JSON.stringify(again.sources)).not.toContain('8443');
    });

    it('deleting the reply removes its sources', async () => {
      const collection = store.createCollection({ name: 'Project docs', projectId: 'p1' });
      await add(fixture('notes.md'), 'notes.md', { collectionId: collection.id });
      const { sources } = await gather();
      source.record('a1', sources, []);
      ctx.sqlite.prepare('DELETE FROM messages WHERE id = ?').run('a1');
      expect(ctx.db.select().from(messageSources).all()).toEqual([]);
    });
  });
});
