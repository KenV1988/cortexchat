import { describe, expect, it } from 'vitest';
import { estonianDerivedStems, estonianVerbalNoun, splitVerbParticle } from '../estonianMorphology.js';
import { analyzeQueryTerms, foldText, significantStemVariants, significantStems, stem } from '../memoryText.js';

const f = foldText;

describe('verbal nouns in every case and number', () => {
  it('give the verb stem for the whole paradigm', () => {
    for (const form of ['tagastamine', 'tagastamise', 'tagastamist', 'tagastamisel', 'tagastamisele', 'tagastamiseks', 'tagastamisega', 'tagastamised', 'tagastamiste', 'tagastamisi', 'tagastamistest']) {
      expect(estonianVerbalNoun(form)?.stem, form).toBe('tagast');
    }
  });

  it('accept a consonant before -mine only after t, s or d', () => {
    expect(estonianVerbalNoun('maksmise')?.stem).toBe('maks');
    expect(estonianVerbalNoun('saatmine')?.stem).toBe('saat');
    // Not verbal nouns: English words and the -mine adjectives "keskmine", "järgmine".
    for (const word of ['determine', 'undermine', 'examine', 'promise', 'premise', 'chemist', 'keskmine', 'jargmine', 'mine']) expect(estonianVerbalNoun(word)?.stem, word).toBeUndefined();
  });

  it('name the ma-infinitive, so a listed irregular verb is reached', () => {
    expect(estonianVerbalNoun(f('ütlemise'))?.infinitive).toBe('utlema');
    expect(estonianVerbalNoun('tegemine')?.infinitive).toBe('tegema');
  });
});

describe('derived word beginnings', () => {
  it('-us nouns, -ja agent nouns, verb forms and comparatives reach the verb or adjective stem', () => {
    expect(estonianDerivedStems('tagastus')).toContain('tagast');
    expect(estonianDerivedStems('tagastuste')).toContain('tagast');
    expect(estonianDerivedStems('kasutajate')).toContain('kasut');
    expect(estonianDerivedStems('vahetada')).toContain('vahet');
    expect(estonianDerivedStems('kontrollitakse')).toContain('kontroll');
    expect(estonianDerivedStems('teatades')).toContain('teata');
    expect(estonianDerivedStems('tagastab')).toContain('tagast');
    expect(estonianDerivedStems('suurema')).toContain('suur');
    expect(estonianDerivedStems('kiiremad')).toContain('kiir');
    expect(estonianDerivedStems('suurim')).toContain('suur');
  });

  it('leave short words and English -ous adjectives alone', () => {
    for (const word of ['status', 'campus', 'bonus', 'kliima', 'firma', 'numerous', 'previous']) expect(estonianDerivedStems(word), word).toEqual([]);
  });
});

describe('separable particles written together with the verb', () => {
  it('split only when the rest is a verb word', () => {
    expect(splitVerbParticle(f('ülesütlemise'))).toEqual({ particle: 'ules', rest: 'utlemise' });
    expect(splitVerbParticle('etteteatamise')).toEqual({ particle: 'ette', rest: 'teatamise' });
    expect(splitVerbParticle('sisselogimine')).toEqual({ particle: 'sisse', rest: 'logimine' });
    // "ülesanne" (a task) and "tagasiside" (feedback) are not particle + verb.
    expect(splitVerbParticle(f('ülesanne'))).toBeUndefined();
    expect(splitVerbParticle('tagasiside')).toBeUndefined();
  });
});

describe('analyzeQueryTerms with the derivation rules', () => {
  it('gives a particle compound its parts, with the irregular forms of the verb', () => {
    const term = analyzeQueryTerms('Kui pikk on lepingu ülesütlemise etteteatamise aeg?').find((t) => t.word === 'ulesutlemise')!;
    expect(term.components[0]).toEqual({ prefixes: [], exact: ['ules'] });
    expect(term.components[1]!.exact).toContain('oelda');
  });

  it('does not apply the Estonian rules to an English question, except to words with Estonian letters', () => {
    const [status, system] = analyzeQueryTerms('What is the status of the system?');
    expect(status!.prefixes).toEqual([status!.stem]);
    expect(system!.prefixes).toEqual([system!.stem]);
    const mixed = analyzeQueryTerms('Which documents does the kasutaja need for the maksetähtaeg?');
    expect(mixed.find((t) => t.word === 'kasutaja')!.prefixes).toEqual(['kasutaj']); // no Estonian letter, English question
    expect(analyzeQueryTerms('Mida kasutaja vajab?').find((t) => t.word === 'kasutaja')!.prefixes).toContain('kasut');
  });

  it('gives an English-looking Estonian form only to a question that reads as Estonian', () => {
    expect(analyzeQueryTerms('Mis on minu laste nimed?').find((t) => t.word === 'laste')!.ambiguous).toEqual(['last']);
    expect(analyzeQueryTerms('What did the children do last week?').every((t) => t.ambiguous.length === 0)).toBe(true);
  });

  it('leaves stored stems and "forget" signatures unchanged', () => {
    expect(stem('tagastamine')).toBe('tagastamin');
    expect(stem('suurema')).toBe('suurem');
    expect(significantStems('lepingu ülesütlemise etteteatamise aeg')).toEqual(['leping', 'ulesutlemis', 'etteteatamis', 'aeg']);
    expect(significantStemVariants('Kaupa saab tagastada')).toEqual(['kaupa', 'tagastad']);
  });
});
