import type { EmbeddingProvider, MemoryItem } from '@cortexchat/core';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { indexPendingEmbeddings } from '../embeddingIndexer.js';
import { resolveEmbeddingProvider } from '../embeddings/resolve.js';
import { MAX_EMBEDDING_ATTEMPTS, SqliteMemoryStore, extractKeywords } from '../sqliteMemoryStore.js';
import { createTestDb, type TestDb } from './helpers.js';

function item(id: string, content: string, extra: Partial<MemoryItem> = {}): MemoryItem {
  return { id, kind: 'fact', content, createdAt: Number(id.replace(/\D/g, '')) || 1, lastAccessedAt: 1, score: 0.7, ...extra };
}

/** Deterministic fake embedder: one dimension per topic word. */
function fakeEmbedder(model = 'fake-embed', failOn: (text: string) => boolean = () => false): EmbeddingProvider & { calls: string[][] } {
  const topics = ['tallinn', 'coffee', 'python', 'dog'];
  const calls: string[][] = [];
  return {
    id: 'fake',
    model,
    dimensions: topics.length,
    isConfigured: () => true,
    calls,
    async embed(texts: string[]) {
      calls.push(texts);
      if (texts.some(failOn)) throw new Error('embedding backend error');
      return texts.map((t) => topics.map((topic) => (t.toLowerCase().includes(topic) ? 1 : 0.01)));
    },
  };
}

describe('memory retrieval', () => {
  let ctx: TestDb;
  let store: SqliteMemoryStore;

  beforeEach(() => {
    ctx = createTestDb();
    store = new SqliteMemoryStore(ctx.db);
  });
  afterEach(() => ctx.close());

  // Regression for "broken manual memory retrieval": a memory added by hand
  // has no vector, and vector search used to skip it entirely as soon as an
  // embedding provider was available.
  it('finds a just-added memory with no embedding even when the query has one and other items are embedded', async () => {
    await store.upsert(item('m1', 'user owns a dog named Muki', { embedding: [0.01, 0.01, 0.01, 1], embeddingModel: 'fake:fake-embed' }));
    await store.upsert(item('m2', 'user drinks coffee every morning', { embedding: [0.01, 1, 0.01, 0.01], embeddingModel: 'fake:fake-embed' }));
    await store.upsert(item('m3', 'the wifi password hint is "vanaema sünnipäev"')); // manual, not embedded

    const results = await store.retrieve({ text: 'what was the wifi password hint?', embedding: [0.3, 0.3, 0.3, 0.3], embeddingModel: 'fake:fake-embed', limit: 2 });
    expect(results.map((r) => r.id)).toContain('m3');
  });

  it('works with no embedding at all (offline / keyword-only), in Estonian and English', async () => {
    await store.upsert(item('m1', 'Kasutaja elab Tallinnas ja töötab raamatupidajana'));
    await store.upsert(item('m2', 'user prefers dark mode'));

    expect((await store.retrieve({ text: 'kus ma elan? Tallinnas?', limit: 5 })).map((r) => r.id)).toEqual(['m1']);
    expect((await store.retrieve({ text: 'do I like dark mode', limit: 5 })).map((r) => r.id)).toEqual(['m2']);
    expect(await store.retrieve({ text: 'the and of is', limit: 5 })).toEqual([]);
    expect(extractKeywords('Mis on minu koera nimi ja kus ta elab?')).toEqual(expect.arrayContaining(['koera', 'nimi', 'elab']));
    expect(extractKeywords('Mis on minu koera nimi ja kus ta elab?')).not.toContain('minu');
  });

  it('ranks an item matched both semantically and by keyword first', async () => {
    await store.upsert(item('m1', 'user moved to Tallinn in 2019', { embedding: [1, 0.01, 0.01, 0.01], embeddingModel: 'fake:fake-embed' }));
    await store.upsert(item('m2', 'user likes python', { embedding: [0.01, 0.01, 1, 0.01], embeddingModel: 'fake:fake-embed' }));
    await store.upsert(item('m3', 'Tallinn has a medieval old town'));
    const results = await store.retrieve({ text: 'when did I move to Tallinn', embedding: [1, 0.01, 0.01, 0.01], embeddingModel: 'fake:fake-embed', limit: 3 });
    expect(results[0]!.id).toBe('m1');
  });

  it('does not compare vectors from a different embedding model, but still finds those items by keyword', async () => {
    await store.upsert(item('m1', 'user owns a dog', { embedding: [0.01, 0.01, 0.01, 1], embeddingModel: 'old:model' }));
    const semanticOnly = await store.retrieve({ text: 'zzz', embedding: [0.01, 0.01, 0.01, 1], embeddingModel: 'fake:fake-embed', limit: 5 });
    expect(semanticOnly).toEqual([]);
    const byKeyword = await store.retrieve({ text: 'dog', embedding: [0.01, 0.01, 0.01, 1], embeddingModel: 'fake:fake-embed', limit: 5 });
    expect(byKeyword.map((r) => r.id)).toEqual(['m1']);
  });

  it('clears a stale vector when content is edited without a new one', async () => {
    await store.upsert(item('m1', 'user owns a dog', { embedding: [0, 0, 0, 1], embeddingModel: 'fake:fake-embed' }));
    await store.upsert(item('m1', 'user owns a cat'));
    expect((await store.get('m1'))?.embedding).toBeUndefined();
    expect(store.listNeedingEmbedding('fake:fake-embed', 10).map((r) => r.id)).toEqual(['m1']);
  });
});

