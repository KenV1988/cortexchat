import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { analyzeRecallIntent, interpretMemoryCommand, NO_AGENT_PERMISSIONS, type DevicePrincipal } from '@cortexchat/core';
import { conversations, messages } from '@cortexchat/db';
import { eq } from 'drizzle-orm';
import { executeMemoryCommand } from '../commands.js';
import { extractConversationMemories, type ExtractFn } from '../extraction.js';
import { MemoryGraph } from '../graph.js';
import { MemoryIngestor, type IngestPolicy, type MemoryCandidate } from '../ingest.js';
import { recallMessages } from '../messageRecall.js';
import { ProjectStore, type Project } from '../projects.js';
import { MemoryRetriever, type RecallRequest } from '../recall.js';
import { SqliteMemoryStore } from '../sqliteMemoryStore.js';
import { createTestDb, type TestDb } from './helpers.js';

/*
 * Phase 8A-0: a confidential project's data reaches only conversations and
 * tasks inside that project. Every test below runs on its own temporary
 * database (createTestDb); nothing touches a real profile.
 */

const NOW = Date.UTC(2026, 11, 6, 12, 0, 0);
const POLICY: IngestPolicy = { sensitive: 'ask' };
const SECRET = 'The Orion merger closing price is 41.70 euros per share';

let t: TestDb;
let clock: number;
let store: SqliteMemoryStore;
let graph: MemoryGraph;
let projects: ProjectStore;
let ingestor: MemoryIngestor;
let retriever: MemoryRetriever;
let orion: Project;
let shop: Project;

beforeEach(() => {
  t = createTestDb();
  clock = NOW;
  const now = () => clock;
  store = new SqliteMemoryStore(t.db, 'local', now);
  graph = new MemoryGraph(t.db, 'local', now);
  projects = new ProjectStore(t.db, 'local', now);
  ingestor = new MemoryIngestor(store, graph);
  retriever = new MemoryRetriever(store, graph, projects);
  orion = projects.create({ name: 'Orion merger', confidential: true });
  shop = projects.create({ name: 'Kenshop' });
  say(SECRET, { projectId: orion.id, subject: 'Orion merger', attribute: 'closing price' });
  say('The Kenshop closing price for the summer sale is 19 euros', { projectId: shop.id });
});
afterEach(() => t.close());

function say(content: string, extra: Partial<MemoryCandidate> = {}) {
  const outcome = ingestor.ingest({ kind: 'fact', content, provenance: 'user_explicit', createdBy: 'manual', ...extra }, POLICY);
  if (outcome.status !== 'stored') throw new Error(`not stored: ${content}`);
  return outcome.record;
}

function recall(text: string, extra: Partial<RecallRequest> = {}) {
  return retriever.recall({ text, intent: analyzeRecallIntent(text, { now: clock }), now: clock, tokenBudget: 1500, ...extra });
}

const everything = (r: ReturnType<typeof recall>) => [...r.standing, ...r.memories].map((m) => m.record.content);
const promptText = (r: ReturnType<typeof recall>) => JSON.stringify({ m: everything(r), notes: r.notes, project: r.project?.name ?? null, ambiguous: r.ambiguousProjects?.map((p) => p.name) ?? [] });

function addConversation(id: string, extra: Partial<typeof conversations.$inferInsert> = {}) {
  t.db.insert(conversations).values({ id, title: 'Chat', createdAt: clock, updatedAt: clock, ...extra }).run();
}
function addMessage(conversationId: string, role: 'user' | 'assistant', content: string): string {
  const id = randomUUID();
  t.db.insert(messages).values({ id, conversationId, role, content, createdAt: clock++ }).run();
  return id;
}

