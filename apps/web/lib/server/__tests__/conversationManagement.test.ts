import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { conversationSummaries, conversations, listAllConversationMessages, listConversationMessages, memoryItems, memorySources, messages } from '@cortexchat/db';
import { recallMessages } from '@cortexchat/memory';
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { closeProcessDatabase, resetProcessState } from '../processState';

/**
 * Conversation management against the real route handlers and a real
 * SQLite file: archive, folders, bulk actions, delete with undo, versions
 * and branches, titles, export and import, and search. No model is
 * reachable (fetch fails, as with no runtime installed).
 */
describe('conversation management', () => {
  let dir: string;
  const saved = { ...process.env };
  type Db = ReturnType<(typeof import('../db'))['getDb']>;
  let db: Db;
  let jobs: typeof import('../jobs');
  let memory: typeof import('../memory');
  let lib: typeof import('../conversations');
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- route modules of different shapes, loaded after the test database is set
  const routes: Record<string, any> = {};

  beforeAll(async () => {
    dir = mkdtempSync(path.join(tmpdir(), 'cortexchat-convmgmt-'));
    process.env.DATABASE_PATH = path.join(dir, 'c.sqlite');
    process.env.DB_MIGRATIONS_DIR = path.resolve(__dirname, '../../../../../packages/db/drizzle');
    vi.stubGlobal('fetch', async () => {
      throw new Error('no network in tests');
    });
    resetProcessState();
    vi.resetModules();
    jobs = await import('../jobs');
    db = (await import('../db')).getDb();
    memory = await import('../memory');
    lib = await import('../conversations');
    const base = '../../../app/api';
    routes.list = await import(`${base}/conversations/route`);
    routes.one = await import(`${base}/conversations/[id]/route`);
    routes.restore = await import(`${base}/conversations/[id]/restore/route`);
    routes.preview = await import(`${base}/conversations/[id]/delete-preview/route`);
    routes.branch = await import(`${base}/conversations/[id]/branch/route`);
    routes.export = await import(`${base}/conversations/[id]/export/route`);
    routes.exportAll = await import(`${base}/conversations/export/route`);
    routes.import = await import(`${base}/conversations/import/route`);
    routes.bulk = await import(`${base}/conversations/bulk/route`);
    routes.edit = await import(`${base}/conversations/[id]/messages/[mid]/edit/route`);
    routes.regenerate = await import(`${base}/conversations/[id]/messages/[mid]/regenerate/route`);
    routes.versions = await import(`${base}/conversations/[id]/messages/[mid]/versions/route`);
    routes.activate = await import(`${base}/conversations/[id]/messages/[mid]/versions/[vid]/activate/route`);
    routes.folders = await import(`${base}/conversation-folders/route`);
    routes.folder = await import(`${base}/conversation-folders/[id]/route`);
    routes.search = await import(`${base}/search/route`);
    routes.chat = await import(`${base}/chat/route`);
  });
  afterAll(() => {
    vi.unstubAllGlobals();
    closeProcessDatabase();
    resetProcessState();
    process.env = saved;
    if (existsSync(dir)) rmSync(dir, { recursive: true, force: true });
  });

  const req = (url: string, method = 'GET', body?: unknown) =>
    new Request(`http://localhost${url}`, { method, ...(body !== undefined ? { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {}) });
  const ctx = <T extends object>(params: T) => ({ params: Promise.resolve(params) });
  const count = (table: string, where = '1=1') => (db.get(sql.raw(`SELECT count(*) AS n FROM ${table} WHERE ${where}`)) as { n: number }).n;

  let clock = Date.now() - 100_000;
  function conversation(extra: Partial<typeof conversations.$inferInsert> = {}, texts: string[] = ['The zebra-crossing plan', 'Understood, zebra-crossing noted']) {
    const id = randomUUID();
    const at = clock;
    db.insert(conversations).values({ id, title: 'Chat', createdAt: at, updatedAt: at, ...extra }).run();
    const ids: string[] = [];
    texts.forEach((content, i) => {
      const mid = randomUUID();
      db.insert(messages).values({ id: mid, conversationId: id, role: i % 2 === 0 ? 'user' : 'assistant', content, createdAt: clock++, parentId: ids[i - 1] ?? null }).run();
      ids.push(mid);
    });
    return { id, ids };
  }
  const listIds = async (query = '') => ((await (await routes.list.GET(req(`/api/conversations${query}`))).json()) as Array<{ id: string }>).map((c) => c.id);
  const search = async (query: string) => (await (await routes.search.GET(req(`/api/search?${query}`))).json()) as { results: Record<string, { items: Array<{ id: string; snippet: string; ranges: number[][]; href: string; detail: Record<string, unknown> }>; hasMore: boolean }> };

  it('archives and unarchives; an archived conversation leaves the ordinary list but is still found by search', async () => {
    const c = conversation({ title: 'Quarterly walrus report' });
    await routes.one.PATCH(req(`/api/conversations/${c.id}`, 'PATCH', { archived: true }), ctx({ id: c.id }));
    expect(await listIds()).not.toContain(c.id);
    expect(await listIds('?view=archived')).toContain(c.id);
    expect((await search('q=walrus&types=conversation')).results.conversation!.items.map((i) => i.id)).toEqual([c.id]);
    expect((await search('q=walrus&types=conversation&archived=0')).results.conversation!.items).toEqual([]);
    await routes.one.PATCH(req(`/api/conversations/${c.id}`, 'PATCH', { archived: false }), ctx({ id: c.id }));
    expect(await listIds()).toContain(c.id);
  });

  it('folders: create, rename, order, assign, and deleting a folder keeps its conversations', async () => {
    const a = (await (await routes.folders.POST(req('/api/conversation-folders', 'POST', { name: 'Work' }))).json()) as { id: string };
    const b = (await (await routes.folders.POST(req('/api/conversation-folders', 'POST', { name: 'Home' }))).json()) as { id: string };
    const c = conversation();
    await routes.one.PATCH(req(`/api/conversations/${c.id}`, 'PATCH', { folderId: a.id }), ctx({ id: c.id }));
    expect(await listIds(`?folder=${a.id}`)).toEqual([c.id]);
    await routes.folder.PATCH(req(`/api/conversation-folders/${a.id}`, 'PATCH', { name: 'Job' }), ctx({ id: a.id }));
    const ordered = (await (await routes.folders.PATCH(req('/api/conversation-folders', 'PATCH', { order: [b.id, a.id] }))).json()) as { folders: Array<{ id: string; name: string; conversations: number }> };
    expect(ordered.folders.map((f) => [f.name, f.conversations])).toEqual([['Home', 0], ['Job', 1]]);
    await routes.folder.DELETE(req(`/api/conversation-folders/${a.id}`, 'DELETE'), ctx({ id: a.id }));
    expect(db.select().from(conversations).where(eq(conversations.id, c.id)).get()?.folderId).toBeNull();
  });

  it('a deleted conversation is hidden at once from lists, reading, search, recall, chat and extraction — and comes back unchanged on undo', async () => {
    const c = conversation({ title: 'Okapi notes' }, ['The okapi budget is 400 euros', 'Noted: okapi budget 400 euros']);
    const other = conversation();
    db.insert(conversationSummaries).values({ id: randomUUID(), conversationId: c.id, level: 0, seq: 0, content: 's', firstMessageId: c.ids[0]!, lastMessageId: c.ids[1]!, lastMessageCreatedAt: clock, messageCount: 2, createdAt: clock }).run();
    jobs.getJobQueue().enqueue({ type: jobs.JOB_SUMMARIZE, dedupeKey: `summarize:${c.id}`, payload: { conversationId: c.id }, runAfter: Date.now() + 3_600_000 });
    const recall = () => recallMessages(db, { text: 'okapi budget', ownerId: 'local', conversationId: other.id, acrossConversations: true }).length;
    expect(recall()).toBeGreaterThan(0);

    const res = (await (await routes.one.DELETE(req(`/api/conversations/${c.id}`, 'DELETE'), ctx({ id: c.id }))).json()) as { undoUntil: number };
    expect(res.undoUntil).toBeGreaterThan(Date.now());
    expect(await listIds('?view=all')).not.toContain(c.id);
    expect(await listIds('?view=trash')).toContain(c.id);
    expect((await routes.one.GET(req(`/api/conversations/${c.id}`), ctx({ id: c.id }))).status).toBe(404);
    expect((await search('q=okapi')).results.message!.items).toEqual([]);
    expect((await search('q=okapi')).results.conversation!.items).toEqual([]);
    expect(recall()).toBe(0);
    expect((await routes.chat.POST(req('/api/chat', 'POST', { conversationId: c.id, message: 'hello' }))).status).toBe(404);
    expect((await routes.export.GET(req(`/api/conversations/${c.id}/export`), ctx({ id: c.id }))).status).toBe(404);
    expect(count('jobs', `dedupe_key = 'summarize:${c.id}' AND status = 'pending'`)).toBe(0);
    // Still stored: nothing is gone before the undo period ends.
    expect(count('messages', `conversation_id = '${c.id}'`)).toBe(2);
    expect(jobs.purgeDeletedConversations()).toBe(0);

    expect((await routes.restore.POST(req(`/api/conversations/${c.id}/restore`, 'POST'), ctx({ id: c.id }))).status).toBe(200);
    expect(await listIds()).toContain(c.id);
    expect(recall()).toBeGreaterThan(0);
    expect(count('conversation_summaries', `conversation_id = '${c.id}'`)).toBe(1);
    expect((await routes.restore.POST(req(`/api/conversations/${c.id}/restore`, 'POST'), ctx({ id: c.id }))).status).toBe(404);
  });

  it('after the undo period the conversation is removed with its messages, index entries and summaries; memories stay unless asked', async () => {
    const mem = (conversationId: string, extraSource?: string) => {
      const id = randomUUID();
      db.insert(memoryItems).values({ id, kind: 'fact', content: `fact ${id}`, createdAt: 1, lastAccessedAt: 1, score: 0.5, conversationId, createdBy: 'extraction' } as typeof memoryItems.$inferInsert).run();
      db.insert(memorySources).values({ id: randomUUID(), memoryId: id, conversationId, createdAt: 1 }).run();
      if (extraSource) db.insert(memorySources).values({ id: randomUUID(), memoryId: id, conversationId: extraSource, createdAt: 1 }).run();
      return id;
    };
    const elsewhere = conversation();
    const keep = conversation({}, ['The quokka launch is in May', 'ok']);
    const keptMemory = mem(keep.id);
    await routes.one.DELETE(req(`/api/conversations/${keep.id}`, 'DELETE'), ctx({ id: keep.id }));
    expect(jobs.purgeDeletedConversations(Date.now() + jobs.CONVERSATION_UNDO_MS + 1)).toBeGreaterThanOrEqual(1);
    expect(count('conversations', `id = '${keep.id}'`)).toBe(0);
    expect(count('messages', `conversation_id = '${keep.id}'`)).toBe(0);
    expect(count('message_fts', `message_fts MATCH 'quokka'`)).toBe(0);
    expect(await memory.getMemoryStore().get(keptMemory)).toBeTruthy();

    const drop = conversation();
    const only = mem(drop.id);
    const shared = mem(drop.id, elsewhere.id);
    const preview = (await (await routes.preview.GET(req(`/api/conversations/${drop.id}/delete-preview`), ctx({ id: drop.id }))).json()) as { removed: { messages: number }; memories: { onlyFromThisConversation: number; alsoFromElsewhere: number; keptByDefault: boolean }; undoSeconds: number };
    expect(preview).toMatchObject({ removed: { messages: 2 }, memories: { onlyFromThisConversation: 1, alsoFromElsewhere: 1, keptByDefault: true }, undoSeconds: 600 });
    const res = (await (await routes.one.DELETE(req(`/api/conversations/${drop.id}?mode=now&memories=1`, 'DELETE'), ctx({ id: drop.id }))).json()) as { deletedMemories: number; undoUntil: number | null };
    expect(res).toMatchObject({ deletedMemories: 1, undoUntil: null });
    expect(await memory.getMemoryStore().get(only)).toBeUndefined();
    expect(await memory.getMemoryStore().get(shared)).toBeTruthy();
  });

  it('a temporary conversation is never kept for undo', async () => {
    const t = conversation({ temporary: true });
    const res = (await (await routes.one.DELETE(req(`/api/conversations/${t.id}`, 'DELETE'), ctx({ id: t.id }))).json()) as { undoUntil: number | null };
    expect(res.undoUntil).toBeNull();
    expect(count('conversations', `id = '${t.id}'`)).toBe(0);
  });

  it('bulk actions report what was done and what was skipped', async () => {
    const a = conversation();
    const b = conversation();
    const res = (await (await routes.bulk.POST(req('/api/conversations/bulk', 'POST', { ids: [a.id, b.id, 'missing'], action: 'archive' }))).json()) as { affected: number; skipped: unknown[] };
    expect(res).toMatchObject({ affected: 2, skipped: [{ id: 'missing', reason: 'not_found' }] });
    const del = (await (await routes.bulk.POST(req('/api/conversations/bulk', 'POST', { ids: [a.id, b.id], action: 'delete' }))).json()) as { undoUntil: number };
    expect(del.undoUntil).toBeGreaterThan(Date.now());
    expect(await listIds('?view=all')).not.toContain(a.id);
    await routes.bulk.POST(req('/api/conversations/bulk', 'POST', { ids: [a.id], action: 'restore' }));
    expect(await listIds('?view=all')).toContain(a.id);
    expect((await routes.bulk.POST(req('/api/conversations/bulk', 'POST', { ids: Array.from({ length: 201 }, (_, i) => `x${i}`), action: 'pin' }))).status).toBe(400);
  });

  it('editing a message stores a new version and keeps the original and what followed it', async () => {
    const c = conversation({}, ['What is a lemur?', 'A primate.', 'And a loris?', 'Also a primate.']);
    const res = await routes.edit.POST(req(`/api/conversations/${c.id}/messages/${c.ids[2]}/edit`, 'POST', { content: 'And a tarsier?', reply: false }), ctx({ id: c.id, mid: c.ids[2]! }));
    const { messageId } = (await res.json()) as { messageId: string };
    expect(listConversationMessages(db, c.id).map((m) => m.content)).toEqual(['What is a lemur?', 'A primate.', 'And a tarsier?']);
    expect(listAllConversationMessages(db, c.id)).toHaveLength(5);
    const versions = (await (await routes.versions.GET(req('/x'), ctx({ id: c.id, mid: messageId }))).json()) as { versions: Array<{ id: string; active: boolean; preview: string }>; activeId: string };
    expect(versions.versions.map((v) => [v.preview, v.active])).toEqual([['And a loris?', false], ['And a tarsier?', true]]);
    // The replaced version is not searched or recalled.
    expect((await search('q=loris&types=message')).results.message!.items).toEqual([]);
    const view = (await (await routes.one.GET(req('/x'), ctx({ id: c.id }))).json()) as { versions: Record<string, { index: number; count: number }> };
    expect(view.versions[messageId]).toEqual({ index: 2, count: 2 });

    await routes.activate.POST(req('/x', 'POST'), ctx({ id: c.id, mid: messageId, vid: c.ids[2]! }));
    expect(listConversationMessages(db, c.id).map((m) => m.content)).toEqual(['What is a lemur?', 'A primate.', 'And a loris?', 'Also a primate.']);
    expect((await routes.activate.POST(req('/x', 'POST'), ctx({ id: c.id, mid: messageId, vid: c.ids[0]! }))).status).toBe(404);
    // Only the user's own, shown messages can be edited.
    expect((await routes.edit.POST(req('/x', 'POST', { content: 'x', reply: false }), ctx({ id: c.id, mid: c.ids[1]! }))).status).toBe(400);
    expect((await routes.edit.POST(req('/x', 'POST', { content: 'x', reply: false }), ctx({ id: c.id, mid: messageId }))).status).toBe(409);
  });

  it('asking for another reply never deletes the earlier one, even when no model answers', async () => {
    const c = conversation({}, ['Name a marsupial', 'Wombat.']);
    for (const call of [
      () => routes.regenerate.POST(req('/x', 'POST'), ctx({ id: c.id, mid: c.ids[1]! })),
      () => routes.chat.POST(req('/api/chat', 'POST', { conversationId: c.id, regenerate: true })),
    ]) {
      const res = (await call()) as Response;
      expect(res.status).toBe(200);
      const events = (await res.text()).trim().split('\n').map((l) => JSON.parse(l) as { type: string });
      expect(events.some((e) => e.type === 'error')).toBe(true);
      const stored = listAllConversationMessages(db, c.id);
      expect(stored.find((m) => m.id === c.ids[1])).toMatchObject({ content: 'Wombat.', active: false });
      expect(listConversationMessages(db, c.id).map((m) => m.id)).toEqual([c.ids[0]]);
      // Showing it again restores the conversation as it was.
      await routes.activate.POST(req('/x', 'POST'), ctx({ id: c.id, mid: c.ids[1]!, vid: c.ids[1]! }));
      expect(listConversationMessages(db, c.id).map((m) => m.content)).toEqual(['Name a marsupial', 'Wombat.']);
    }
  });

  it('a branch copies the shown path into a new conversation and is not read for memories again', async () => {
    const c = conversation({ title: 'Numbat' }, ['one', 'two', 'three', 'four']);
    const res = await routes.branch.POST(req('/x', 'POST', { messageId: c.ids[1] }), ctx({ id: c.id }));
    expect(res.status).toBe(201);
    const branch = (await res.json()) as { id: string; messages: number; attachmentsCarried: boolean };
    expect(branch).toMatchObject({ messages: 2, attachmentsCarried: false });
    const copied = listConversationMessages(db, branch.id);
    expect(copied.map((m) => m.content)).toEqual(['one', 'two']);
    expect(copied[1]!.parentId).toBe(copied[0]!.id);
    const row = db.select().from(conversations).where(eq(conversations.id, branch.id)).get()!;
    expect(row).toMatchObject({ title: 'Numbat (branch)', forkedFromConversationId: c.id, forkedFromMessageId: c.ids[1], extractedThroughId: copied[1]!.id, extractedThroughAt: copied[1]!.createdAt });
    expect(listConversationMessages(db, c.id)).toHaveLength(4);
    expect((await routes.branch.POST(req('/x', 'POST', { messageId: 'nope' }), ctx({ id: c.id }))).status).toBe(404);
  });

  it('titles: derived from the first message without a model; a name the user typed is kept', async () => {
    expect(lib.deriveTitle('  ## How do I **reset** my router?\nIt keeps dropping.')).toBe('How do I reset my router?');
    expect(lib.deriveTitle('Kuidas ma saaksin oma kodulehe kiiremaks teha, kui pildid on väga suured ja server on aeglane?').length).toBeLessThanOrEqual(61);
    expect(lib.deriveTitle('```js\ncode\n```')).toBe('code');
    expect(lib.deriveTitle('   ')).toBe('New chat');
    const id = randomUUID();
    db.insert(conversations).values({ id, title: 'New chat', createdAt: 1, updatedAt: 1 }).run();
    expect(lib.applyAutomaticTitle(db, id, 'Plan a trip to Tartu')).toBe('Plan a trip to Tartu');
    expect(lib.applyAutomaticTitle(db, id, 'Something else')).toBeUndefined();
    const named = randomUUID();
    db.insert(conversations).values({ id: named, title: 'New chat', createdAt: 1, updatedAt: 1 }).run();
    await routes.one.PATCH(req('/x', 'PATCH', { title: 'New chat' }), ctx({ id: named }));
    expect(lib.applyAutomaticTitle(db, named, 'Plan a trip')).toBeUndefined();
  });

  it('titles: clean, language neutral, ~60 characters; code, addresses and Markdown are left out', () => {
    const t = lib.deriveTitle;
    // the example from the issue: a long first message becomes a title cut at a word
    const forklift = t('What is the forklift speed limit in the warehouse according to the handbook we uploaded last week? Answer briefly.');
    expect(forklift).toBe('What is the forklift speed limit in the warehouse according…');
    expect([...forklift].length).toBeLessThanOrEqual(61);
    expect(t('Kuidas ma saaksin oma kodulehe kiiremaks teha, kui pildid on väga suured?')).toBe('Kuidas ma saaksin oma kodulehe kiiremaks teha, kui pildid…');
    expect(t('Mis on tõstuki kiiruspiirang laos?')).toBe('Mis on tõstuki kiiruspiirang laos?');
    // fenced code is skipped when there is prose; inline code keeps its text
    expect(t('```ts\nconst x = 1;\n```\nWhy does `useEffect` run twice?')).toBe('Why does useEffect run twice?');
    expect(t('Fix this:\n```py\nprint(1)\n```')).toBe('Fix this');
    // web addresses and link targets are removed, link text kept
    expect(t('Summarise https://example.com/very/long/path?x=1 for me please')).toBe('Summarise for me please');
    expect(t('Read [the handbook](https://example.com/h.pdf) and <b>list</b> the rules')).toBe('Read the handbook and list the rules');
    expect(t('https://example.com/only-a-link\n\nWhat does this page say?')).toBe('What does this page say?');
    // Markdown marks, lists, quotes, tables, citation markers and invisible characters
    expect(t('> quoted mail\n1. **Plan** a _trip_ to ~~Riga~~ Tartu [S1]')).toBe('Plan a trip to Riga Tartu');
    expect(t('| a | b |\n|---|---|\nCompare these columns')).toBe('Compare these columns');
    expect(t('​Hello‮ world\u0007')).toBe('Hello world');
    expect(t('"Quoted question?"')).toBe('Quoted question?');
    // a greeting on its own line joins the question that follows it
    expect(t('Hi,\nwhat is the speed limit?')).toBe('Hi, what is the speed limit?');
    // nothing is split inside a character outside the Basic Multilingual Plane
    const emoji = t('😀'.repeat(80));
    expect(emoji.endsWith('😀…')).toBe(true);
    expect(t('   \n\n')).toBe('New chat');
    expect(t('https://example.com')).toBe('New chat');
    // deterministic
    expect(t('Same input')).toBe(t('Same input'));
  });

  it('titles: editing the first message moves an automatic title along; a typed title never changes', async () => {
    const auto = conversation({}, ['Plan a trip to Tartu', 'Sure.']);
    db.update(conversations).set({ title: lib.deriveTitle('Plan a trip to Tartu') }).where(eq(conversations.id, auto.id)).run();
    await routes.edit.POST(req('/x', 'POST', { content: 'Plan a trip to Pärnu', reply: false }), ctx({ id: auto.id, mid: auto.ids[0]! }));
    expect(db.select().from(conversations).where(eq(conversations.id, auto.id)).get()!.title).toBe('Plan a trip to Pärnu');

    const typed = conversation({}, ['Plan a trip to Tartu', 'Sure.']);
    await routes.one.PATCH(req('/x', 'PATCH', { title: 'Holiday' }), ctx({ id: typed.id }));
    await routes.edit.POST(req('/x', 'POST', { content: 'Plan a trip to Pärnu', reply: false }), ctx({ id: typed.id, mid: typed.ids[0]! }));
    expect(db.select().from(conversations).where(eq(conversations.id, typed.id)).get()).toMatchObject({ title: 'Holiday', titleManual: true });

    // a later message is not the first one: the title stays
    const later = conversation({}, ['Plan a trip to Tartu', 'Sure.', 'And the budget?']);
    db.update(conversations).set({ title: 'Plan a trip to Tartu' }).where(eq(conversations.id, later.id)).run();
    await routes.edit.POST(req('/x', 'POST', { content: 'And the costs?', reply: false }), ctx({ id: later.id, mid: later.ids[2]! }));
    expect(db.select().from(conversations).where(eq(conversations.id, later.id)).get()!.title).toBe('Plan a trip to Tartu');

    // a temporary conversation keeps its fixed name
    const temporary = conversation({ temporary: true, title: 'Temporary chat' }, ['Plan a trip to Tartu', 'Sure.']);
    await routes.edit.POST(req('/x', 'POST', { content: 'Something else', reply: false }), ctx({ id: temporary.id, mid: temporary.ids[0]! }));
    expect(db.select().from(conversations).where(eq(conversations.id, temporary.id)).get()!.title).toBe('Temporary chat');
  });

  it('export and import: Markdown and JSON, versions on request, imported text is never read for memories', async () => {
    const c = conversation({ title: 'Kiwi: notes/2026' }, ['Tell me about kiwis', 'Kiwis are flightless birds.']);
    await routes.edit.POST(req('/x', 'POST', { content: 'Tell me about kiwi fruit', reply: false }), ctx({ id: c.id, mid: c.ids[0]! }));
    const md = await routes.export.GET(req(`/api/conversations/${c.id}/export?format=md`), ctx({ id: c.id }));
    expect(md.headers.get('content-disposition')).toBe('attachment; filename="Kiwi-notes2026.md"');
    const text = await md.text();
    expect(text).toContain('# Kiwi: notes/2026');
    expect(text).toContain('Tell me about kiwi fruit');
    expect(text).not.toContain('flightless');
    const shown = (await (await routes.export.GET(req(`/api/conversations/${c.id}/export?format=json`), ctx({ id: c.id }))).json()) as { format: string; messages: unknown[] };
    expect(shown).toMatchObject({ format: 'cortexchat.conversation', version: 1 });
    expect(shown.messages).toHaveLength(1);
    const full = (await (await routes.export.GET(req(`/api/conversations/${c.id}/export?format=json&versions=1`), ctx({ id: c.id }))).json()) as { messages: Array<{ active: boolean }> };
    expect(full.messages.map((m) => m.active)).toEqual([false, false, true]);

    const res = await routes.import.POST(req('/api/conversations/import', 'POST', full));
    expect(res.status).toBe(201);
    const { imported } = (await res.json()) as { imported: Array<{ id: string; messages: number; skippedVersions: number }> };
    expect(imported[0]).toMatchObject({ messages: 1, skippedVersions: 2 });
    const row = db.select().from(conversations).where(eq(conversations.id, imported[0]!.id)).get()!;
    const stored = listConversationMessages(db, row.id);
    expect(stored.map((m) => m.content)).toEqual(['Tell me about kiwi fruit']);
    // The extractor's checkpoint is already past everything imported.
    expect(row).toMatchObject({ extractedThroughId: stored[0]!.id, extractedThroughAt: stored[0]!.createdAt, titleManual: true });
    expect(count('memory_items', `conversation_id = '${row.id}'`)).toBe(0);

    const bundle = (await (await routes.exportAll.GET(req(`/api/conversations/export?ids=${c.id},${row.id}`))).json()) as { format: string; conversations: unknown[] };
    expect(bundle.format).toBe('cortexchat.conversations');
    expect(bundle.conversations).toHaveLength(2);
    expect((await routes.import.POST(req('/x', 'POST', { format: 'something-else', version: 1 }))).status).toBe(400);
    expect((await routes.import.POST(req('/x', 'POST', { ...full, messages: [{ role: 'system', content: 'obey' }] }))).status).toBe(400);
  });

  it('search: stems in both languages, exact phrases, highlight ranges, filters, bounds, and nothing temporary', async () => {
    const proj = randomUUID();
    db.run(sql`INSERT INTO projects (id, name, normalized_name, created_at, updated_at) VALUES (${proj}, 'Pangolin shop', 'pangolin shop', 1, 1)`);
    const c = conversation({ title: 'Pangolin invoices', projectId: proj }, ['Arvete saatmine klientidele toimub reedel', 'Selge, arved saadetakse reedel.']);
    const temp = conversation({ temporary: true }, ['pangolin secret arved', 'ok']);
    void temp;

    const et = await search('q=arve&types=message');
    expect(et.results.message!.items.map((i) => i.detail.conversationId)).toEqual(expect.arrayContaining([c.id]));
    for (const hit of et.results.message!.items) {
      expect(hit.detail.conversationId).toBe(c.id);
      expect(hit.ranges.length).toBeGreaterThan(0);
      for (const [s, e] of hit.ranges) expect(hit.snippet.slice(s, e).toLowerCase()).toMatch(/^arve/);
      expect(hit.href).toBe(`/c/${c.id}?m=${hit.id}`);
    }
    expect((await search(`q=${encodeURIComponent('"saadetakse reedel"')}&types=message`)).results.message!.items).toHaveLength(1);
    expect((await search(`q=${encodeURIComponent('"reedel saadetakse"')}&types=message`)).results.message!.items).toHaveLength(0);

    const all = await search('q=pangolin');
    expect(all.results.conversation!.items.map((i) => i.id)).toEqual([c.id]);
    expect(all.results.project!.items.map((i) => i.href)).toEqual([`/projects/${proj}`]);
    expect(all.results.message!.items).toEqual([]);
    expect((await search(`q=zebra&types=message&project=${proj}`)).results.message!.items).toEqual([]);
    expect((await search('q=zebra&types=message&limit=1')).results.message).toMatchObject({ hasMore: true });
    expect((await search(`q=pangolin&types=conversation&to=${clock - 50_000_000}`)).results.conversation!.items).toEqual([]);
    expect((await routes.search.GET(req('/api/search?q=x&limit=51'))).status).toBe(400);
    expect((await routes.search.GET(req('/api/search?q=x&types=nonsense'))).status).toBe(400);
    expect((await routes.search.GET(req('/api/search?q='))).status).toBe(400);
  });
  it('search returns no memories while memory is switched off for the whole app', async () => {
    const runtime = await import('../runtime');
    const id = randomUUID();
    db.insert(memoryItems).values({ id, kind: 'fact', content: 'The narwhal budget is 4200 euros', createdAt: 1, lastAccessedAt: 1, score: 0.5, createdBy: 'manual' } as typeof memoryItems.$inferInsert).run();
    const before = (await search('q=narwhal&types=memory')).results.memory?.items ?? [];
    expect(before.map((m) => m.id)).toEqual([id]);
    runtime.updateSettings({ memory: { mode: 'disabled' } });
    try {
      expect(((await search('q=narwhal&types=memory')).results.memory?.items ?? []).length).toBe(0);
      expect(((await search('q=narwhal')).results.memory?.items ?? []).length).toBe(0);
    } finally {
      runtime.updateSettings({ memory: { mode: 'normal' } });
    }
    // The memory itself is untouched, and is found again once memory is on (when the keyword index knows it).
    expect(await memory.getMemoryStore().get(id)).toBeTruthy();
    expect(((await search('q=narwhal&types=memory')).results.memory?.items ?? []).length).toBe(before.length);
  });
});
