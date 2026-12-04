import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { artifacts, conversations, createDb } from '@cortexchat/db';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import { eq } from 'drizzle-orm';
import { unzipSync } from 'fflate';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ArtifactStore } from '../store.js';

const MIGRATIONS = fileURLToPath(new URL('../../../db/drizzle', import.meta.url));
const sheet = (amount: number) => ({ kind: 'spreadsheet', sheets: [{ name: 'Data', columns: [{ header: 'Item' }, { header: 'Amount', type: 'number' }], rows: [['a', amount], ['b', 2]], totals: { columns: { Amount: 'sum' } } }] });
const doc = { kind: 'document', title: 'Report', blocks: [{ type: 'paragraph', text: 'Hello.' }] };

let dir: string;
let ctx: ReturnType<typeof createDb>;
let store: ArtifactStore;
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'cortexchat-artifacts-test-'));
  ctx = createDb(path.join(dir, 'test.sqlite'));
  migrate(ctx.db, { migrationsFolder: MIGRATIONS });
  store = new ArtifactStore(ctx.db, { dataDir: dir });
});
afterEach(() => {
  ctx.sqlite.close();
  rmSync(dir, { recursive: true, force: true });
});

describe('artifact store', () => {
  it('generates, validates, stores and reads back a real file', async () => {
    const a = await store.create({ filename: 'q1 figures', format: 'xlsx', spec: sheet(1) });
    expect(a).toMatchObject({ status: 'ready', filename: 'q1 figures.xlsx', version: 1, validation: { ok: true } });
    const { bytes } = store.read(a.id);
    expect(bytes.length).toBe(a.sizeBytes);
    expect(Object.keys(unzipSync(bytes))).toContain('xl/worksheets/sheet1.xml');
  });

  it('regenerating creates a new version and leaves the earlier file untouched', async () => {
    const first = await store.create({ filename: 'figures.xlsx', format: 'xlsx', spec: sheet(1) });
    const before = store.read(first.id).bytes;
    const second = await store.regenerate(first.id, sheet(5));
    expect(second).toMatchObject({ status: 'ready', version: 2, lineageId: first.id });
    expect(second.id).not.toBe(first.id);
    expect(store.read(first.id).bytes).toEqual(before);
    expect(store.versions(second.id).map((v) => v.version)).toEqual([1, 2]);
    expect(store.list({ latestOnly: true }).map((v) => v.id)).toEqual([second.id]);
  });

  it('a specification that fails leaves a failed record with the reason and no file', async () => {
    const bad = await store.create({ filename: 'x.xlsx', format: 'xlsx', spec: { kind: 'spreadsheet', sheets: [{ name: 'S', columns: [{ header: 'A' }], rows: [[{ formula: '=WEBSERVICE("http://203.0.113.9/x")' }]] }] } });
    expect(bad.status).toBe('failed');
    expect(bad.error).toBeTruthy();
    expect(() => store.read(bad.id)).toThrow();
    expect(existsSync(path.join(dir, 'artifacts', bad.id))).toBe(false);
    const wrong = await store.create({ filename: 'x.docx', format: 'docx', spec: sheet(1) });
    expect(wrong.status).toBe('failed');
  });

  it('file names cannot leave the artifact folder', async () => {
    const a = await store.create({ filename: '../../../etc/passwd', format: 'txt', spec: { kind: 'text', content: 'x' } });
    expect(a.status).toBe('ready');
    expect(a.filename).not.toMatch(/[\\/]/);
    expect(a.storagePath).toBe(`artifacts/${a.id}/${a.filename}`);
  });

  it('refuses to hand out a file that was changed on disk after generation', async () => {
    const a = await store.create({ filename: 'r.md', format: 'md', spec: doc });
    writeFileSync(path.join(dir, a.storagePath!), 'tampered');
    expect(() => store.read(a.id)).toThrow(/no longer matches/);
  });

  it('a ZIP bundles stored artifacts by id only', async () => {
    const a = await store.create({ filename: 'r.md', format: 'md', spec: doc });
    const b = await store.create({ filename: 'f.xlsx', format: 'xlsx', spec: sheet(1) });
    const zip = await store.create({ filename: 'bundle', format: 'zip', spec: { kind: 'zip', artifactIds: [a.id, b.id] } });
    expect(zip.status).toBe('ready');
    expect(Object.keys(unzipSync(store.read(zip.id).bytes)).sort()).toEqual(['f.xlsx', 'r.md']);
    expect((await store.create({ filename: 'bad', format: 'zip', spec: { kind: 'zip', artifactIds: ['missing'] } })).status).toBe('failed');
  });

  it('deleting removes the record and the file; deleting a conversation removes everything generated in it', async () => {
    ctx.db.insert(conversations).values({ id: 'c1', title: 't', createdAt: 1, updatedAt: 1 }).run();
    const a = await store.create({ filename: 'r.md', format: 'md', spec: doc, conversationId: 'c1', temporary: true });
    const b = await store.create({ filename: 'r2.md', format: 'md', spec: doc, conversationId: 'c1' });
    const keep = await store.create({ filename: 'keep.md', format: 'md', spec: doc });
    expect(store.remove(a.id)).toBe(1);
    expect(store.get(a.id)).toBeUndefined();
    expect(existsSync(path.join(dir, 'artifacts', a.id))).toBe(false);
    expect(store.removeOfConversation('c1')).toBe(1);
    expect(existsSync(path.join(dir, 'artifacts', b.id))).toBe(false);
    expect(readdirSync(path.join(dir, 'artifacts'))).toEqual([keep.id]);
  });

  it('after a restart, half-generated records are marked failed and orphan folders removed', async () => {
    const a = await store.create({ filename: 'r.md', format: 'md', spec: doc });
    ctx.db.update(artifacts).set({ status: 'generating' }).where(eq(artifacts.id, a.id)).run();
    expect(store.recover()).toEqual({ interrupted: 1, orphanFolders: 0 });
    expect(store.get(a.id)).toMatchObject({ status: 'failed' });
    expect(store.get(a.id)!.error).toMatch(/stopped while/);
  });
});