describe('confidential project memory (recall)', () => {
  it('existing and new projects are not confidential unless the user says so', () => {
    expect(shop.confidential).toBe(false);
    expect(projects.create({ name: 'Plain' }).confidential).toBe(false);
    expect(orion.confidential).toBe(true);
  });

  it('a general conversation never receives it — not by keyword, not by naming the project', () => {
    for (const text of ['What is the closing price?', 'What is the Orion merger closing price?', 'Orion merger', 'Mis on Orion merger tehingu hind?']) {
      const r = recall(text);
      expect(promptText(r)).not.toContain('41.70');
      expect(r.project?.id).not.toBe(orion.id);
    }
  });

  it('another project\'s conversation never receives it, even when the confidential project is named', () => {
    const r = recall('What is the Orion merger closing price?', { projectId: shop.id });
    expect(promptText(r)).not.toContain('41.70');
    expect(r.stats.withheldOtherProject).toBeGreaterThan(0);
  });

  it('a conversation inside the confidential project does receive it', () => {
    const r = recall('What is the closing price?', { projectId: orion.id });
    expect(everything(r)).toContain(SECRET);
    expect(r.project?.id).toBe(orion.id);
  });

  it('a non-confidential project still behaves as before: naming it brings its memory in', () => {
    expect(everything(recall('What is the Kenshop closing price?'))).toContain('The Kenshop closing price for the summer sale is 19 euros');
  });

  it('exact-value candidates follow the same rule', () => {
    const general = retriever.exactCandidates({ text: 'What is the Orion merger closing price exactly?' }, 400, clock).map((m) => m.record.content);
    expect(general).not.toContain(SECRET);
    const other = retriever.exactCandidates({ text: 'Orion merger closing price', projectId: shop.id }, 400, clock).map((m) => m.record.content);
    expect(other).not.toContain(SECRET);
    const inside = retriever.exactCandidates({ text: 'closing price', projectId: orion.id }, 400, clock).map((m) => m.record.content);
    expect(inside).toContain(SECRET);
  });

  it('standing preferences of a confidential project stay inside it', () => {
    say('In the Orion merger always use the code name Bluebird', { projectId: orion.id, kind: 'procedure', layer: 'procedural' });
    expect(everything(recall('hello'))).not.toContain('In the Orion merger always use the code name Bluebird');
    expect(everything(recall('hello', { projectId: shop.id }))).not.toContain('In the Orion merger always use the code name Bluebird');
    expect(everything(recall('hello', { projectId: orion.id }))).toContain('In the Orion merger always use the code name Bluebird');
  });

  it('conversation summaries stored for a confidential conversation stay inside it', () => {
    say('Summary: we agreed the Orion merger price of 41.70 with the board', { projectId: orion.id, kind: 'summary', layer: 'episodic' });
    expect(promptText(recall('What did we agree with the board earlier?'))).not.toContain('41.70');
  });

  it('semantic (vector) retrieval does not reach it', () => {
    const vectorOf = (text: string) => (text.includes('41.70') ? [1, 0] : [0, 1]);
    for (const item of store.list().items) store.setEmbedding(item.id, item.content, vectorOf(item.content), 'test:model');
    const r = recall('How much per share in the deal?', { embedding: { vector: [1, 0], modelKey: 'test:model' } });
    expect(promptText(r)).not.toContain('41.70');
    const inside = recall('How much per share in the deal?', { projectId: orion.id, embedding: { vector: [1, 0], modelKey: 'test:model' } });
    expect(everything(inside)).toContain(SECRET);
  });

  it('the knowledge graph does not carry it out: an entity it mentions finds only readable memories', () => {
    say('Bluebird Holdings will acquire Orion for 41.70 per share', { projectId: orion.id, entities: [{ type: 'company', name: 'Bluebird Holdings' }] });
    say('Bluebird Holdings has its office in Tartu', { entities: [{ type: 'company', name: 'Bluebird Holdings' }] });
    const r = recall('Tell me about Bluebird Holdings');
    expect(everything(r)).toContain('Bluebird Holdings has its office in Tartu');
    expect(promptText(r)).not.toContain('41.70');
  });

  it('is never assumed as the implied project, and is not listed among ambiguous candidates', () => {
    const r = recall('How is my project going?');
    expect(r.project?.id).not.toBe(orion.id);
    expect(promptText(r)).not.toContain('Orion');
    projects.create({ name: 'Third' });
    const ambiguous = recall('Continue with my project');
    expect(promptText(ambiguous)).not.toContain('Orion');
  });

  it('switching confidentiality on takes effect at once (no stale cache)', () => {
    const plain = projects.create({ name: 'Atlas' });
    say('The Atlas launch code word is Marigold', { projectId: plain.id });
    expect(everything(recall('What is the Atlas launch code word?'))).toContain('The Atlas launch code word is Marigold');
    projects.update(plain.id, { confidential: true });
    expect(everything(recall('What is the Atlas launch code word?'))).not.toContain('The Atlas launch code word is Marigold');
    projects.update(plain.id, { confidential: false });
    expect(everything(recall('What is the Atlas launch code word?'))).toContain('The Atlas launch code word is Marigold');
  });

  it('a deleted confidential memory is gone inside the project too', () => {
    const record = store.list().items.find((m) => m.content === SECRET)!;
    store.delete(record.id);
    expect(promptText(recall('What is the closing price?', { projectId: orion.id }))).not.toContain('41.70');
  });
});

