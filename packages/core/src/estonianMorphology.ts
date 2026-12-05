/**
 * Estonian word formation, as rules, for searching at question time.
 *
 * These functions give extra word beginnings under which a question word
 * may occur in a text: the verb stem behind a verbal noun ("tagastamise" →
 * "tagast", which also begins "tagastada" and "tagastab"), behind an -us
 * noun ("tagastus"), an agent noun ("kasutaja" → "kasut"), a verb form
 * ("teatades", "kontrollitakse") or a comparative ("suurema" → "suur"); and
 * a separable particle written together with its verb ("ülesütlemise" →
 * "üles" + "ütle-"). They look only at letters: no dictionary, and no list
 * of words beyond the closed class of verb particles. They are used at
 * question time only; stored stems and "forget" signatures are not changed
 * by them. Input is expected folded (lower case, no diacritics).
 */

/** Shortest word beginning that is searched by. */
const MIN_PREFIX = 4;
/** Shortest base a derivation rule accepts before its last vowel is taken off. */
const MIN_BASE = 5;

/** The verb stem a vowel-final base gives: "tagasta" → "tagast", "teata" stays (too short to cut). */
function verbBase(base: string): string {
  return base.length > MIN_BASE && /[aeiu]$/.test(base) ? base.slice(0, -1) : base;
}

const CASES = ['', 'sse', 's', 'st', 'le', 'l', 'lt', 'ks', 'ni', 'na', 'ta', 'ga'];
const PLURAL_CASES = ['te', ...CASES.slice(1).map((c) => `te${c}`)];

/** Verbal noun, the full paradigm: -mine, -mise, -mist, -misel, -misele, -mised, -miste, -misi… */
const VERBAL_NOUN_ENDINGS = ['mine', 'mist', 'misi', 'mised', ...CASES.map((c) => `mise${c}`), ...PLURAL_CASES.map((c) => `mis${c}`)];
/** -us noun (tagastus, tagastuse, tagastust, tagastused, tagastuste, tagastusi). */
const US_NOUN_ENDINGS = ['us', 'ust', 'usi', 'used', ...CASES.map((c) => `use${c}`), ...PLURAL_CASES.map((c) => `us${c}`)];
/** Agent noun in -ja (kasutaja, kasutajad, kasutajate, kasutajaid). */
const AGENT_NOUN_ENDINGS = ['jat', 'jaid', 'jad', ...CASES.map((c) => `ja${c}`), ...PLURAL_CASES.map((c) => `ja${c}`)];
/** Verb forms: passive, participles, ma- and da-infinitive forms, gerund, 3rd person, past tense. */
const VERB_ENDINGS = ['takse', 'dakse', 'tavad', 'davad', 'tud', 'dud', 'nud', 'mata', 'maks', 'mast', 'mas', 'ma', 'des', 'tes', 'vad', 'sime', 'site', 'sin', 'sid', 'da', 'b'];
/** Comparative after the stem vowel (suure-m, odava-ma, kiire-mad) and superlative -im. */
const COMPARATIVE_ENDINGS = ['m', 'mat', 'maid', 'mad', ...CASES.slice(1).map((c) => `ma${c}`), 'ma', ...PLURAL_CASES.map((c) => `ma${c}`)];
const SUPERLATIVE_ENDINGS = ['im', 'imat', 'imad', ...CASES.slice(1).map((c) => `ima${c}`), 'ima'];

const byLength = (list: string[]) => [...new Set(list)].sort((a, b) => b.length - a.length);
const VN = byLength(VERBAL_NOUN_ENDINGS);
const US = byLength(US_NOUN_ENDINGS);
const AGENT = byLength(AGENT_NOUN_ENDINGS);
const VERB = byLength(VERB_ENDINGS);
const COMPARATIVE = byLength(COMPARATIVE_ENDINGS);
const SUPERLATIVE = byLength(SUPERLATIVE_ENDINGS);

function strip(word: string, endings: string[]): string[] {
  const out: string[] = [];
  for (const ending of endings) if (word.length > ending.length && word.endsWith(ending)) out.push(word.slice(0, -ending.length));
  return out;
}

export interface VerbalNoun {
  /** Word beginning to search by ("tagast", "teata", "maks"); undefined when it would be shorter than four letters. */
  stem?: string;
  /** The ma-infinitive the noun is made from ("ütlemise" → "utlema"), for the irregular-form tables. */
  infinitive: string;
}

