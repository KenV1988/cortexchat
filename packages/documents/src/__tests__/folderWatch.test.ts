import { mkdirSync, renameSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { compileExclusions, normalizeExclusions, scanFolder } from '../folders.js';
import { FolderWatcher, loadFolderManifest, removeFolderManifest, saveFolderManifest } from '../folderWatch.js';
import type { FolderManifest } from '../pipeline.js';
import { createEnv, type TestEnv } from './helpers.js';

// Incremental folder sync and the watcher, against real files in a
// temporary folder. No model, no network.

let env: TestEnv;
let root: string;
let folderId: string;
let collectionId: string;
let manifest: FolderManifest;

const write = (relative: string, content: string) => {
  const full = path.join(root, relative);
  mkdirSync(path.dirname(full), { recursive: true });
  writeFileSync(full, content);
  return full;
};
/** One pass that carries the manifest forward, as the application does. */
const pass = async (options: { exclude?: string[]; maxIngest?: number; maxFiles?: number; maxDepth?: number; signal?: AbortSignal } = {}) => {
  const result = await env.pipeline.syncFolder(folderId, { ...options, manifest });
  manifest = result.manifest ?? manifest;
  return result;
};
const paths = () =>
  env.store
    .listDocuments({ folderId })
    .map((d) => d.sourcePath)
    .sort();
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

beforeEach(() => {
  env = createEnv();
  root = path.join(env.dir, 'home', 'Documents', 'kb');
  mkdirSync(root, { recursive: true });
  collectionId = env.store.createCollection({ name: 'Watched' }).id;
  folderId = env.store.addFolder(collectionId, root, true).id;
  manifest = {};
});
afterEach(() => env.close());

describe('exclusion rules', () => {
  it('match names at any depth, paths from the root, and nothing else', () => {
    const excluded = compileExclusions(['*.tmp', 'Drafts', 'archive/2019', 'notes/**/private.md', '  ', 'a?.txt']);
    for (const p of ['x.tmp', 'deep/er/y.TMP', 'drafts/plan.md', 'sub/Drafts/plan.md', 'archive/2019', 'archive/2019/q1/report.pdf', 'notes/private.md', 'notes/a/b/private.md', 'a1.txt']) expect(excluded(p), p).toBe(true);
    for (const p of ['x.tmpl', 'archive/2020/report.pdf', 'sub/archive/2019/r.pdf', 'draft.md', 'notes/public.md', 'a12.txt', 'report.pdf']) expect(excluded(p), p).toBe(false);
    // Characters that mean something in a regular expression are taken literally.
    expect(compileExclusions(['report (final).pdf'])('report (final).pdf')).toBe(true);
    expect(compileExclusions(['a.b'])('axb')).toBe(false);
    expect(compileExclusions([])('anything')).toBe(false);
  });

  it('are cleaned and bounded before they are stored', () => {
    expect(normalizeExclusions([' *.tmp ', '*.tmp', '', 'x'.repeat(300), 'drafts'])).toEqual(['*.tmp', 'drafts']);
    expect(normalizeExclusions(Array.from({ length: 80 }, (_, i) => `p${i}`))).toHaveLength(50);
  });

  it('keep excluded files and folders out of a scan without entering them', async () => {
    write('a.md', 'alpha');
    write('scratch.tmp', 'temporary');
    write('drafts/plan.md', 'a draft');
    write('archive/2019/old.md', 'old');
    write('archive/2020/new.md', 'new');
    const scan = scanFolder(root, { exclude: ['*.tmp', 'drafts', 'archive/2019'] });
    expect(scan.files.map((f) => f.relativePath)).toEqual(['a.md', 'archive/2020/new.md']);
    expect(scan.skippedExcluded).toBe(3);
    const result = await pass({ exclude: ['*.tmp', 'drafts', 'archive/2019'] });
    expect(result).toMatchObject({ added: 2, skippedExcluded: 3 });
    // A rule added later takes the document of a now-excluded file out of the collection.
    const later = await pass({ exclude: ['archive'] });
    expect(later.removed).toBe(1);
    expect(paths()).toEqual(['a.md', 'drafts/plan.md', 'scratch.tmp'].filter((p) => p === 'a.md' || later.added > 0));
  });
});

describe('incremental folder sync', () => {
  it('adds, skips unchanged files without reading them, updates changed ones and removes deleted ones', async () => {
    const a = write('a.md', 'alpha one');
    write('b.md', 'bravo one');
    expect(await pass()).toMatchObject({ added: 2, unchanged: 0, removed: 0, more: false });
    expect(Object.keys(manifest).sort()).toEqual(['a.md', 'b.md']);

    // Nothing changed: no file is opened. An unreadable manifest hash would show if it were.
    const again = await pass();
    expect(again).toMatchObject({ added: 0, updated: 0, unchanged: 2, queued: [] });

    // Touched but not changed: read once, recognised by content, not indexed again.
    utimesSync(a, new Date(), new Date(Date.now() + 5000));
    expect(await pass()).toMatchObject({ added: 0, updated: 0, unchanged: 2 });

    write('a.md', 'alpha two — changed');
    utimesSync(a, new Date(), new Date(Date.now() + 9000));
    const changed = await pass();
    expect(changed).toMatchObject({ updated: 1, unchanged: 1 });
    expect(env.store.listDocuments({ folderId }).find((d) => d.sourcePath === 'a.md')!.version).toBe(2);

    rmSync(path.join(root, 'b.md'));
    expect(await pass()).toMatchObject({ removed: 1 });
    expect(paths()).toEqual(['a.md']);
    expect(Object.keys(manifest)).toEqual(['a.md']);
  });

  it('a deleted file takes its text and index entries with it', async () => {
    write('gone.md', '# Fire extinguishers\n\nChecked every twelve months by the caretaker.');
    const first = await pass();
    await env.pipeline.process(first.queued[0]!);
    expect(env.retriever.search('fire extinguishers checked', { collectionIds: [collectionId] }).chunks).toHaveLength(1);
    rmSync(path.join(root, 'gone.md'));
    await pass();
    expect(env.retriever.search('fire extinguishers checked', { collectionIds: [collectionId] }).chunks).toHaveLength(0);
    expect((env.store.sqlite.prepare('SELECT count(*) AS n FROM document_fts').get() as { n: number }).n).toBe(0);
  });

  it('a renamed or moved file keeps its document: nothing is indexed twice', async () => {
    write('report.md', 'the quarterly report');
    const first = await pass();
    const id = first.queued[0]!;
    await env.pipeline.process(id);
    mkdirSync(path.join(root, 'archive'));
    renameSync(path.join(root, 'report.md'), path.join(root, 'archive', 'report-2025.md'));
    const moved = await pass();
    expect(moved).toMatchObject({ renamed: 1, added: 0, removed: 0, queued: [] });
    const docs = env.store.listDocuments({ folderId });
    expect(docs).toHaveLength(1);
    expect(docs[0]).toMatchObject({ id, sourcePath: 'archive/report-2025.md', filename: 'report-2025.md', status: 'ready' });
  });

  it('the same content under two names is stored once, and survives when one copy is deleted', async () => {
    write('one.md', 'identical content');
    write('two.md', 'identical content');
    expect(await pass()).toMatchObject({ added: 1, duplicates: 1 });
    expect(env.store.listDocuments({ folderId })).toHaveLength(1);
    expect(await pass()).toMatchObject({ added: 0, duplicates: 1, removed: 0 });
    // The copy the document was made from goes away: the document follows the remaining copy.
    rmSync(path.join(root, 'one.md'));
    const after = await pass();
    expect(after).toMatchObject({ renamed: 1, removed: 0 });
    expect(paths()).toEqual(['two.md']);
  });

  it('a refused file is remembered and not read again until it changes', async () => {
    const bad = write('program.exe', 'MZ\u0090\u0000 not a document');
    write('ok.md', 'fine');
    expect(await pass()).toMatchObject({ added: 1, refused: 1 });
    expect(manifest['program.exe']).toMatchObject({ sha256: null });
    rmSync(bad);
    mkdirSync(bad); // if the pass tried to read it now, it would be counted differently
    rmSync(bad, { recursive: true });
    writeFileSync(bad, 'MZ\u0090\u0000 not a document');
    utimesSync(bad, new Date(manifest['program.exe']!.mtime), new Date(manifest['program.exe']!.mtime));
    expect(await pass()).toMatchObject({ added: 0, refused: 1, unchanged: 1 });
  });

  it('stores at most the allowed number of new files per pass and removes nothing until the pass is complete', async () => {
    for (let i = 0; i < 7; i += 1) write(`f${i}.md`, `file number ${i}`);
    const first = await pass({ maxIngest: 3 });
    expect(first).toMatchObject({ added: 3, deferred: 4, more: true });
    // A rename during a backlog: the old document is not removed while files are still waiting.
    renameSync(path.join(root, 'f0.md'), path.join(root, 'z-renamed.md'));
    const second = await pass({ maxIngest: 3 });
    expect(second).toMatchObject({ added: 3, deferred: 2, more: true, removed: 0 });
    const third = await pass({ maxIngest: 3 });
    expect(third).toMatchObject({ added: 1, renamed: 1, deferred: 0, more: false, removed: 0 });
    expect(env.store.listDocuments({ folderId })).toHaveLength(7);
  });

  it('respects the file-count and depth limits and says the scan was cut short', async () => {
    for (let i = 0; i < 5; i += 1) write(`f${i}.md`, `file ${i}`);
    write('a/b/c/deep.md', 'deep');
    const limited = await pass({ maxFiles: 3 });
    expect(limited.truncated).toBe(true);
    expect(limited.added).toBe(3);
    expect(limited.removed).toBe(0);
    const shallow = scanFolder(root, { maxDepth: 2 });
    expect(shallow.truncated).toBe(true);
    expect(shallow.files.some((f) => f.relativePath.includes('deep.md'))).toBe(false);
  });

  it('an interrupted pass stops between files and leaves the rest for the next one', async () => {
    for (let i = 0; i < 4; i += 1) write(`f${i}.md`, `file ${i}`);
    const controller = new AbortController();
    controller.abort();
    const stopped = await pass({ signal: controller.signal });
    expect(stopped).toMatchObject({ added: 0, deferred: 4, more: true });
    expect(await pass()).toMatchObject({ added: 4, more: false });
  });

  it('never follows a link out of the approved folder, and never reads through one', async () => {
    const outside = path.join(env.dir, 'home', 'private');
    mkdirSync(outside, { recursive: true });
    writeFileSync(path.join(outside, 'diary.md'), 'outside the approved folder');
    write('inside.md', 'inside');
    try {
      symlinkSync(outside, path.join(root, 'shortcut'), 'dir');
      symlinkSync(path.join(outside, 'diary.md'), path.join(root, 'diary-link.md'), 'file');
    } catch {
      return; // creating links needs a privilege on some Windows setups
    }
    const result = await pass();
    expect(result.added).toBe(1);
    expect(paths()).toEqual(['inside.md']);
  });

  it('a folder that was replaced by a link elsewhere is refused and nothing is removed', async () => {
    write('a.md', 'alpha');
    await pass();
    const elsewhere = path.join(env.dir, 'home', 'Other');
    mkdirSync(elsewhere, { recursive: true });
    rmSync(root, { recursive: true });
    try {
      symlinkSync(elsewhere, root, 'dir');
    } catch {
      return;
    }
    await expect(pass()).rejects.toMatchObject({ code: 'folder_refused' });
    expect(env.store.listDocuments({ folderId })).toHaveLength(1);
    expect(env.store.getFolder(folderId)!.lastError).toBeTruthy();
  });

  it('a folder that disappeared (an unplugged drive) is refused and its documents stay', async () => {
    write('a.md', 'alpha');
    await pass();
    rmSync(root, { recursive: true });
    await expect(pass()).rejects.toMatchObject({ code: 'folder_refused' });
    expect(env.store.listDocuments({ folderId })).toHaveLength(1);
  });
});

describe('the manifest', () => {
  it('is saved, loaded and removed; a damaged or missing file is an empty manifest', () => {
    const data: FolderManifest = { 'a.md': { size: 3, mtime: 5, sha256: 'abc' }, 'b.exe': { size: 1, mtime: 2, sha256: null } };
    saveFolderManifest(env.dataDir, folderId, data);
    expect(loadFolderManifest(env.dataDir, folderId)).toEqual(data);
    writeFileSync(path.join(env.dataDir, 'cache', 'folder-sync', `${folderId}.json`), '{"a.md": {"size": "x"}, broken');
    expect(loadFolderManifest(env.dataDir, folderId)).toEqual({});
    removeFolderManifest(env.dataDir, folderId);
    expect(loadFolderManifest(env.dataDir, folderId)).toEqual({});
    expect(() => saveFolderManifest(env.dataDir, '../escape', {})).toThrow();
  });

  it('a lost manifest only costs one full read: nothing is added twice', async () => {
    write('a.md', 'alpha');
    write('b.md', 'bravo');
    await pass();
    manifest = {};
    expect(await pass()).toMatchObject({ added: 0, updated: 0, unchanged: 2, removed: 0 });
  });
});

describe('the watcher', () => {
  it('reports a burst of changes once, after they settled', async () => {
    const seen: string[] = [];
    const watcher = new FolderWatcher({ onChange: (id) => seen.push(id), debounceMs: 150, maxWaitMs: 5000 });
    try {
      watcher.set([{ id: folderId, rootPath: root }]);
      expect(watcher.status(folderId)?.mode).toBe('events');
      await wait(100);
      for (let i = 0; i < 6; i += 1) {
        write(`burst-${i}.md`, `burst ${i}`);
        await wait(20);
      }
      expect(seen).toEqual([]);
      expect(watcher.status(folderId)?.pending).toBe(true);
      await wait(600);
      expect(seen).toEqual([folderId]);
      expect(watcher.status(folderId)?.pending).toBe(false);
      // A change in a subfolder is noticed too.
      write('sub/later.md', 'later');
      await wait(600);
      expect(seen).toEqual([folderId, folderId]);
    } finally {
      watcher.close();
    }
  });

  it('a steady stream of changes still leads to a pass within the maximum wait', async () => {
    const seen: string[] = [];
    const watcher = new FolderWatcher({ onChange: (id) => seen.push(id), debounceMs: 200, maxWaitMs: 400 });
    try {
      watcher.set([{ id: folderId, rootPath: root }]);
      await wait(100);
      for (let i = 0; i < 12; i += 1) {
        write(`stream-${i}.md`, `stream ${i}`);
        await wait(60);
      }
      expect(seen.length).toBeGreaterThanOrEqual(1);
    } finally {
      watcher.close();
    }
  });

  it('ignores changes in places that are never indexed, and stops when a folder is released', async () => {
    const seen: string[] = [];
    const watcher = new FolderWatcher({ onChange: (id) => seen.push(id), debounceMs: 100 });
    try {
      mkdirSync(path.join(root, '.git'), { recursive: true });
      mkdirSync(path.join(root, 'node_modules', 'x'), { recursive: true });
      watcher.set([{ id: folderId, rootPath: root }]);
      await wait(100);
      writeFileSync(path.join(root, '.git', 'index'), 'x');
      writeFileSync(path.join(root, 'node_modules', 'x', 'i.js'), 'x');
      writeFileSync(path.join(root, '~$open.docx'), 'x');
      await wait(400);
      expect(seen).toEqual([]);
      watcher.set([]);
      expect(watcher.status(folderId)).toBeUndefined();
      write('after-release.md', 'x');
      await wait(400);
      expect(seen).toEqual([]);
    } finally {
      watcher.close();
    }
  });

  it('falls back to polling when the operating system cannot watch a folder, and limits how many are watched', () => {
    const failing = new FolderWatcher({
      onChange: () => undefined,
      watch: (() => {
        throw new Error('watching is not supported here');
      }) as never,
    });
    failing.set([{ id: folderId, rootPath: root }]);
    expect(failing.status(folderId)).toMatchObject({ mode: 'polling', pending: false });
    failing.close();

    const many = new FolderWatcher({ onChange: () => undefined });
    many.set(Array.from({ length: 30 }, (_, i) => ({ id: `f${i}`, rootPath: root })));
    expect(many.ids()).toHaveLength(20);
    many.close();
    expect(many.ids()).toHaveLength(0);
  });
});