describe('embedding indexer', () => {
  let ctx: TestDb;
  let store: SqliteMemoryStore;

  beforeEach(() => {
    ctx = createTestDb();
    store = new SqliteMemoryStore(ctx.db);
  });
  afterEach(() => ctx.close());

  it('backfills memories that have no embedding, in bounded batches', async () => {
    for (let i = 1; i <= 5; i++) await store.upsert(item(`m${i}`, `fact ${i} about coffee`));
    const embedder = fakeEmbedder();

    const first = await indexPendingEmbeddings(store, embedder, 2);
    expect(first).toEqual({ embedded: 2, failed: 0, suppressed: 0, more: true });
    let more = first.more;
    while (more) more = (await indexPendingEmbeddings(store, embedder, 2)).more;

    expect(store.embeddingStatus('fake:fake-embed')).toEqual({ total: 5, indexed: 5, pending: 0, failed: 0 });
    expect(embedder.calls.every((c) => c.length <= 2)).toBe(true);
    const found = await store.search([0.01, 1, 0.01, 0.01], 10);
    expect(found).toHaveLength(5);
  });

  it('an embedding outage loses nothing: items stay stored, keyword-searchable and queued', async () => {
    await store.upsert(item('m1', 'user lives in Tallinn'));
    await store.upsert(item('m2', 'user drinks coffee'));
    const down = fakeEmbedder('fake-embed', () => true);

    await expect(indexPendingEmbeddings(store, down)).rejects.toThrow(/failed for every item/);

    expect(await store.all()).toHaveLength(2);
    expect((await store.retrieve({ text: 'Tallinn', limit: 5 })).map((r) => r.id)).toEqual(['m1']);
    // An outage does not use up the items' attempts.
    expect(store.embeddingStatus('fake:fake-embed')).toEqual({ total: 2, indexed: 0, pending: 2, failed: 0 });

    // Backend returns: the same items are embedded on the next run.
    expect(await indexPendingEmbeddings(store, fakeEmbedder())).toEqual({ embedded: 2, failed: 0, suppressed: 0, more: false });
  });

  it('isolates one item the backend rejects and gives up on it only after repeated attempts', async () => {
    await store.upsert(item('m1', 'user lives in Tallinn'));
    await store.upsert(item('m2', 'POISON item'));
    await store.upsert(item('m3', 'user drinks coffee'));
    const embedder = fakeEmbedder('fake-embed', (t) => t.includes('POISON'));

    const run = await indexPendingEmbeddings(store, embedder);
    expect(run).toEqual({ embedded: 2, failed: 1, suppressed: 0, more: true });

    for (let i = 1; i < MAX_EMBEDDING_ATTEMPTS; i++) {
      // Only the poisoned item is left, so each further run fails "for every item".
      await indexPendingEmbeddings(store, embedder).catch(() => undefined);
      store.recordEmbeddingFailure(['m2']);
    }
    expect(store.embeddingStatus('fake:fake-embed')).toEqual({ total: 3, indexed: 2, pending: 0, failed: 1 });
    expect(store.listNeedingEmbedding('fake:fake-embed', 10)).toEqual([]);
    // Still stored and still found by keyword.
    expect((await store.retrieve({ text: 'poison', limit: 5 })).map((r) => r.id)).toEqual(['m2']);
    // An explicit reindex gives it another chance.
    store.resetEmbeddingAttempts();
    expect(store.listNeedingEmbedding('fake:fake-embed', 10).map((r) => r.id)).toEqual(['m2']);
  });

  it('reindexes everything, batch by batch, when the embedding model changes', async () => {
    for (let i = 1; i <= 4; i++) await store.upsert(item(`m${i}`, `fact ${i} about python`));
    const oldModel = fakeEmbedder('old-embed');
    while ((await indexPendingEmbeddings(store, oldModel, 3)).more);
    expect(store.embeddingStatus('fake:old-embed').indexed).toBe(4);

    const newModel = fakeEmbedder('new-embed');
    expect(store.embeddingStatus('fake:new-embed')).toEqual({ total: 4, indexed: 0, pending: 4, failed: 0 });
    // Before reindexing, items remain discoverable by keyword.
    expect(await store.retrieve({ text: 'python', embedding: [0.01, 0.01, 1, 0.01], embeddingModel: 'fake:new-embed', limit: 10 })).toHaveLength(4);

    expect(await indexPendingEmbeddings(store, newModel, 3)).toEqual({ embedded: 3, failed: 0, suppressed: 0, more: true });
    expect(await indexPendingEmbeddings(store, newModel, 3)).toEqual({ embedded: 1, failed: 0, suppressed: 0, more: false });
    expect((await store.all()).every((m) => m.embeddingModel === 'fake:new-embed')).toBe(true);
  });

  it('does not attach a vector to content that changed while it was being embedded', async () => {
    await store.upsert(item('m1', 'user lives in Tallinn'));
    const embedder = fakeEmbedder();
    const original = embedder.embed.bind(embedder);
    embedder.embed = async (texts) => {
      await store.upsert(item('m1', 'user lives in Tartu'));
      return original(texts);
    };
    const run = await indexPendingEmbeddings(store, embedder);
    expect(run.embedded).toBe(0);
    expect(run.more).toBe(true);
    expect((await store.get('m1'))?.embedding).toBeUndefined();
  });
});