describe('paired devices (Phase 8A design, enforced by the same decision)', () => {
  const device = (extra: Partial<DevicePrincipal> = {}): DevicePrincipal => ({ kind: 'device', deviceId: 'phone-1', grants: [], agent: NO_AGENT_PERMISSIONS, ...extra });
  const grantAll = (projectId: string | null) => ({ projectId, read: true, write: true, memory: true, documents: true, uploads: true });

  it('while remote access is off, a device receives nothing at all — even with grants', () => {
    const r = recall('What is the Kenshop closing price?', { access: { principal: device({ grants: [grantAll(null), grantAll(shop.id)] }), remoteAccessEnabled: false } });
    expect(everything(r)).toEqual([]);
  });

  it('a device receives only the projects it holds a grant for', () => {
    say('The Wi-Fi at home is called Kodu5G');
    const phone = device({ grants: [grantAll(shop.id)] });
    const inShop = recall('What is the Kenshop closing price?', { projectId: shop.id, access: { principal: phone, remoteAccessEnabled: true } });
    expect(everything(inShop)).toContain('The Kenshop closing price for the summer sale is 19 euros');
    expect(everything(inShop)).not.toContain('The Wi-Fi at home is called Kodu5G');
    const general = recall('What is the Wi-Fi at home called?', { access: { principal: phone, remoteAccessEnabled: true } });
    expect(everything(general)).toEqual([]);
  });

  it('a general grant never covers a confidential project', () => {
    const phone = device({ grants: [grantAll(null)] });
    expect(promptText(recall('What is the closing price?', { projectId: orion.id, access: { principal: phone, remoteAccessEnabled: true } }))).not.toContain('41.70');
  });

  it('a revoked or expired device receives nothing', () => {
    const grants = [grantAll(shop.id)];
    for (const principal of [device({ grants, revokedAt: NOW - 1 }), device({ grants, expiresAt: NOW - 1 })]) {
      expect(everything(recall('What is the Kenshop closing price?', { projectId: shop.id, access: { principal, remoteAccessEnabled: true } }))).toEqual([]);
    }
  });

  it('a grant without memory permission gives no memories', () => {
    const phone = device({ grants: [{ ...grantAll(shop.id), memory: false }] });
    expect(everything(recall('What is the Kenshop closing price?', { projectId: shop.id, access: { principal: phone, remoteAccessEnabled: true } }))).toEqual([]);
  });
});

describe('original messages of confidential conversations', () => {
  it('are never quoted into another conversation', () => {
    addConversation('secret', { projectId: orion.id });
    addConversation('plain');
    addConversation('here');
    addMessage('secret', 'user', 'The warehouse scanner licence for Orion is ORX-4410');
    addMessage('plain', 'user', 'The warehouse scanner licence for the shop is SHP-2201');
    const find = (conversationId: string, excludeProjectIds: string[]) =>
      recallMessages(t.db, { text: 'warehouse scanner licence', ownerId: 'local', conversationId, acrossConversations: true, excludeProjectIds }).map((m) => m.conversationId).sort();
    const denied = [...retriever.accessScope({}, undefined, clock).denied];
    expect(denied).toEqual([orion.id]);
    expect(find('here', denied)).toEqual(['plain']);
    // Inside the project, its own conversations are searchable.
    addConversation('inside', { projectId: orion.id });
    expect(find('inside', [...retriever.accessScope({}, orion.id, clock).denied])).toEqual(['plain', 'secret']);
  });
});

