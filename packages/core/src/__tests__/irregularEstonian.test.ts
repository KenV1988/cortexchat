import { describe, expect, it } from 'vitest';
import { regularStem, significantStemVariants, significantStems, stem, stemMatches, stemOverlap, stemSearchVariants, verbalNounStem } from '../memoryText.js';

/** Regression: the Phase 4 memory benchmark found questions that share a word with a memory only in an irregular Estonian form. */
describe('irregular Estonian word forms', () => {
  it.each([
    ['vend', 'venna'],
    ['tuba', 'toas'],
    ['vesi', 'vett'],
    ['ladu', 'laost'],
    ['pood', 'poe'],
    ['laps', 'laste'],
    ['mees', 'mehe'],
    ['käsi', 'käega'],
    ['uus', 'uue'],
    ['viga', 'vea'],
    ['tegema', 'teeb'],
    ['minema', 'läks'],
  ])('%s and %s share a stem', (lemma, form) => {
    expect(stem(form)).toBe(stem(lemma));
  });

  it('matches in both directions: the question may hold the inflected form, or the memory may', () => {
    expect(stemMatches(stem('venna'), 'vend')).toBe(true);
    expect(stemMatches(stem('tuba'), 'toas')).toBe(true);
    expect(stemMatches(stem('vesi'), 'vett')).toBe(true);
  });

  it('connects a question to a memory through such a word', () => {
    expect(significantStems('Mis ametit mu venna peab?')).toContain(stem('vend'));
    expect(stemOverlap('Mis sai Maardu vanast laost?', 'Vana ladu Maardus müüdi eelmisel aastal maha')).toBeGreaterThan(0.5);
  });

  it('leaves forms that are also English words alone', () => {
    expect(stem('last')).toBe('last');
    expect(stem('toad')).toBe('toad');
    expect(stem('load')).toBe('load');
  });

  it('does not connect unrelated short words', () => {
    expect(stemMatches(stem('tuba'), 'tuli')).toBe(false);
    expect(stemMatches(stem('vesi'), 'veski')).toBe(false);
  });

  // ---- Phase 5 additions ----
  it.each([
    ['naine', 'naisega'],
    ['inimene', 'inimeste'],
    ['poiss', 'poisid'],
    ['suvi', 'suvel'],
    ['käima', 'käisin'],
    ['käima', 'käivad'],
    ['elama', 'elab'],
    ['töötama', 'töötab'],
    ['ostma', 'ostsin'],
    ['maksma', 'maksan'],
    ['saatma', 'saadetakse'],
    ['andma', 'annab'],
    ['võtma', 'võttis'],
    ['ütlema', 'öelda'],
    ['sööma', 'sööb'],
    ['õppima', 'õpib'],
    ['lugema', 'loeb'],
    ['kolima', 'kolisin'],
  ])('%s and %s share a stem (added in Phase 5)', (lemma, form) => {
    expect(stem(form)).toBe(stem(lemma));
  });

  it('the same mechanism covers English irregular verbs', () => {
    expect(stem('sent')).toBe(stem('send'));
    expect(stem('bought')).toBe(stem('buy'));
    expect(stemSearchVariants(stem('send'))).toContain('sent');
    expect(stemSearchVariants(stem('write'))).toEqual(expect.arrayContaining(['wrote', 'written']));
  });

  it('lists the stored spellings a prefix search cannot reach', () => {
    // The dictionary form asked, an irregular form stored.
    expect(stemSearchVariants(stem('tuba'))).toEqual(expect.arrayContaining(['toas', 'toast', 'tuppa']));
    expect(stemSearchVariants(stem('käima'))).toEqual(expect.arrayContaining(['kaisin', 'kaib']));
    // An inflected four-letter word asked, its bare form stored.
    expect(stemSearchVariants(stem('kassi'))).toEqual(['kass']);
    expect(stemSearchVariants(stem('linna'))).toEqual(['linn']);
    // Nothing for a word that has no listed form and is not that shape.
    expect(stemSearchVariants(stem('projektiga'))).toEqual([]);
    expect(stemSearchVariants(stem('invoice'))).toEqual([]);
  });

  it('matches an inflected four-letter word to its bare form, and nothing longer or shorter', () => {
    expect(stemMatches(stem('kassi'), 'kass')).toBe(true);
    expect(stemMatches(stem('koera'), 'koer')).toBe(true);
    expect(stemMatches(stem('linnas'), 'linn')).toBe(true);
    expect(stemMatches(stem('kassi'), 'kassa')).toBe(false);
    expect(stemMatches(stem('linna'), 'lina')).toBe(false);
    expect(stemMatches(stem('projekti'), 'proj')).toBe(false);
  });

  it('is a bounded table: forms that are ordinary words of their own are still left out', () => {
    for (const word of ['last', 'soon', 'join', 'joon', 'muus']) expect(stem(word), word).toBe(regularStem(word));
  });

  it('keeps the ending-rule stem available, so signatures stored before a word was listed still match', () => {
    // "naise" was stemmed by the ending rules before Phase 5 and through the table since.
    expect(regularStem('naise')).not.toBe(stem('naise'));
    const variants = significantStemVariants('Mu naise nimi on Liis');
    expect(variants).toContain(stem('naise'));
    expect(variants).toContain(regularStem('naise'));
    // For a regular word both are the same and it appears once.
    expect(significantStemVariants('projektiga')).toEqual(significantStems('projektiga'));
  });

  it('keeps a two-letter word when it is a listed form of a longer one', () => {
    expect(significantStems('Mis mu õe nimi oli?')).toContain(stem('õde'));
    // Other two-letter words are still dropped.
    expect(significantStems('Ta on mu õe juures')).toEqual([stem('õde'), stem('juures')]);
  });
});

describe('Estonian verbal nouns', () => {
  it('gives the verb stem that also begins the verb forms', () => {
    for (const form of ['tagastamine', 'tagastamise', 'tagastamist', 'tagastamiseks', 'Tagastamisega']) expect(verbalNounStem(form)).toBe('tagast');
    for (const verbForm of ['tagastada', 'tagastab', 'tagastus', 'tagastamiseks']) expect(verbForm.startsWith(verbalNounStem('tagastamine')!)).toBe(true);
    expect(verbalNounStem('lugemine')).toBe('luge');
    expect(verbalNounStem('õppimine')).toBe('oppi');
  });

  it('leaves every other word alone, including English words with the same letters', () => {
    for (const word of ['determine', 'examine', 'famine', 'promise', 'premise', 'compromise', 'chemist', 'undermine', 'tagastada', 'kaup', 'mine']) expect(verbalNounStem(word)).toBeUndefined();
  });

  it('does not change stored stems', () => {
    // The stems that "forget this" signatures were built from stay what they were.
    expect(stem('tagastamine')).toBe(regularStem('tagastamine'));
  });
});