describe('resolveEmbeddingProvider', () => {
  it('never selects a hosted embedding API in local-only mode', async () => {
    // Port 9 (discard) is closed: Ollama is unreachable, as on an offline machine without it.
    const env = { OLLAMA_BASE_URL: 'http://127.0.0.1:9', OPENAI_API_KEY: 'sk-test', CORTEXCHAT_LOCAL_ONLY: '1' } as NodeJS.ProcessEnv;
    expect((await resolveEmbeddingProvider(env)).provider).toBeUndefined();
    const forced = await resolveEmbeddingProvider({ ...env, EMBEDDING_PROVIDER: 'openai' });
    expect(forced.provider).toBeUndefined();
    expect(forced.reason).toMatch(/CORTEXCHAT_LOCAL_ONLY/);
  });
});

// Provider URLs are validated: an Ollama address that was refused must not receive memory text.
describe('resolveEmbeddingProvider with a refused Ollama address', () => {
  it('never contacts Ollama, whether chosen automatically or forced', async () => {
    const realFetch = globalThis.fetch;
    const contacted: string[] = [];
    globalThis.fetch = (async (url: unknown) => {
      contacted.push(String(url));
      return new Response(JSON.stringify({ embeddings: [[1, 2, 3]] }), { status: 200 });
    }) as typeof fetch;
    try {
      const env = { OLLAMA_BASE_URL: 'http://203.0.113.9:11434' } as NodeJS.ProcessEnv;
      const auto = await resolveEmbeddingProvider(env, { ollamaRefused: 'OLLAMA_BASE_URL refused: not this computer' });
      expect(auto.provider).toBeUndefined();
      expect(auto.reason).toMatch(/refused/);
      const forced = await resolveEmbeddingProvider({ ...env, EMBEDDING_PROVIDER: 'ollama' }, { ollamaRefused: 'OLLAMA_BASE_URL refused: not this computer' });
      expect(forced.provider).toBeUndefined();
      expect(contacted).toEqual([]);
      // Without a refusal the same call does reach Ollama (the guard is what stops it).
      const allowed = await resolveEmbeddingProvider(env);
      expect(allowed.provider?.id).toBe('ollama');
      expect(contacted.length).toBe(1);
    } finally {
      globalThis.fetch = realFetch;
    }
  });
});

