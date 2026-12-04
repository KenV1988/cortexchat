import type { EmbeddingProvider } from '@cortexchat/core';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { indexPendingEmbeddings } from '../embeddingIndexer.js';
import { MemoryGraph } from '../graph.js';
import { MemoryIngestor, type IngestPolicy } from '../ingest.js';
import { SUPPRESSION_SIMILARITY, SqliteMemoryStore } from '../sqliteMemoryStore.js';
import { createTestDb, type TestDb } from './helpers.js';

const POLICY: IngestPolicy = { sensitive: 'ask' };

/**
 * A stand-in embedder with hand-set vectors: texts about the same thing get
 * nearly the same vector whatever their words. It says nothing about how
 * well a real embedding model recognises a paraphrase.
 */
function meaningEmbedder(meanings: Array<[RegExp, number[]]>): EmbeddingProvider {
  return {
    id: 'fake',
    model: 'meaning',
    dimensions: 3,
    async embed(texts: string[]) {
      return texts.map((t) => meanings.find(([re]) => re.test(t))?.[1] ?? [0, 0, 1]);
    },
  } as unknown as EmbeddingProvider;
}

let t: TestDb;
let store: SqliteMemoryStore;
let ingestor: MemoryIngestor;
const embedder = meaningEmbedder([
  [/surgery|operation|hospital|operatsioon|haigla/i, [1, 0.02, 0]],
  [/coffee|kohv/i, [0, 1, 0]],
]);

beforeEach(() => {
  t = createTestDb();
  store = new SqliteMemoryStore(t.db);
  ingestor = new MemoryIngestor(store, new MemoryGraph(t.db));
});
afterEach(() => t.close());

async function index() {
  let run = await indexPendingEmbeddings(store, embedder);
  let suppressed = run.suppressed;
  while (run.more) {
    run = await indexPendingEmbeddings(store, embedder);
    suppressed += run.suppressed;
  }
  return suppressed;
}

describe('forgotten information stays forgotten', () => {
  it('refuses the same words again at ingestion (deterministic)', () => {
    const stored = ingestor.ingest({ kind: 'event', content: 'Knee surgery is booked at the Tartu hospital on 14 March', provenance: 'user_stated', createdBy: 'extraction' }, POLICY);
    if (stored.status !== 'stored') throw new Error('setup failed');
    store.delete(stored.record.id, { suppress: true });
    expect(ingestor.ingest({ kind: 'event', content: 'The knee surgery at Tartu hospital is booked for 14 March', provenance: 'user_stated', createdBy: 'extraction' }, POLICY)).toMatchObject({ status: 'rejected', reason: 'suppressed' });
  });

  it('removes a reworded copy once it has a vector (bounded semantic check)', async () => {
    const stored = ingestor.ingest({ kind: 'event', content: 'Knee surgery is booked at the Tartu hospital on 14 March', provenance: 'user_stated', createdBy: 'extraction' }, POLICY);
    if (stored.status !== 'stored') throw new Error('setup failed');
    await index();
    store.delete(stored.record.id, { suppress: true });

    // Different words, same meaning: passes the word check…
    const reworded = ingestor.ingest({ kind: 'event', content: 'An operation has been scheduled for mid-March', provenance: 'user_stated', createdBy: 'extraction' }, POLICY);
    expect(reworded.status).toBe('stored');
    const unrelated = ingestor.ingest({ kind: 'preference', content: 'The user drinks dark roast coffee', provenance: 'user_stated', createdBy: 'extraction' }, POLICY);
    // …and is removed when its vector is compared with the forgotten one.
    expect(await index()).toBe(1);
    const left = store.list().items.map((r) => r.content);
    expect(left).toEqual(['The user drinks dark roast coffee']);
    expect(unrelated.status).toBe('stored');
    // Nothing of it remains: not the row, not its vector.
    if (reworded.status === 'stored') expect(store.getRecord(reworded.record.id)).toBeUndefined();
    expect((await store.search([1, 0, 0], 5)).map((m) => m.content)).toEqual(['The user drinks dark roast coffee']);
  });

  it('applies the same check to imports, consolidation output and agent results, but never to what the user saves themselves', async () => {
    const stored = ingestor.ingest({ kind: 'event', content: 'Knee surgery is booked at the Tartu hospital on 14 March', provenance: 'user_stated', createdBy: 'extraction' }, POLICY);
    if (stored.status !== 'stored') throw new Error('setup failed');
    await index();
    store.delete(stored.record.id, { suppress: true });

    ingestor.ingest({ kind: 'event', content: 'Operation planned in spring', provenance: 'external', createdBy: 'import' }, POLICY);
    ingestor.ingest({ kind: 'summary', content: 'Health: an operation is coming up', provenance: 'system', createdBy: 'system' }, POLICY);
    ingestor.ingest({ kind: 'task', content: 'Agent noted: prepare for the hospital stay', provenance: 'tool_verified', createdBy: 'system' }, POLICY);
    const own = ingestor.ingest({ kind: 'event', content: 'My operation moved to April', provenance: 'user_explicit', createdBy: 'manual' }, POLICY);
    expect(await index()).toBe(3);
    expect(store.list().items.map((r) => r.id)).toEqual(own.status === 'stored' ? [own.record.id] : []);
  });

  it('does not compare vectors of different embedding models, and keeps the threshold high', async () => {
    const stored = ingestor.ingest({ kind: 'event', content: 'Knee surgery is booked at the Tartu hospital on 14 March', provenance: 'user_stated', createdBy: 'extraction' }, POLICY);
    if (stored.status !== 'stored') throw new Error('setup failed');
    await index();
    store.delete(stored.record.id, { suppress: true });
    expect(store.suppressedBySimilarity([1, 0.02, 0], 'fake:meaning')).toBe(true);
    expect(store.suppressedBySimilarity([1, 0.02, 0], 'other:model')).toBe(false);
    // Related but not the same statement: below the threshold.
    expect(store.suppressedBySimilarity([0.8, 0.6, 0], 'fake:meaning')).toBe(false);
    expect(SUPPRESSION_SIMILARITY).toBeGreaterThanOrEqual(0.9);
  });

  it('a memory forgotten before it ever had a vector is still covered by the word check only', () => {
    const stored = ingestor.ingest({ kind: 'event', content: 'Knee surgery is booked at the Tartu hospital on 14 March', provenance: 'user_stated', createdBy: 'extraction' }, POLICY);
    if (stored.status !== 'stored') throw new Error('setup failed');
    store.delete(stored.record.id, { suppress: true });
    expect(store.suppressedBySimilarity([1, 0.02, 0], 'fake:meaning')).toBe(false);
    expect(store.isSuppressed('The knee surgery at Tartu hospital is booked for 14 March')).toBe(true);
  });
});
