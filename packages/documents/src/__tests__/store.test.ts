import { existsSync, mkdirSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { conversations, documentChunks, messages, messageSources } from '@cortexchat/db';
import { checkFolder, isSecretFile, scanFolder } from '../folders.js';
import { profileTable } from '../pipeline.js';
import { buildEvidence, renderEvidence, trimToRelevant } from '../retrieval.js';
import { createEnv, fixture, type TestEnv } from './helpers.js';

let env: TestEnv;
beforeEach(() => {
  env = createEnv();
});
afterEach(() => env.close());

const ftsCount = () => (env.store.sqlite.prepare('SELECT count(*) AS n FROM document_fts').get() as { n: number }).n;
const filesOf = (id: string) => path.join(env.dataDir, 'files', 'documents', id);

describe('collections and documents', () => {
  it('stores a file, extracts it and makes it searchable with its source location', async () => {
    const collection = env.store.createCollection({ name: 'Warehouse' });
    const id = await env.add('handbook.pdf', { collectionId: collection.id });
    const doc = env.store.getDocument(id)!;
    expect(doc).toMatchObject({ status: 'ready', extractionStatus: 'done', indexStatus: 'text', kind: 'pdf', title: 'Nordwind Warehouse Handbook', chunkCount: 3, version: 1 });
    expect(env.store.getCollection(collection.id)!.documentCount).toBe(1);
    const found = env.retriever.search('How fast may a forklift drive?', { collectionIds: [collection.id] });
    expect(found.chunks[0]).toMatchObject({ documentId: id, locator: { page: 3 }, filename: 'handbook.pdf' });
    expect(found.chunks[0]!.text).toContain('8 km/h');
  });

  it('finds Estonian text from an inflected Estonian question', async () => {
    const collection = env.store.createCollection({ name: 'Ladu' });
    await env.add('handbook.pdf', { collectionId: collection.id });
    const found = env.retriever.search('Mitme päeva jooksul saab kaupa tagastada?', { collectionIds: [collection.id] });
    expect(found.chunks[0]!.locator.page).toBe(2);
    expect(found.chunks[0]!.text).toContain('21 päeva');
  });

  it('finds the page from a verbal noun ("tagastamine") although the text uses the verb ("tagastada")', async () => {
    const collection = env.store.createCollection({ name: 'Ladu' });
    await env.add('handbook.pdf', { collectionId: collection.id });
    const found = env.retriever.search('tagastamine', { collectionIds: [collection.id] });
    expect(found.chunks[0]?.locator.page).toBe(2);
    expect(found.chunks[0]!.matched).toContain('keyword');
  });

  it('does not store the same content twice in one place, but does in another', async () => {
    const a = env.store.createCollection({ name: 'A' });
    const b = env.store.createCollection({ name: 'B' });
    const first = await env.pipeline.ingest({ bytes: fixture('notes.md'), filename: 'notes.md', collectionId: a.id });
    const again = await env.pipeline.ingest({ bytes: fixture('notes.md'), filename: 'copy of notes.md', collectionId: a.id });
    const other = await env.pipeline.ingest({ bytes: fixture('notes.md'), filename: 'notes.md', collectionId: b.id });
    expect(again).toMatchObject({ duplicate: true, document: { id: first.document.id } });
    expect(other.duplicate).toBe(false);
    expect(env.store.listDocuments({ collectionId: a.id })).toHaveLength(1);
  });

  it('a search without a scope finds nothing, and a scope never reaches another collection', async () => {
    const a = env.store.createCollection({ name: 'A' });
    const b = env.store.createCollection({ name: 'B' });
    await env.add('handbook.pdf', { collectionId: a.id });
    await env.add('notes.md', { collectionId: b.id });
    expect(env.retriever.search('forklift speed', {}).chunks).toEqual([]);
    expect(env.retriever.search('forklift speed', { collectionIds: [b.id] }).chunks).toEqual([]);
    expect(env.retriever.search('staging server port', { collectionIds: [a.id] }).chunks).toEqual([]);
    expect(env.retriever.search('staging server port', { collectionIds: [b.id] }).chunks.length).toBeGreaterThan(0);
  });

  it('replacing a document keeps the old version as history and searches only the new one', async () => {
    const c = env.store.createCollection({ name: 'Contracts' });
    const oldId = await env.add('agreement.docx', { collectionId: c.id });
    const replaced = await env.pipeline.ingest({ bytes: fixture('agreement-2027.docx'), filename: 'agreement.docx', replaces: oldId });
    await env.pipeline.process(replaced.document.id);
    expect(replaced.document).toMatchObject({ version: 2, lineageId: oldId, collectionId: c.id });
    expect(env.store.getDocument(oldId)).toMatchObject({ superseded: true, chunkCount: 0 });
    expect(env.store.versions(replaced.document.id).map((d) => d.version)).toEqual([2, 1]);
    expect(env.store.readOriginal(oldId)).toEqual(fixture('agreement.docx'));
    const found = env.retriever.search('monthly storage fee per pallet place', { collectionIds: [c.id] });
    expect(found.chunks.map((ch) => ch.documentId)).toEqual(expect.arrayContaining([replaced.document.id]));
    expect(found.chunks.every((ch) => ch.documentId === replaced.document.id)).toBe(true);
    expect(found.chunks.map((ch) => ch.text).join('\n')).toContain('5.20');
    expect(found.chunks.map((ch) => ch.text).join('\n')).not.toContain('4.80');
  });

  it('deleting a document removes rows, index entries, vectors, tables, supplied evidence and files', async () => {
    const c = env.store.createCollection({ name: 'Numbers' });
    const id = await env.add('figures.xlsx', { collectionId: c.id });
    const keep = await env.add('notes.md', { collectionId: c.id });
    const todo = env.store.chunksToEmbed('test:model', 100);
    env.store.setEmbeddings('test:model', todo.map((t) => ({ id: t.id, vector: [1, 0, 0] })));
    env.db.insert(conversations).values({ id: 'c1', title: 't', createdAt: 1, updatedAt: 1 }).run();
    env.db.insert(messages).values({ id: 'm1', conversationId: 'c1', role: 'assistant', content: 'x', createdAt: 1 }).run();
    const chunk = env.store.chunks(id)[0]!;
    env.db.insert(messageSources).values({ id: 's1', messageId: 'm1', n: 1, kind: 'document', refId: String(chunk.id), documentId: id, title: 'figures.xlsx', snippet: chunk.text }).run();
    const before = ftsCount();
    expect(existsSync(filesOf(id))).toBe(true);

    expect(env.store.deleteDocument(id)).toBe(true);

    expect(env.store.getDocument(id)).toBeUndefined();
    expect(env.db.select().from(documentChunks).all().every((r) => r.documentId === keep)).toBe(true);
    expect(ftsCount()).toBe(env.store.chunks(keep).length);
    expect(ftsCount()).toBeLessThan(before);
    expect(env.store.tables(id)).toEqual([]);
    expect(env.db.select().from(messageSources).all()).toEqual([]);
    expect(existsSync(filesOf(id))).toBe(false);
    expect(env.retriever.search('Revenue Tallinn January', { collectionIds: [c.id] }).chunks.every((ch) => ch.documentId === keep)).toBe(true);
    expect((env.store.sqlite.prepare("SELECT count(*) AS n FROM document_fts WHERE document_fts MATCH '\"Palgad\"'").get() as { n: number }).n).toBe(0);
  });

  it('deleting a collection deletes its documents and their files', async () => {
    const c = env.store.createCollection({ name: 'Gone' });
    const id = await env.add('orders.csv', { collectionId: c.id });
    expect(env.store.deleteCollection(c.id)).toBe(1);
    expect(env.store.getDocument(id)).toBeUndefined();
    expect(existsSync(filesOf(id))).toBe(false);
    expect(ftsCount()).toBe(0);
  });

  it('conversation attachments are found only in their conversation and removed with it', async () => {
    env.db.insert(conversations).values([{ id: 'c1', title: 'a', createdAt: 1, updatedAt: 1 }, { id: 'c2', title: 'b', createdAt: 1, updatedAt: 1 }]).run();
    const id = await env.add('orders.csv', { conversationId: 'c1', temporary: true });
    expect(env.retriever.search('Saare Kala', { conversationId: 'c1' }).chunks.length).toBeGreaterThan(0);
    expect(env.retriever.search('Saare Kala', { conversationId: 'c2' }).chunks).toEqual([]);
    expect(env.store.deleteConversationDocuments('c1')).toBe(1);
    expect(existsSync(filesOf(id))).toBe(false);
    expect(ftsCount()).toBe(0);
    expect(readdirSync(path.join(env.dataDir, 'files', 'documents'))).toEqual([]);
  });

  it('a cancelled document keeps no chunks, and can be processed again later', async () => {
    const { document } = await env.pipeline.ingest({ bytes: fixture('handbook.pdf'), filename: 'handbook.pdf' });
    expect(env.store.cancel(document.id)).toBe(true);
    expect(await env.pipeline.process(document.id)).toMatchObject({ status: 'cancelled' });
    expect(env.store.getDocument(document.id)).toMatchObject({ status: 'cancelled', chunkCount: 0 });
    const controller = new AbortController();
    env.pipeline.requeue(document.id);
    controller.abort();
    expect(await env.pipeline.process(document.id, controller.signal)).toMatchObject({ status: 'cancelled' });
    expect(ftsCount()).toBe(0);
    env.pipeline.requeue(document.id);
    expect(await env.pipeline.process(document.id)).toMatchObject({ status: 'ready', chunks: 3 });
  });

  it('documents caught mid-processing by a restart are queued again and finish', async () => {
    const { document } = await env.pipeline.ingest({ bytes: fixture('notes.md'), filename: 'notes.md' });
    env.store.setStatus(document.id, 'processing');
    expect(env.store.recoverInterrupted()).toEqual([document.id]);
    expect(env.store.getDocument(document.id)!.status).toBe('queued');
    expect((await env.pipeline.process(document.id)).status).toBe('ready');
    expect(env.store.recoverInterrupted()).toEqual([]);
  });

  it('a file that cannot be read is marked failed with the reason, and the original is kept', async () => {
    const { document } = await env.pipeline.ingest({ bytes: fixture('truncated.pdf'), filename: 'truncated.pdf' });
    const result = await env.pipeline.process(document.id);
    expect(result).toMatchObject({ status: 'failed', code: 'malformed' });
    expect(env.store.getDocument(document.id)).toMatchObject({ status: 'failed', chunkCount: 0 });
    expect(env.store.getDocument(document.id)!.error).toMatch(/could not be opened/);
    expect(env.store.readOriginal(document.id)).toEqual(fixture('truncated.pdf'));
  });

  it('hostile files are refused before anything is stored', async () => {
    for (const name of ['program.pdf', 'garbage.docx']) await expect(env.pipeline.ingest({ bytes: fixture(name), filename: name })).rejects.toThrow();
    await expect(env.pipeline.ingest({ bytes: new Uint8Array(0), filename: 'empty.txt' })).rejects.toMatchObject({ code: 'empty' });
    expect(env.store.listDocuments()).toEqual([]);
    expect(existsSync(path.join(env.dataDir, 'files'))).toBe(false);
  });

  it('a zip bomb fails processing without being unpacked', async () => {
    const { document } = await env.pipeline.ingest({ bytes: fixture('bomb.docx'), filename: 'bomb.docx' }).catch(() => ({ document: undefined }));
    if (document) expect(await env.pipeline.process(document.id)).toMatchObject({ status: 'failed', code: 'archive_bomb' });
    expect(env.store.stats().chunks).toBe(0);
  });

  it('a spreadsheet gets a profile computed by the application, and its typed tables are kept', async () => {
    const id = await env.add('figures.xlsx');
    const profile = env.store.chunks(id).filter((c) => c.kind === 'profile');
    expect(profile).toHaveLength(2);
    expect(profile[0]!.text).toContain('Orders: number, min 120, max 240');
    expect(profile[0]!.text).toContain('Date: date, 2026-01-31 to 2026-03-31');
    expect(profile[0]!.locator).toMatchObject({ sheet: 'Revenue' });
    expect(env.store.tables(id).map((t) => t.name)).toEqual(['Revenue', 'Kulud']);
    expect(profileTable({ name: 't', columns: ['a'], rows: [['x'], ['y'], [null]] })).toContain('a: text, 2 distinct value(s): x, y, 1 empty');
  });

  it('vectors are compared only with vectors of the same model; a document without vectors is still found by keyword', async () => {
    const c = env.store.createCollection({ name: 'V' });
    const id = await env.add('handbook.pdf', { collectionId: c.id });
    const chunks = env.store.chunks(id);
    env.store.setEmbeddings('a:one', [{ id: chunks[0]!.id, vector: [1, 0] }, { id: chunks[1]!.id, vector: [0, 1] }]);
    expect(env.store.getDocument(id)!.indexStatus).toBe('text'); // one chunk still has no vector
    const sameModel = env.retriever.search('zzz', { collectionIds: [c.id] }, { queryEmbedding: [0, 1], embeddingModel: 'a:one' });
    expect(sameModel.chunks[0]).toMatchObject({ chunkId: chunks[1]!.id, matched: ['vector'] });
    const otherModel = env.retriever.search('zzz', { collectionIds: [c.id] }, { queryEmbedding: [0, 1], embeddingModel: 'b:two' });
    expect(otherModel).toMatchObject({ chunks: [], stats: { vectorsCompared: 0 } });
    expect(env.retriever.search('fire assembly point', { collectionIds: [c.id] }, { queryEmbedding: [1, 0], embeddingModel: 'b:two' }).chunks[0]!.locator.page).toBe(3);
    env.store.setEmbeddings('a:one', [{ id: chunks[2]!.id, vector: [1, 1] }]);
    expect(env.store.getDocument(id)!.indexStatus).toBe('embedded');
    env.store.clearEmbeddings();
    expect(env.store.getDocument(id)!.indexStatus).toBe('text');
  });

  it('exact identifiers and numbers find their chunk', async () => {
    const c = env.store.createCollection({ name: 'I' });
    await env.add('notes.md', { collectionId: c.id });
    await env.add('handbook.pdf', { collectionId: c.id });
    await env.add('pricing.ts', { collectionId: c.id });
    expect(env.retriever.search('what does nordwind-worker do', { collectionIds: [c.id] }).chunks[0]!.text).toContain('nordwind-worker');
    expect(env.retriever.search('extension 2291', { collectionIds: [c.id] }).chunks[0]!.locator.page).toBe(3);
    const code = env.retriever.search('storageFee', { collectionIds: [c.id] }).chunks[0]!;
    expect(code).toMatchObject({ filename: 'pricing.ts', locator: { lineStart: 4, lineEnd: 8 } });
  });

  it('filters by kind and file name', async () => {
    const c = env.store.createCollection({ name: 'F' });
    await env.add('agreement.docx', { collectionId: c.id });
    await env.add('agreement.odt', { collectionId: c.id });
    const onlyOdt = env.retriever.search('storage fee', { collectionIds: [c.id] }, { kinds: ['odt'] });
    expect(new Set(onlyOdt.chunks.map((ch) => ch.documentKind))).toEqual(new Set(['odt']));
    expect(env.retriever.search('storage fee', { collectionIds: [c.id] }, { filename: '.DOCX' }).chunks.every((ch) => ch.filename === 'agreement.docx')).toBe(true);
  });

  it('evidence is numbered by the application and carries the real location', async () => {
    const id = await env.add('figures.xlsx');
    const found = env.retriever.search('Revenue Tallinn March', { documentIds: [id] });
    const evidence = buildEvidence(found.chunks, 3);
    expect(evidence[0]).toMatchObject({ n: 3, kind: 'document', documentId: id });
    const sheet = evidence.find((e) => e.locator?.cells);
    expect(renderEvidence(sheet!)).toMatch(/^\[S\d\] figures\.xlsx — Q1 figures \(sheet Revenue, cells A1:E8/);
  });

  it('a long chunk is trimmed to the matching lines, with the cuts marked', () => {
    const lines = ['| Name | Qty |', ...Array.from({ length: 200 }, (_, i) => `| item ${i} | ${i} |`)];
    lines[150] = '| forklift battery | 7 |';
    const out = trimToRelevant(lines.join('\n'), ['forklift'], 60);
    expect(out).toContain('| Name | Qty |');
    expect(out).toContain('| forklift battery | 7 |');
    expect(out).toContain('[…]');
    expect(out.split('\n').length).toBeLessThan(12);
  });

  it('overview returns the opening of each document in scope', async () => {
    const c = env.store.createCollection({ name: 'O' });
    await env.add('agreement.docx', { collectionId: c.id });
    await env.add('agreement-2027.docx', { collectionId: c.id, filename: 'agreement-2027.docx' });
    const out = env.retriever.overview({ collectionIds: [c.id] });
    expect(new Set(out.map((o) => o.filename))).toEqual(new Set(['agreement.docx', 'agreement-2027.docx']));
  });

  it('diagnostic counts contain numbers only', async () => {
    await env.add('notes.md');
    expect(env.store.stats()).toEqual({ collections: 0, documents: 1, chunks: 5, embedded: 0, failed: 0 });
  });
});

describe('approved folders', () => {
  const home = () => path.join(env.dir, 'home');
  const make = (relative: string, content = 'x') => {
    const full = path.join(home(), relative);
    mkdirSync(path.dirname(full), { recursive: true });
    writeFileSync(full, content);
    return full;
  };

  it('refuses the home folder, its parents, a drive root, system and credential folders, and the data folder', () => {
    make('Documents/a.txt');
    make('.ssh/id_rsa');
    make('AppData/Local/Google/Chrome/x');
    const check = (p: string) => checkFolder(p, { home: home(), dataDir: env.dataDir });
    expect(check(home())).toMatchObject({ ok: false });
    expect(check(env.dir)).toMatchObject({ ok: false });
    expect(check(path.parse(home()).root)).toMatchObject({ ok: false });
    expect(check(path.join(home(), '.ssh'))).toMatchObject({ ok: false });
    expect(check(path.join(home(), 'AppData', 'Local', 'Google', 'Chrome'))).toMatchObject({ ok: false });
    expect(check(env.dataDir)).toMatchObject({ ok: false });
    expect(check('relative/path')).toMatchObject({ ok: false });
    expect(check(path.join(home(), 'missing'))).toMatchObject({ ok: false });
    if (process.platform !== 'win32') expect(check('/etc')).toMatchObject({ ok: false });
    expect(check(path.join(home(), 'Documents'))).toMatchObject({ ok: true });
  });

  it('a link to a forbidden place is judged by where it points', () => {
    make('.aws/credentials');
    make('Documents/a.txt');
    const link = path.join(home(), 'Documents', 'shortcut');
    try {
      symlinkSync(path.join(home(), '.aws'), link, 'dir');
    } catch {
      return; // creating links needs a privilege on some Windows setups
    }
    expect(checkFolder(link, { home: home() })).toMatchObject({ ok: false });
    const scan = scanFolder(path.join(home(), 'Documents'));
    expect(scan.files.map((f) => f.relativePath)).toEqual(['a.txt']);
  });

  it('names secret files', () => {
    for (const name of ['.env', '.env.production', 'id_ed25519', 'server.pem', 'vault.kdbx', 'credentials.json', 'Login Data', 'secrets.yaml']) expect(isSecretFile(name), name).toBe(true);
    for (const name of ['report.pdf', 'environment.md', 'keynote.pptx', 'tokens.md']) expect(isSecretFile(name), name).toBe(false);
  });

  it('syncs a folder: adds, skips secrets and hidden folders, updates changed files, removes deleted ones', async () => {
    const root = path.join(home(), 'Documents', 'kb');
    make('Documents/kb/notes.md', Buffer.from(fixture('notes.md')).toString());
    make('Documents/kb/sub/orders.csv', Buffer.from(fixture('orders.csv')).toString());
    make('Documents/kb/.env', 'API_KEY=sk-secret-value');
    make('Documents/kb/.hidden/x.txt', 'hidden');
    make('Documents/kb/node_modules/pkg/readme.md', '# not indexed');
    writeFileSync(path.join(root, 'blob.bin'), Buffer.from([0, 1, 2, 3, 255, 254, 0, 0, 7]));
    const c = env.store.createCollection({ name: 'KB' });
    const checked = checkFolder(root, { home: home(), dataDir: env.dataDir });
    if (!checked.ok) throw new Error(checked.reason);
    const folder = env.store.addFolder(c.id, checked.path, true);

    const first = await env.pipeline.syncFolder(folder.id);
    expect(first).toMatchObject({ added: 2, updated: 0, removed: 0, refused: 1, skippedSecret: 1 });
    for (const id of first.queued) await env.pipeline.process(id);
    expect(env.store.listDocuments({ collectionId: c.id }).map((d) => d.sourcePath).sort()).toEqual(['notes.md', 'sub/orders.csv']);
    expect(env.db.select().from(documentChunks).all().some((r) => /sk-secret|API_KEY|hidden|not indexed/.test(r.text))).toBe(false);

    expect(await env.pipeline.syncFolder(folder.id)).toMatchObject({ added: 0, updated: 0, removed: 0, unchanged: 2 });

    writeFileSync(path.join(root, 'notes.md'), '# Deployment notes\n\nThe staging server now runs on port 9443.\n');
    rmSync(path.join(root, 'sub', 'orders.csv'));
    const second = await env.pipeline.syncFolder(folder.id);
    expect(second).toMatchObject({ added: 0, updated: 1, removed: 1 });
    for (const id of second.queued) await env.pipeline.process(id);
    const found = env.retriever.search('staging server port', { collectionIds: [c.id] });
    expect(found.chunks.map((ch) => ch.text).join(' ')).toContain('9443');
    expect(found.chunks.map((ch) => ch.text).join(' ')).not.toContain('8443');
    expect(env.retriever.search('Saare Kala', { collectionIds: [c.id] }).chunks).toEqual([]);
    expect(env.store.getFolder(folder.id)!.lastResult).toMatchObject({ updated: 1, removed: 1 });
  });

  it('refuses to read a registered folder that no longer passes the check', async () => {
    const c = env.store.createCollection({ name: 'KB' });
    const folder = env.store.addFolder(c.id, path.join(home(), 'gone'), false);
    await expect(env.pipeline.syncFolder(folder.id)).rejects.toMatchObject({ code: 'folder_refused' });
    expect(env.store.getFolder(folder.id)!.lastError).toBeTruthy();
  });
});