/**
 * The verb behind an Estonian verbal noun in any case or number:
 * "tagastamine", "tagastamisel", "tagastamistest" → "tagast"; "maksmise" →
 * "maks". A base ending in a consonant is accepted only after t, s or d
 * (maks-mine, saat-mine, kand-mine), so English "determine" or "undermine"
 * and the adjectives "keskmine" and "järgmine" are not read as verbal nouns.
 */
export function estonianVerbalNoun(word: string): VerbalNoun | undefined {
  if (/\d/.test(word)) return undefined;
  for (const base of strip(word, VN)) {
    if (base.length < MIN_PREFIX) continue;
    const vowel = /[aeiu]$/.test(base);
    if (!vowel && !/[tsd]$/.test(base)) continue;
    const stem = verbBase(base);
    return stem.length >= MIN_PREFIX ? { stem, infinitive: `${base}ma` } : { infinitive: `${base}ma` };
  }
  return undefined;
}

/**
 * Further word beginnings for an Estonian word, by derivation and
 * inflection rules: -us nouns, -ja agent nouns, verb forms, comparatives
 * and superlatives. Each rule needs a base of at least five letters (four
 * for the superlative), which keeps short English words ("status",
 * "campus", "kliima") out. Returns beginnings of at least four letters,
 * never the word itself.
 */
export function estonianDerivedStems(word: string): string[] {
  if (/\d/.test(word) || word.length < MIN_BASE + 1) return [];
  const out = new Set<string>();
  const vn = estonianVerbalNoun(word);
  if (vn?.stem) out.add(vn.stem);
  // -us nouns: the base ends in a consonant (tagast-us, ülevaat-us); English -ous adjectives are left alone.
  if (!/ous$|ious|eous/.test(word)) for (const base of strip(word, US)) if (base.length >= MIN_BASE && /[^aeiouy]$/.test(base)) out.add(base);
  // Agent nouns: the base ends in a vowel (kasuta-ja, juhata-ja, õpeta-ja).
  for (const base of strip(word, AGENT)) if (base.length >= MIN_BASE && /[aeiu]$/.test(base)) out.add(verbBase(base));
  for (const base of strip(word, VERB)) {
    // A one-letter ending (3rd person -b) only after a vowel: tagasta-b, kontrolli-b.
    if (base.length < MIN_BASE) continue;
    if (word.endsWith('b') && !/[aeiu]$/.test(base)) continue;
    out.add(verbBase(base));
  }
  for (const base of strip(word, COMPARATIVE)) {
    if (base.length >= MIN_BASE && /[ae]$/.test(base)) out.add(base.slice(0, -1));
  }
  for (const base of strip(word, SUPERLATIVE)) if (base.length >= MIN_PREFIX && /[^aeiou]$/.test(base)) out.add(base);
  out.delete(word);
  return [...out].filter((s) => s.length >= MIN_PREFIX);
}

/**
 * Separable verb particles (folded): adverbs that are written together with
 * a verbal noun or an -us noun ("ülesütlemine", "etteteatamine",
 * "ülevaatus") and apart from the verb in a sentence ("üles öelda",
 * "teatades ette"). A closed grammatical class, not a vocabulary list.
 */
export const VERB_PARTICLES: readonly string[] = [
  'ules', 'ule', 'ette', 'ara', 'valja', 'sisse', 'labi', 'kokku', 'alla', 'maha', 'tagasi', 'edasi', 'kinni', 'lahti', 'juurde',
  'kaasa', 'umber', 'vastu', 'jarele', 'peale', 'pealt', 'korvale', 'vahele', 'esile', 'eemale', 'lahku', 'kaotsi', 'ligi', 'taha',
].sort((a, b) => b.length - a.length);

export interface ParticleSplit {
  particle: string;
  /** The rest of the word: a verbal noun, an -us noun or a verb form. */
  rest: string;
}

/**
 * A separable particle and the verb word it is written together with:
 * "ulesutlemise" → "ules" + "utlemise". Only when the rest is recognisably
 * a verbal noun, an -us noun or a verb form of at least five letters, so
 * "ulesanne" (a task) or "tagasiside" are not split.
 */
export function splitVerbParticle(word: string): ParticleSplit | undefined {
  if (/\d/.test(word)) return undefined;
  for (const particle of VERB_PARTICLES) {
    if (!word.startsWith(particle)) continue;
    const rest = word.slice(particle.length);
    if (rest.length < MIN_BASE) continue;
    if (estonianVerbalNoun(rest) || estonianDerivedStems(rest).length > 0) return { particle, rest };
  }
  return undefined;
}
