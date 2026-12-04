import { describe, expect, it } from 'vitest';
import { significantStems, stem, stemMatches, stemOverlap } from '../memoryText.js';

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
});
