import { existsSync, mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { closeProcessDatabase, resetProcessState } from '../processState';

// Optional folder watching as the application wires it: off by default,
// switched on per approved folder, run as jobs in the durable queue,
// paused and resumed, and picked up again after a restart. Real SQLite and
// real files in a temporary folder; no model and no network.
describe('folder watching', () => {
  let dir: string;
  let dataDir: string;
  let root: string;
  let collectionId: string;
  let folderId: string;
  const saved = { ...process.env };

  const write = (relative: string, content: string) => {
    const full = path.join(root, relative);
    mkdirSync(path.dirname(full), { recursive: true });
    writeFileSync(full, content);
  };
  const mods = async () => ({ sync: await import('../folderSync'), jobs: await import('../jobs'), knowledge: await import('../knowledge') });
  const pending = async () => {
    const { jobs, sync } = await mods();
    return jobs.getJobQueue().list('pending').filter((j) => j.type === sync.JOB_SYNC_FOLDER);
  };
  /** Runs the waiting pass for the folder now, as the job runner would when it is due. */
  const runPending = async () => {
    const { sync } = await mods();
    const waiting = await pending();
    for (const job of waiting) await sync.syncFolderJob(job);
    const { jobs } = await mods();
    jobs.getJobQueue().removePending(waiting.map((j) => j.dedupeKey!));
    return waiting.length;
  };
  const sourcePaths = async () => {
    const { knowledge } = await mods();
    return knowledge
      .getDocumentStore()
      .listDocuments({ folderId })
      .map((d) => d.sourcePath)
      .sort();
  };

  beforeAll(async () => {
    dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'cortexchat-folderwatch-')));
    dataDir = path.join(dir, 'data');
    root = path.join(dir, 'kb');
    mkdirSync(dataDir);
    mkdirSync(root);
    process.env.DATABASE_PATH = path.join(dataDir, 'k.sqlite');
    process.env.DB_MIGRATIONS_DIR = path.resolve(__dirname, '../../../../../packages/db/drizzle');
    process.env.OLLAMA_BASE_URL = 'http://127.0.0.1:9';
    // On Windows the temporary folder is inside AppData, which the folder policy refuses (it holds
    // credentials and browser data); the test's home folder is its own temporary folder instead.
    process.env.USERPROFILE = dir;
    process.env.HOME = dir;
    for (const name of ['CORTEXCHAT_LOCAL_ONLY', 'OPENAI_API_KEY', 'ANTHROPIC_API_KEY', 'OPENROUTER_API_KEY']) delete process.env[name];
    resetProcessState();
    const { knowledge, jobs, sync } = await mods();
    collectionId = knowledge.getDocumentStore().createCollection({ name: 'Watched' }).id;
    folderId = knowledge.getDocumentStore().addFolder(collectionId, root, true).id;
    // The queue hooks without the rest of the start-up work (model warm-up, timers).
    sync.startFolderWatching({
      enqueue: (id, delayMs) => jobs.getJobQueue().enqueue({ type: sync.JOB_SYNC_FOLDER, dedupeKey: `${sync.JOB_SYNC_FOLDER}:${id}`, payload: { folderId: id }, runAfter: Date.now() + delayMs }),
      removePending: (ids) => jobs.getJobQueue().removePending(ids.map((id) => `${sync.JOB_SYNC_FOLDER}:${id}`)),
    });
  });
  afterAll(async () => {
    const { sync } = await mods();
    sync.stopFolderWatching();
    closeProcessDatabase();
    resetProcessState();
    process.env = saved;
    if (existsSync(dir)) rmSync(dir, { recursive: true, force: true });
  });

  it('is off by default: an approved folder is not watched and no pass is queued', async () => {
    const { sync } = await mods();
    write('a.md', 'alpha');
    expect(sync.getFolderWatchSettings()).toEqual({ paused: false, folders: {} });
    expect(sync.folderWatchStatus(folderId)).toMatchObject({ watch: false, exclude: [], mode: 'off' });
    expect(await pending()).toHaveLength(0);
    expect(sync.folderWatchOverview()).toMatchObject({ paused: false, watchedCount: 0 });
    // A pass queued for a folder that is not switched on does nothing.
    await sync.syncFolderJob({ payload: { folderId } } as never);
    expect(await sourcePaths()).toEqual([]);
  });

  it('switching a folder on watches it and queues one pass; the pass indexes incrementally', async () => {
    const { sync } = await mods();
    expect(sync.setFolderOptions(folderId, { watch: true })).toEqual({ watch: true, exclude: [] });
    expect(sync.folderWatchStatus(folderId)).toMatchObject({ watch: true, mode: 'events' });
    // Asking twice does not queue twice.
    sync.requestFolderSync(folderId);
    expect(await pending()).toHaveLength(1);
    expect(await runPending()).toBe(1);
    expect(await sourcePaths()).toEqual(['a.md']);
    expect(existsSync(path.join(dataDir, 'cache', 'folder-sync', `${folderId}.json`))).toBe(true);

    write('b.md', 'bravo');
    renameSync(path.join(root, 'a.md'), path.join(root, 'a-renamed.md'));
    sync.requestFolderSync(folderId);
    await runPending();
    expect(await sourcePaths()).toEqual(['a-renamed.md', 'b.md']);
    const { knowledge } = await mods();
    expect(knowledge.getDocumentStore().getFolder(folderId)!.lastResult).toMatchObject({ added: 1, renamed: 1, removed: 0 });
  });

  it('a change on disk is noticed and queued after it settled', async () => {
    write('c.md', 'charlie');
    const deadline = Date.now() + 8000;
    while ((await pending()).length === 0 && Date.now() < deadline) await new Promise((r) => setTimeout(r, 100));
    expect(await pending()).toHaveLength(1);
    await runPending();
    expect(await sourcePaths()).toEqual(['a-renamed.md', 'b.md', 'c.md']);
  }, 15_000);

  it('exclusion rules apply to background passes and to a pass the user asks for', async () => {
    const { sync } = await mods();
    const { syncFolderNow } = await import('../knowledgeApi');
    write('drafts/plan.md', 'a draft');
    sync.setFolderOptions(folderId, { exclude: ['drafts', '*.tmp', 'drafts'] });
    expect(sync.folderOptions(folderId).exclude).toEqual(['drafts', '*.tmp']);
    await runPending();
    expect(await sourcePaths()).toEqual(['a-renamed.md', 'b.md', 'c.md']);
    write('scratch.tmp', 'temporary');
    const manual = await syncFolderNow(folderId);
    expect(manual).toMatchObject({ added: 0, skippedExcluded: 2 });
    expect(manual).not.toHaveProperty('manifest');
  });

  it('pause stops watching and drops waiting passes; resume catches up', async () => {
    const { sync } = await mods();
    sync.requestFolderSync(folderId);
    sync.setFolderWatchPaused(true);
    expect(await pending()).toHaveLength(0);
    expect(sync.folderWatchStatus(folderId)).toMatchObject({ watch: true, mode: 'off' });
    write('d.md', 'delta');
    await new Promise((r) => setTimeout(r, 2600));
    expect(await pending()).toHaveLength(0);
    // A pass that slipped through while paused does nothing.
    await sync.syncFolderJob({ payload: { folderId } } as never);
    expect(await sourcePaths()).not.toContain('d.md');

    sync.setFolderWatchPaused(false);
    expect(sync.folderWatchStatus(folderId).mode).toBe('events');
    expect(await pending()).toHaveLength(1);
    await runPending();
    expect(await sourcePaths()).toContain('d.md');
  }, 15_000);

  it('the pause for all background work pauses folder passes too', async () => {
    const { sync } = await mods();
    const runtime = await import('../runtime');
    runtime.updateSettings({ backgroundPaused: true });
    write('e.md', 'echo');
    await sync.syncFolderJob({ payload: { folderId } } as never);
    expect(await sourcePaths()).not.toContain('e.md');
    runtime.updateSettings({ backgroundPaused: false });
    await sync.syncFolderJob({ payload: { folderId } } as never);
    expect(await sourcePaths()).toContain('e.md');
  });

  it('after a restart the settings are still there and a catch-up pass is queued', async () => {
    const before = await mods();
    before.sync.stopFolderWatching();
    before.jobs.getJobQueue().removePending([`${before.sync.JOB_SYNC_FOLDER}:${folderId}`]);
    rmSync(path.join(root, 'b.md')); // changed while the application was closed
    resetProcessState();
    const { sync, jobs } = await mods();
    expect(sync.folderOptions(folderId)).toEqual({ watch: true, exclude: ['drafts', '*.tmp'] });
    sync.startFolderWatching({
      enqueue: (id, delayMs) => jobs.getJobQueue().enqueue({ type: sync.JOB_SYNC_FOLDER, dedupeKey: `${sync.JOB_SYNC_FOLDER}:${id}`, payload: { folderId: id }, runAfter: Date.now() + delayMs }),
      removePending: (ids) => jobs.getJobQueue().removePending(ids.map((id) => `${sync.JOB_SYNC_FOLDER}:${id}`)),
    });
    expect(sync.folderWatchStatus(folderId).mode).toBe('events');
    expect(await pending()).toHaveLength(1);
    await runPending();
    expect(await sourcePaths()).not.toContain('b.md');
  });

  it('a folder that became unreadable is recorded, not retried in a loop, and loses nothing', async () => {
    const { sync, knowledge } = await mods();
    const count = (await sourcePaths()).length;
    renameSync(root, `${root}-unplugged`);
    await expect(sync.syncFolderJob({ payload: { folderId } } as never)).resolves.toBeUndefined();
    expect(knowledge.getDocumentStore().getFolder(folderId)!.lastError).toBeTruthy();
    expect(await sourcePaths()).toHaveLength(count);
    renameSync(`${root}-unplugged`, root);
  });

  it('withdrawing the approval removes the switch, the rules, the cache and waiting passes', async () => {
    const { sync, knowledge } = await mods();
    sync.requestFolderSync(folderId);
    knowledge.getDocumentStore().removeFolder(folderId, false);
    sync.forgetFolder(folderId);
    expect(sync.getFolderWatchSettings().folders).toEqual({});
    expect(await pending()).toHaveLength(0);
    expect(existsSync(path.join(dataDir, 'cache', 'folder-sync', `${folderId}.json`))).toBe(false);
    expect(sync.folderWatchStatus(folderId)).toMatchObject({ watch: false, mode: 'off' });
  });

  it('settings left behind by a deleted collection are cleaned up, and at most 20 folders are watched', async () => {
    const { sync, knowledge } = await mods();
    const store = knowledge.getDocumentStore();
    const other = store.createCollection({ name: 'Other' }).id;
    const ids: string[] = [];
    for (let i = 0; i < 21; i += 1) {
      const sub = path.join(dir, `many-${i}`);
      mkdirSync(sub);
      ids.push(store.addFolder(other, sub, true).id);
    }
    for (const id of ids.slice(0, 20)) sync.setFolderOptions(id, { watch: true });
    expect(() => sync.setFolderOptions(ids[20]!, { watch: true })).toThrow(/At most 20/);
    store.deleteCollection(other);
    sync.reconcileFolderWatching();
    expect(sync.getFolderWatchSettings().folders).toEqual({});
    expect(sync.folderWatchOverview().watchedCount).toBe(0);
  });
});
