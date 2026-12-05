import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { RELEVANCE } from '../retrieval.js';
import { vectorToBuffer } from '../store.js';
import { createEnv, type TestEnv } from './helpers.js';

let env: TestEnv;
let collectionId: string;
const utf8 = (text: string) => new TextEncoder().encode(text);
const addText = async (filename: string, text: string): Promise<string> => {
  const { document } = await env.pipeline.ingest({ bytes: utf8(text), filename, collectionId });
  await env.pipeline.process(document.id);
  return document.id;
};
const search = (q: string, options = {}) => env.retriever.search(q, { collectionIds: [collectionId] }, { expand: false, ...options });

beforeEach(async () => {
  env = createEnv();
  collectionId = env.store.createCollection({ name: 'Ladu' }).id;
  await addText('tagastused.md', '# Tagastused\n\nKaupa saab tagastada 21 päeva jooksul. Tagastamiseks on vaja tellimuse numbrit.\n');
  await addText('tuleohutus.md', '# Tuleohutus\n\n## Tulekustutid\n\nTulekustuteid kontrollitakse iga kuue kuu tagant. Kustuti TK-3381 asub laadimissilla B kõrval.\n');
  await addText('personal.md', '# Personal\n\n## Koolitused\n\nIga töötaja koolituseelarve on 600 eurot aastas.\n\n## Puhkus\n\nPuhkuse ajakava kinnitatakse hiljemalt 31. märtsiks.\n');
  await addText('lett.md', '# Töökorraldus\n\nTagastuste lett kontrollib kaubaaluste silte igal esmaspäeval. Hooldusmeeskond kontrollib riiulite seisukorda.\n');
  await addText('notes.md', '# Staging\n\nThe staging server runs on port 8443. The warehouse manager approves each release.\n');
});
afterEach(() => env.close());

describe('the relevance bar', () => {
  it('returns nothing, and says the evidence is insufficient, for a question the documents do not answer', () => {
    // The last shares one word with the documents ("manager"); one word in five is not enough.
    for (const q of ['Which airline flies pallets to Helsinki?', 'Mis on direktori telefoninumber ja palk?', "What is the manager's salary, pension and holiday bonus?"]) {
      const found = search(q);
      expect(found.chunks, q).toEqual([]);
      expect(found.insufficient, q).toBe(true);
      expect(found.relevance.applied).toBe(true);
      expect(found.stats.documents).toBe(5);
    }
  });

  it('the same question without the bar returns the loosely related passages it used to', () => {
    const found = search("What is the manager's salary, pension and holiday bonus?", { relevanceBar: false });
    expect(found.chunks.length).toBeGreaterThan(0);
    expect(found.insufficient).toBe(false);
    expect(found.relevance.rejected).toBe(0);
  });

  it('keeps the passage that answers, and reports how much of the question it holds', () => {
    const found = search('Which port does the staging server run on?');
    expect(found.insufficient).toBe(false);
    expect(found.chunks[0]!.text).toContain('8443');
    expect(found.chunks[0]!.coverage).toBeGreaterThanOrEqual(RELEVANCE.minPassageCoverage);
    expect(found.chunks[0]!.found).toEqual(expect.arrayContaining(['port', 'staging', 'server']));
  });

  it('an exact identifier passes whatever else the question says', () => {
    const found = search('Kes vastutab pensionifondi eest ja kus on TK-3381?');
    expect(found.chunks[0]!.text).toContain('TK-3381');
    expect(found.chunks[0]!.matched).toContain('identifier');
  });

  it('a quoted phrase passes', () => {
    const found = search('Where does the insurance policy mention "staging server runs"?');
    expect(found.chunks[0]!.matched).toContain('phrase');
  });

  it('nothing in scope is not "insufficient": there was nothing to search', () => {
    const found = env.retriever.search('staging server port', { collectionIds: ['no-such-collection'] });
    expect(found).toMatchObject({ chunks: [], insufficient: false, stats: { documents: 0 } });
  });

  it('a vector hit that reaches the floor passes without a shared word; one below it does not', () => {
    const row = env.store.sqlite.prepare("SELECT c.id FROM document_chunks c JOIN documents d ON d.id = c.document_id WHERE d.filename = 'notes.md' LIMIT 1").get() as { id: number };
    env.store.sqlite.prepare('UPDATE document_chunks SET embedding = ?, embedding_model = ? WHERE id = ?').run(vectorToBuffer([1, 0, 0]), 'test:model', row.id);
    const near = search('zzqx', { queryEmbedding: [0.9, 0.1, 0], embeddingModel: 'test:model' });
    expect(near.chunks.map((c) => c.chunkId)).toEqual([row.id]);
    expect(near.chunks[0]!.matched).toEqual(['vector']);
    const far = search('zzqx', { queryEmbedding: [0.3, 0.9, 0], embeddingModel: 'test:model' });
    expect(far.chunks).toEqual([]);
    expect(far.insufficient).toBe(true);
    // Another model's vectors are never compared.
    expect(search('zzqx', { queryEmbedding: [1, 0, 0], embeddingModel: 'other:model' }).chunks).toEqual([]);
  });
});

describe('Estonian forms', () => {
  it('"kauba tagastamine" finds "Kaupa saab tagastada" ahead of a passage that only shares the beginnings of compounds', () => {
    const found = search('kauba tagastamine');
    expect(found.chunks[0]!.filename).toBe('tagastused.md');
    expect(found.chunks[0]!.found).toEqual(['kauba', 'tagastamine']);
  });

  it('"tulekustutite kontrollimine" finds "Tulekustuteid kontrollitakse"', () => {
    const found = search('tulekustutite kontrollimine');
    expect(found.chunks[0]!.filename).toBe('tuleohutus.md');
    expect(found.chunks[0]!.coverage).toBe(1);
  });

  it('two words of a question find the compound, and a part of a compound finds it', () => {
    expect(search('koolituse eelarve').chunks[0]!.text).toContain('600 eurot');
    expect(search('kustutite kontroll').chunks[0]!.filename).toBe('tuleohutus.md');
  });

  it('a compound in the question finds the two words of the text', () => {
    const found = search('puhkuseajakava kinnitamine');
    expect(found.chunks[0]!.text).toContain('31. märtsiks');
  });

  it('a question in one language about words of the other', () => {
    expect(search('Mis on staging serveri port?').chunks[0]!.text).toContain('8443');
  });
});
