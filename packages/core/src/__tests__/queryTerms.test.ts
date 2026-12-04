import { describe, expect, it } from 'vitest';
import { analyzeQueryTerms, gradationVariants, pluralStem, regularStem, significantStems, stem } from '../memoryText.js';

describe('Estonian consonant gradation, as rules', () => {
  it('gives the other grade of the last consonant', () => {
    expect(gradationVariants('kauba')).toContain('kaup'); // kaup : kauba
    expect(gradationVariants('kaup')).toContain('kaub');
    expect(gradationVariants('pank')).toContain('pang'); // pank : panga
    expect(gradationVariants('hinna')).toContain('hind'); // hind : hinna
    expect(gradationVariants('hind')).toContain('hinn');
    expect(gradationVariants('pildi')).toContain('pilt'); // pilt : pildi
  });

  it('returns only forms of at least four letters, and nothing for numbers or words where the rule does not apply', () => {
    // "leht : lehe" and "mõtte : mõte" would give three-letter beginnings, too short to search by; the irregular-form table lists those words.
    expect(gradationVariants('leht')).toEqual([]);
    expect(gradationVariants('motte')).toEqual([]);
    expect(gradationVariants('2024')).toEqual([]);
    expect(gradationVariants('projekt')).toEqual([]); // t after k: no gradation
    expect(gradationVariants('tagast')).toEqual([]); // t after s
  });

  it('does not change stored stems', () => {
    expect(stem('kauba')).toBe('kauba');
    expect(regularStem('tulekustutite')).toBe('tulekustutit');
    expect(significantStems('kauba tagastamine')).toEqual(['kauba', 'tagastamin']);
  });
});

describe('the stem under a plural ending', () => {
  it('reaches the forms the single-ending rule cannot', () => {
    expect(pluralStem('tulekustutite')).toBe('tulekustut');
    expect('tulekustuteid'.startsWith(pluralStem('tulekustutite')!)).toBe(true);
    expect(pluralStem('paevade')).toBe('paeva');
    expect(pluralStem('klientidele')).toBeUndefined(); // the ordinary rule already reaches "klient"
    expect(pluralStem('auto')).toBeUndefined();
    expect(pluralStem('1002')).toBeUndefined();
  });
});

describe('analyzeQueryTerms', () => {
  it('gives each significant word its search forms', () => {
    const [kauba, tagastamine] = analyzeQueryTerms('kauba tagastamine');
    expect(kauba).toMatchObject({ word: 'kauba', stem: 'kauba', generic: false });
    expect(kauba!.graded).toContain('kaup');
    expect(tagastamine!.prefixes).toContain('tagast'); // also begins "tagastada"
  });

  it('chooses the same words as significantStems', () => {
    const text = 'Mitme päeva jooksul saab kaupa tagastada, and how many days is that?';
    expect(analyzeQueryTerms(text).map((t) => t.stem)).toEqual(significantStems(text));
  });

  it('marks question words in both languages, without dropping them', () => {
    const terms = analyzeQueryTerms('How many employees? Kui pikk on puhkus ja kellele see kehtib?');
    expect(terms.filter((t) => t.generic).map((t) => t.word)).toEqual(['many', 'pikk', 'kellele']);
    expect(terms.find((t) => t.word === 'employees')!.generic).toBe(false);
  });
});