describe('writes across the boundary', () => {
  const scripted = (reply: unknown): ExtractFn & { prompts: string[] } => {
    const prompts: string[] = [];
    return Object.assign(async (input: { prompt: string }) => {
      prompts.push(input.prompt);
      return JSON.stringify(reply);
    }, { prompts }) as unknown as ExtractFn & { prompts: string[] };
  };

  it('extraction never assigns a general conversation to a confidential project it names', async () => {
    addConversation('c1');
    addMessage('c1', 'user', 'Tomorrow I will call the lawyer about the Orion merger documents and the schedule.');
    const extract = scripted({ project: 'Orion merger', memories: [] });
    await extractConversationMemories({ db: t.db, store, ingestor, projects, extract, policy: POLICY }, 'c1');
    expect(t.db.select().from(conversations).where(eq(conversations.id, 'c1')).get()?.projectId).toBeNull();
  });

  it('the extraction model working on a general conversation is not shown what a confidential project stores', async () => {
    addConversation('c2');
    addMessage('c2', 'user', 'I want to note the closing price arrangements for the shop sale next month.');
    const extract = scripted({ memories: [] });
    await extractConversationMemories({ db: t.db, store, ingestor, projects, extract, policy: POLICY }, 'c2');
    expect(extract.prompts.join('\n')).not.toMatch(/Orion/);
  });

  it('"forget …" in a general conversation neither deletes nor counts a confidential project\'s memories', () => {
    addConversation('g');
    const messageId = addMessage('g', 'user', 'Forget the Orion merger closing price');
    const result = executeMemoryCommand({ db: t.db, store, ingestor, projects }, interpretMemoryCommand('Forget the Orion merger closing price')!, { conversationId: 'g', messageId, mode: 'normal', temporary: false, policy: POLICY });
    expect(result.count).toBe(0);
    expect(store.list().items.map((m) => m.content)).toContain(SECRET);
  });

  it('"forget …" inside the confidential project works there', () => {
    addConversation('o', { projectId: orion.id });
    const messageId = addMessage('o', 'user', 'Forget the Orion merger closing price');
    const result = executeMemoryCommand({ db: t.db, store, ingestor, projects }, interpretMemoryCommand('Forget the Orion merger closing price')!, { conversationId: 'o', messageId, projectId: orion.id, mode: 'normal', temporary: false, policy: POLICY });
    expect(result.count).toBe(1);
    expect(store.list().items.map((m) => m.content)).not.toContain(SECRET);
  });

  it('a chat command cannot move a conversation into a confidential project', () => {
    addConversation('g2');
    const messageId = addMessage('g2', 'user', 'Remember this project as Orion merger');
    const result = executeMemoryCommand({ db: t.db, store, ingestor, projects }, interpretMemoryCommand('Remember this project as Orion merger')!, { conversationId: 'g2', messageId, mode: 'normal', temporary: false, policy: POLICY });
    expect(result.action).toBe('refused');
    expect(t.db.select().from(conversations).where(eq(conversations.id, 'g2')).get()?.projectId).toBeNull();
  });
});

describe('changes of project (Phase 8A-0 review)', () => {
  const scriptedReply = (reply: unknown): ExtractFn => (async () => JSON.stringify(reply)) as unknown as ExtractFn;

  it('a conversation moved into a confidential project takes its memories and summary along; recall follows at once', () => {
    addConversation('moving');
    say('The Harbor warehouse alarm code is 7731', { conversationId: 'moving' });
    say('Summary: we set up the Harbor warehouse alarm, code 7731', { conversationId: 'moving', kind: 'summary', layer: 'episodic' });
    addConversation('other');
    say('Unrelated general fact about the weather station', { conversationId: 'other' });
    expect(promptText(recall('What is the Harbor warehouse alarm code?'))).toContain('7731');

    const moved = store.moveConversationMemories('moving', null, orion.id);
    expect(moved).toBe(2);
    expect(promptText(recall('What is the Harbor warehouse alarm code?'))).not.toContain('7731');
    expect(everything(recall('What is the Harbor warehouse alarm code?', { projectId: orion.id }))).toContain('The Harbor warehouse alarm code is 7731');
    // Memories of other conversations are untouched.
    expect(store.list().items.find((m) => m.content.startsWith('Unrelated'))?.projectId).toBeUndefined();
  });

  it('inside a confidential project, extraction never stores a memory as general, even a preference', async () => {
    addConversation('vault-chat', { projectId: orion.id });
    addMessage('vault-chat', 'user', 'For this deal I prefer that all numbers are written in thousands of euros, always.');
    const extract = scriptedReply({ memories: [{ content: 'The user prefers numbers in thousands of euros', kind: 'preference', scope: 'global', source: 'user_stated', message: 'm1', quote: 'I prefer that all numbers are written in thousands of euros' }] });
    await extractConversationMemories({ db: t.db, store, ingestor, projects, extract, policy: POLICY }, 'vault-chat');
    const learned = store.list().items.filter((m) => m.content.includes('thousands of euros'));
    expect(learned.length).toBeGreaterThan(0);
    for (const m of learned) expect(m.projectId).toBe(orion.id);
    expect(promptText(recall('How should numbers be written?'))).not.toContain('thousands of euros');
  });
});
