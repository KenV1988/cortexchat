import { estonianDerivedStems, estonianVerbalNoun, splitVerbParticle } from './estonianMorphology.js';
import { detectLanguage } from './language.js';

/**
 * Text helpers shared by memory search, duplicate detection, entity
 * recognition and the natural-language memory commands. Pure and
 * synchronous; Estonian and English are treated alike.
 */

/** Lower-cases and removes diacritics (õ→o, ä→a, š→s), matching the full-text index's own folding. */
export function foldText(text: string): string {
  return text
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '');
}

/** Folded words and numbers of a text, in order. */
export function tokenizeWords(text: string): string[] {
  return foldText(text).match(/[\p{L}\p{N}]+/gu) ?? [];
}

/** Function words (English and Estonian, folded) that carry no retrieval signal. */
export const MEMORY_STOPWORDS: ReadonlySet<string> = new Set(
  [
    // English
    'the', 'and', 'but', 'for', 'with', 'about', 'this', 'that', 'these', 'those', 'was', 'were', 'are', 'have', 'has', 'had',
    'does', 'did', 'can', 'could', 'will', 'would', 'should', 'you', 'your', 'yours', 'not', 'what', 'when', 'where', 'which',
    'how', 'why', 'who', 'remember', 'know', 'tell', 'please', 'her', 'his', 'our', 'their', 'from', 'into', 'than', 'then',
    'them', 'they', 'there', 'here', 'been', 'being', 'also', 'just', 'some', 'any', 'all', 'more', 'most', 'very', 'use',
    'using', 'used', 'want', 'need', 'like', 'get', 'got', 'let', 'make', 'made', 'its', 'via', 'per', 'out', 'off', 'now',
    'again', 'same', 'before', 'after', 'last', 'previous', 'time', 'thing', 'things', 'something', 'anything',
    // Estonian
    'mis', 'kes', 'kus', 'kas', 'kui', 'kuidas', 'miks', 'millal', 'see', 'seda', 'selle', 'need', 'oli', 'olid', 'ole', 'olen',
    'oled', 'ning', 'aga', 'või', 'ega', 'mul', 'sul', 'mina', 'sina', 'tema', 'meie', 'teie', 'palun', 'mäletad', 'minu', 'sinu',
    'mulle', 'sulle', 'mind', 'sind', 'oma', 'mida', 'kelle', 'pole', 'siis', 'veel', 'juba', 'nii', 'nagu', 'kuna', 'sest',
    'ära', 'ei', 'ja', 'et', 'on', 'ka', 'ma', 'sa', 'me', 'te', 'ta', 'nad', 'mu', 'su', 'selles', 'sellest', 'seal', 'siin',
    'enne', 'pärast', 'koos', 'kohta', 'jaoks', 'midagi', 'kõik', 'iga', 'väga', 'saab', 'saan', 'tahan', 'vaja', 'tead',
  ].map(foldText),
);

const SUFFIXES = [
  // Estonian case and plural endings
  'dega', 'tega', 'lele', 'tele', 'dele', 'sse', 'ste', 'des', 'tes', 'iks', 'ile', 'ilt', 'ist', 'ina', 'ini', 'ide',
  'ga', 'le', 'lt', 'st', 'ks', 'ni', 'na', 'ta', 'id',
  // English
  'ations', 'ation', 'ings', 'ing', 'edly', 'ies', 'ed', 'es', 'ly',
  's', 'd',
].sort((a, b) => b.length - a.length);
const MIN_STEM = 4;

/**
 * A light, deterministic stem: one case/plural ending removed, then one
 * trailing vowel. The result is meant for PREFIX matching ("projekt" finds
 * projekt, projekti, projektiga, projects), not as a dictionary form.
 */
/** Common English verb forms that no suffix rule connects to their base form. */
const IRREGULAR: Record<string, string> = {
  sent: 'send', built: 'build', made: 'make', wrote: 'write', written: 'write', chose: 'choose', chosen: 'choose', ran: 'run',
  bought: 'buy', sold: 'sell', paid: 'pay', kept: 'keep', held: 'hold', took: 'take', taken: 'take', gave: 'give', given: 'give',
  went: 'go', gone: 'go', began: 'begin', begun: 'begin', broke: 'break', broken: 'break', found: 'find', lost: 'lose',
  met: 'meet', spoke: 'speak', spoken: 'speak', told: 'tell', said: 'say', knew: 'know', known: 'know', left: 'leave',
  spent: 'spend', taught: 'teach', thought: 'think', brought: 'bring', hosted: 'host', hosting: 'host',
};

/**
 * Common Estonian words whose inflected forms do not begin with the dictionary
 * form (vend → venna, tuba → toas, vesi → vett, tegema → teeb), so cutting an
 * ending cannot connect them. Keys are folded (no diacritics). This is a small
 * table of frequent words, not a morphological analyser: a word that is not
 * here and changes its stem is still missed. Forms that are also ordinary
 * English words ("last", "toad", "load") are left out on purpose.
 */
const IRREGULAR_ET_FORMS: Record<string, string[]> = {
  vend: ['venna', 'vennale', 'vennal', 'vennaga', 'vennalt', 'vennad', 'vendade'],
  ode: ['oe', 'oele', 'oega', 'oed'],
  poeg: ['poja', 'poega', 'pojad', 'pojale', 'pojaga'],
  tutar: ['tutre', 'tutart', 'tutred', 'tutrele', 'tutrega'],
  sober: ['sobra', 'sopra', 'sobrad', 'sobrale', 'sobraga', 'soprade'],
  laps: ['lapse', 'lapsed', 'laste', 'lapsi', 'lapsele', 'lastele', 'lastega', 'lapsega'],
  mees: ['mehe', 'meest', 'mehed', 'meeste', 'mehele', 'mehega', 'mehi'],
  kasi: ['kae', 'katt', 'kaed', 'kaega', 'kaes', 'katte', 'kate'],
  tuba: ['toa', 'toas', 'tuppa', 'toast', 'tubade', 'tube', 'tubades'],
  vesi: ['vee', 'vett', 'vees', 'veega', 'veest', 'vette'],
  ladu: ['lao', 'laos', 'laost', 'lattu', 'laod', 'ladude'],
  pood: ['poe', 'poes', 'poest', 'poodi', 'poed', 'poodide', 'poega'],
  uus: ['uue', 'uut', 'uued', 'uues', 'uude', 'uute', 'uusi', 'uuest', 'uuele'],
  aeg: ['aja', 'aega', 'ajad', 'aegade'],
  koht: ['koha', 'kohas', 'kohad', 'kohale', 'kohast'],
  luba: ['loa', 'loaga', 'loata', 'lubade'],
  viga: ['vea', 'vead', 'veaga', 'vigade', 'vigu', 'veast'],
  hind: ['hinna', 'hinda', 'hinnad', 'hindade', 'hinnaga', 'hinnast'],
  leht: ['lehe', 'lehte', 'lehed', 'lehel', 'lehele', 'lehelt', 'lehtede'],
  kiri: ['kirja', 'kirjad', 'kirjas', 'kirjale', 'kirjade'],
  pilt: ['pildi', 'pilti', 'pildid', 'pildil', 'piltide'],
  pank: ['panga', 'panka', 'pangas', 'pangad', 'pangast', 'pangale'],
  mote: ['motte', 'motted', 'motet', 'motete'],
  minema: ['laheb', 'lahen', 'lahme', 'lahevad', 'laks', 'laksin', 'laksid', 'lainud', 'minna', 'mindud'],
  tegema: ['teeb', 'teen', 'teeme', 'teevad', 'tegi', 'tegin', 'tegid', 'tehtud', 'teha', 'teinud'],
  tulema: ['tuleb', 'tulen', 'tuleme', 'tulevad', 'tulin', 'tulid', 'tulnud', 'tulla'],
  nagema: ['naeb', 'naen', 'naeme', 'naevad', 'nagi', 'nagin', 'nainud', 'naha'],
  // Added in Phase 5: more family and everyday nouns, and frequent verbs whose
  // present and past forms do not begin with the -ma form.
  naine: ['naise', 'naist', 'naised', 'naiste', 'naisele', 'naisega'],
  inimene: ['inimese', 'inimest', 'inimesed', 'inimeste', 'inimesele', 'inimesega', 'inimesi'],
  poiss: ['poisi', 'poissi', 'poisid', 'poiste', 'poisile', 'poisiga'],
  suvi: ['suve', 'suvel', 'suvest', 'suved', 'suvede', 'suveks'],
  talv: ['talve', 'talvel', 'talvest', 'talved', 'talveks'],
  sugis: ['sugise', 'sugisel', 'sugisest', 'sugiseks'],
  aasta: ['aastal', 'aastat', 'aastad', 'aastate', 'aastast', 'aastaks'],
  kaima: ['kain', 'kaib', 'kaime', 'kaivad', 'kaisin', 'kais', 'kaisid', 'kainud', 'kaia', 'kaidud'],
  elama: ['elan', 'elab', 'elame', 'elavad', 'elasin', 'elas', 'elasid', 'elanud', 'elada'],
  tootama: ['tootan', 'tootab', 'tootame', 'tootavad', 'tootas', 'tootasin', 'tootanud', 'tootada'],
  ostma: ['ostan', 'ostab', 'ostis', 'ostsin', 'ostnud', 'osta', 'ostetud'],
  muuma: ['muun', 'muub', 'muusin', 'muudi', 'muua', 'muudud', 'muunud'],
  maksma: ['maksan', 'maksab', 'maksis', 'maksin', 'maksnud', 'maksta', 'makstud'],
  saatma: ['saadan', 'saadab', 'saatis', 'saatsin', 'saatnud', 'saata', 'saadetud', 'saadetakse'],
  andma: ['annan', 'annab', 'andis', 'andsin', 'andnud', 'anda', 'antud'],
  votma: ['votan', 'votab', 'vottis', 'votsin', 'votnud', 'votta', 'voetud'],
  panema: ['panen', 'paneb', 'pani', 'panin', 'pannud', 'panna', 'pandud'],
  utlema: ['utlen', 'utleb', 'utles', 'utlesin', 'oelda', 'oeldud', 'oelnud'],
  sooma: ['soob', 'soi', 'soin', 'soonud', 'suua'],
  jooma: ['joob', 'joi', 'joonud', 'juua'],
  oppima: ['opin', 'opib', 'oppis', 'oppisin', 'oppinud', 'oppida', 'opitud'],
  lugema: ['loen', 'loeb', 'luges', 'lugesin', 'lugenud', 'lugeda', 'loetud'],
  kolima: ['kolin', 'kolib', 'kolis', 'kolisin', 'kolinud', 'kolida'],
  puhkama: ['puhkan', 'puhkab', 'puhkas', 'puhkasin', 'puhkanud', 'puhata'],
};
for (const [lemma, forms] of Object.entries(IRREGULAR_ET_FORMS)) for (const form of forms) IRREGULAR[form] ??= lemma;
// "poega" is both "son" (partitive) and a rare form of "shop"; the family word wins.
IRREGULAR.poega = 'poeg';
delete IRREGULAR.naha; // also "of the skin / leather"

/**
 * Forms of listed words that are also ordinary English words, so they are
 * kept out of the stemming tables above ("last" is the partitive of "laps",
 * "load" the plural of "luba", "toad" of "tuba"). They are searched only
 * from a question that reads as Estonian, and only as whole words.
 */
const ENGLISH_LOOKING_ET_FORMS: Record<string, string[]> = {
  laps: ['last'],
  luba: ['load'],
  tuba: ['toad'],
};

/** The stem by the ending rules alone, without the irregular-form tables. */
export function regularStem(word: string): string {
  let w = foldText(word);
  if (w.length <= MIN_STEM || /\d/.test(w)) return w;
  for (const suffix of SUFFIXES) {
    // A one-letter ending is only trusted on a longer word ("world" keeps its d).
    const least = suffix.length === 1 ? MIN_STEM + 1 : MIN_STEM;
    if (w.length - suffix.length >= least && w.endsWith(suffix)) {
      w = w.slice(0, -suffix.length);
      break;
    }
  }
  if (w.length > MIN_STEM + 1 && /[aeiu]$/.test(w)) w = w.slice(0, -1);
  return w;
}

export function stem(word: string): string {
  const w = foldText(word);
  return regularStem(IRREGULAR[w] ?? w);
}

/** Every listed form (and the dictionary form) by the stem they share. */
const FORMS_BY_STEM: Map<string, string[]> = (() => {
  const map = new Map<string, Set<string>>();
  for (const [form, base] of Object.entries(IRREGULAR)) {
    const key = regularStem(base);
    const set = map.get(key) ?? new Set<string>([base]);
    set.add(form);
    map.set(key, set);
  }
  return new Map([...map].map(([key, set]) => [key, [...set]]));
})();

/**
 * Other spellings under which a stemmed query word may be stored, for an
 * exact-word search beside the prefix search: the listed irregular forms
 * of the word ("tuba" → toas, toast, tuppa…; "send" → sent), and for a
 * five-letter stem ending in a vowel the same word without it ("kassi" →
 * kass, "linna" → linn), which the prefix search cannot reach. Limited to
 * the tables in this file; not a morphological analyser.
 */
export function stemSearchVariants(stemmed: string): string[] {
  const out = new Set<string>(FORMS_BY_STEM.get(stemmed) ?? []);
  if (stemmed.length === MIN_STEM + 1 && /[aeiu]$/.test(stemmed) && !/\d/.test(stemmed)) out.add(stemmed.slice(0, -1));
  out.delete(stemmed);
  return [...out];
}

/**
 * The verb stem of an Estonian verbal noun, for a prefix search:
 * "tagastamine", "tagastamisele", "tagastamistest" → "tagast", which also
 * begins "tagastada", "tagastab" and "tagastus". The ending rules alone
 * leave "tagastamin", which begins none of them. Stored stems are not
 * changed by it; undefined for every other word (see `estonianVerbalNoun`).
 */
export function verbalNounStem(word: string): string | undefined {
  return estonianVerbalNoun(foldText(word))?.stem;
}

/** The listed irregular forms of a ma-infinitive ("utlema" → oelda, utleb…), with the infinitive itself; empty when it is not listed. */
function infinitiveForms(infinitive: string): string[] {
  const forms = IRREGULAR_ET_FORMS[infinitive];
  return forms ? [infinitive, ...forms] : [];
}

const SONORANT_OR_VOWEL = /[aeioulmnr]$/;

/**
 * Estonian consonant gradation, as rules: the other grade of a stem's last
 * consonant, for a prefix search beside the stem itself. "kauba" and
 * "kaupa", "panga" and "pank", "hinna" and "hind", "lehe" and "leht",
 * "mõtte" and "mõte" are the same word in two grades, and cutting an ending
 * cannot connect them. Covered: single and double p/t/k, b/d/g against
 * p/t/k, mb/nd/ld/rd against mm/nn/ll/rr, ht against h. Not covered: a
 * consonant that disappears with a vowel change ("tuba" / "toa", "aeg" /
 * "aja" — the irregular-form table lists the frequent ones) and b against
 * v. The rules look only at letters, so they also fire on a word of another
 * language ("card" → "cart"); callers give such a match less weight than a
 * match of the stem. Used at query time only — stored stems are unchanged.
 */
export function gradationVariants(stemmed: string): string[] {
  let base = foldText(stemmed);
  if (/\d/.test(base)) return [];
  if (base.length > MIN_STEM && /[aeiu]$/.test(base)) base = base.slice(0, -1);
  if (base.length < 3) return [];
  const out = new Set<string>();
  const head = base.slice(0, -1);
  const last = base.slice(-1);
  const two = base.slice(-2);
  const before = base.slice(0, -2);
  const voiced: Record<string, string> = { p: 'b', t: 'd', k: 'g' };
  const voiceless: Record<string, string> = { b: 'p', d: 't', g: 'k' };
  const assimilated: Record<string, string> = { mb: 'mm', nd: 'nn', ld: 'll', rd: 'rr' };
  if (two === 'pp' || two === 'tt' || two === 'kk') out.add(head);
  else if (two === 'ht') out.add(head);
  else if (last in voiced && SONORANT_OR_VOWEL.test(head)) {
    out.add(head + voiced[last]);
    out.add(base + last);
  } else if (last in voiceless && SONORANT_OR_VOWEL.test(head)) out.add(head + voiceless[last]);
  else if (last === 'h' && /[aeiou]$/.test(head)) out.add(`${base}t`);
  if (two in assimilated) out.add(before + assimilated[two]);
  for (const [strong, weak] of Object.entries(assimilated)) if (two === weak) out.add(before + strong);
  out.delete(base);
  return [...out].filter((v) => v.length >= MIN_STEM);
}

const PLURAL_ENDING = /^(.{3,}?)(?:(?:te|de)(?:le|lt|l|sse|s|st|ks|ga|ta|ni|na)?|[aeiu]?id|sid)$/;

/**
 * The stem under an Estonian plural ending, for a prefix search:
 * "tulekustutite" → "tulekustut", which also begins "tulekustuteid" and
 * "tulekustutid". The ordinary ending rules remove one ending and leave
 * "tulekustutit". Query time only; undefined when nothing shorter results.
 */
export function pluralStem(word: string): string | undefined {
  const w = foldText(word);
  if (/\d/.test(w)) return undefined;
  const match = w.match(PLURAL_ENDING);
  if (!match) return undefined;
  let base = match[1]!;
  if (base.length > MIN_STEM + 1 && /[aeiu]$/.test(base)) base = base.slice(0, -1);
  return base.length >= MIN_STEM && base !== regularStem(w) ? base : undefined;
}

/**
 * Words of a question that say what kind of answer is wanted, not what it
 * is about ("how many", "kui pikk"). They still take part in the search;
 * they count for little when judging whether a passage is about the
 * question. A closed class of interrogative quantity and manner words.
 */
const QUESTION_WORDS: ReadonlySet<string> = new Set(
  [
    'many', 'much', 'long', 'often', 'far', 'big', 'large', 'old', 'fast', 'quickly', 'soon', 'happened', 'happens', 'mean', 'means', 'called', 'set', 'work', 'works',
    'may', 'must', 'might', 'shall', 'whom', 'whose', 'back',
    'mitu', 'mitme', 'mitut', 'palju', 'pikk', 'pika', 'suur', 'suurt', 'suure', 'kaua', 'tihti', 'sageli', 'kiiresti', 'vana', 'kaugel', 'tuleb', 'tohib', 'voib', 'peab', 'tehakse', 'toimub', 'asub', 'kestab',
    'kellele', 'kellel', 'kellelt', 'keda', 'millele', 'millel', 'millest', 'mille', 'milline', 'millise', 'millist', 'missugune',
  ].map(foldText),
);

/** One significant word of a question, with every form under which a text may hold it. */
export interface QueryTerm {
  /** The folded word as written. */
  word: string;
  stem: string;
  /** Word beginnings that count as this word: the stem, the verb stem of a verbal noun, the stem under a plural ending. */
  prefixes: string[];
  /** Whole words that count as this word (listed irregular forms). */
  exact: string[];
  /** Word beginnings in the other consonant grade: a weaker sign than `prefixes`. */
  graded: string[];
  /**
   * Whole Estonian forms that are also English words ("last" of "laps"),
   * given only for a question that reads as Estonian. A match counts only
   * in a text that does not read as English.
   */
  ambiguous: string[];
  /**
   * A separable particle written together with its verb ("ülesütlemise" =
   * "üles" + "ütlemise"): the parts, each with its own forms. A text that
   * holds every part ("üles öelda") holds the word. Empty for other words.
   */
  components: Array<{ prefixes: string[]; exact: string[] }>;
  /** A question word ("many", "pikk"): little weight when judging relevance. */
  generic: boolean;
}

const ESTONIAN_LETTER = /[õäöüšž]/i;

/**
 * The significant words of a question (as `significantStems` chooses them),
 * each with its search forms. The Estonian derivation rules
 * (`estonianDerivedStems`, `splitVerbParticle`) are applied unless the
 * question reads as English; in an English question only to words written
 * with Estonian letters ("maksetähtaeg"), so "status" or "system" are left
 * as they are.
 */
export function analyzeQueryTerms(text: string): QueryTerm[] {
  const out = new Map<string, QueryTerm>();
  const language = detectLanguage(text).language;
  const english = language === 'en';
  const readsEstonian = language === 'et';
  for (const raw of text.match(/[\p{L}\p{M}\p{N}]+/gu) ?? []) {
    const word = foldText(raw);
    if (word.length < 3 && !/\d/.test(word) && !(word in IRREGULAR)) continue;
    if (MEMORY_STOPWORDS.has(word)) continue;
    const stemmed = stem(word);
    if (out.has(stemmed)) continue;
    const estonian = !english || ESTONIAN_LETTER.test(raw);
    const prefixes = [stemmed];
    const add = (extra: string | undefined) => {
      if (extra && !prefixes.includes(extra)) prefixes.push(extra);
    };
    add(verbalNounStem(word));
    add(pluralStem(word));
    if (estonian) for (const extra of estonianDerivedStems(word)) add(extra);
    const exact = new Set(stemSearchVariants(stemmed));
    const ambiguous = readsEstonian ? Object.entries(ENGLISH_LOOKING_ET_FORMS).flatMap(([lemma, forms]) => (stem(lemma) === stemmed ? forms : [])) : [];
    const noun = estonianVerbalNoun(word);
    if (noun) for (const form of infinitiveForms(noun.infinitive)) exact.add(form);
    const components: QueryTerm['components'] = [];
    const split = estonian ? splitVerbParticle(word) : undefined;
    if (split) {
      const restNoun = estonianVerbalNoun(split.rest);
      const restPrefixes = [...new Set([regularStem(split.rest), ...(restNoun?.stem ? [restNoun.stem] : []), ...estonianDerivedStems(split.rest)])].filter((p) => p.length >= MIN_STEM);
      components.push({ prefixes: [], exact: [split.particle] }, { prefixes: restPrefixes, exact: restNoun ? infinitiveForms(restNoun.infinitive) : [] });
    }
    const graded = [...new Set(prefixes.flatMap((p) => gradationVariants(p)))].filter((g) => !prefixes.includes(g));
    exact.delete(stemmed);
    out.set(stemmed, { word, stem: stemmed, prefixes, exact: [...exact], ambiguous, graded, components, generic: QUESTION_WORDS.has(word) });
  }
  return [...out.values()];
}

/** Two stems name the same word when one is a prefix of the other (both may come from inflected forms). */
function sameStem(a: string, b: string): boolean {
  if (a === b) return true;
  if (a.length < MIN_STEM || b.length < MIN_STEM) return false;
  return a.startsWith(b) || b.startsWith(a);
}

/**
 * `significantStems` plus, for every word the irregular tables change, its
 * stem by the ending rules alone. Used where stems were stored earlier
 * (the "forget this" signatures): a table that grew must not stop an
 * older signature from matching.
 */
export function significantStemVariants(text: string): string[] {
  const seen = new Set<string>();
  for (const word of tokenizeWords(text)) {
    // Very short words carry no signal, except a listed irregular form ("õe" is "õde").
    if (word.length < 3 && !/\d/.test(word) && !(word in IRREGULAR)) continue;
    if (MEMORY_STOPWORDS.has(word)) continue;
    seen.add(stem(word));
    seen.add(regularStem(word));
  }
  return [...seen];
}

/** Stems of the significant words of a text: stopwords and very short words removed, de-duplicated, in order. */
export function significantStems(text: string): string[] {
  const seen = new Set<string>();
  for (const word of tokenizeWords(text)) {
    // Very short words carry no signal, except a listed irregular form ("õe" is "õde").
    if (word.length < 3 && !/\d/.test(word) && !(word in IRREGULAR)) continue;
    if (MEMORY_STOPWORDS.has(word)) continue;
    seen.add(stem(word));
  }
  return [...seen];
}

/** The longest run of letters after a stem that is still treated as an inflection of the same word. */
const MAX_ENDING = 6;

/** Whether a word of a text matches a query stem (prefix match either way, so both may be inflected). */
export function stemMatches(queryStem: string, word: string): boolean {
  const w = foldText(word);
  // An ending, not a second word: "raamat" finds raamatut and raamatutega, not raamatupidaja.
  // An irregular form is matched through its dictionary form whatever its length ("toas" for the stem of "tuba").
  if ((w.startsWith(queryStem) && w.length - queryStem.length <= MAX_ENDING) || (queryStem.length > MIN_STEM && stem(w) === queryStem) || (w in IRREGULAR && stem(w) === queryStem)) return true;
  // The question holds the inflected form of a four-letter word and the text its bare form: "kassi" and "kass", "linna" and "linn".
  return queryStem.length === MIN_STEM + 1 && w.length === MIN_STEM && queryStem.startsWith(w) && /[aeiu]$/.test(queryStem);
}

/** Share of the smaller stem set found in the larger: 1 for the same statement, near 0 for unrelated ones. */
export function stemOverlap(a: string, b: string): number {
  const sa = significantStems(a);
  const sb = significantStems(b);
  if (sa.length === 0 || sb.length === 0) return 0;
  const [small, large] = sa.length <= sb.length ? [sa, sb] : [sb, sa];
  return small.filter((s) => large.some((l) => sameStem(l, s))).length / small.length;
}

/** Jaccard similarity of two texts' stem sets. */
export function stemJaccard(a: string, b: string): number {
  const sa = significantStems(a);
  const sb = significantStems(b);
  if (sa.length === 0 || sb.length === 0) return 0;
  const both = sa.filter((s) => sb.some((l) => sameStem(l, s))).length;
  return both / (sa.length + sb.length - both);
}

/** Text reduced to what makes two statements "the same": folded words, single spaces. */
export function normalizeForHash(text: string): string {
  return tokenizeWords(text).join(' ');
}

/** Optimal-string-alignment edit distance (insert, delete, substitute, swap neighbours), cut off above `max`. */
export function editDistance(a: string, b: string, max = 2): number {
  if (a === b) return 0;
  if (Math.abs(a.length - b.length) > max) return max + 1;
  const prev2: number[] = [];
  let prev: number[] = Array.from({ length: b.length + 1 }, (_, j) => j);
  let prevPrev: number[] = prev2;
  for (let i = 1; i <= a.length; i++) {
    const row: number[] = [i];
    let best = i;
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let value = Math.min((prev[j] ?? 0) + 1, (row[j - 1] ?? 0) + 1, (prev[j - 1] ?? 0) + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) value = Math.min(value, (prevPrev[j - 2] ?? 0) + 1);
      row[j] = value;
      if (value < best) best = value;
    }
    if (best > max) return max + 1;
    prevPrev = prev;
    prev = row;
  }
  return prev[b.length] ?? max + 1;
}

/** How many typing mistakes are tolerated in a word of this length. */
export function typoTolerance(word: string): number {
  return word.length >= 8 ? 2 : word.length >= 5 ? 1 : 0;
}

// ---------------------------------------------------------------------------
// Exact identifiers
// ---------------------------------------------------------------------------

const URL_RE = /\bhttps?:\/\/[^\s<>"'`)\]]+/gi;
const DOMAIN_RE = /\b(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+(?:[a-z]{2,24})\b(?:\/[^\s<>"'`)\]]*)?/gi;
const EMAIL_RE = /\b[\w.+-]+@[\w-]+(?:\.[\w-]+)+\b/g;
const PATH_RE = /(?:^|[\s"'`(])((?:[A-Za-z]:\\|\.{0,2}\/)?(?:[\w.@-]+[\\/])+[\w.@-]+)/g;
const VERSION_RE = /\bv?\d+\.\d+(?:\.\d+){0,2}(?:-[\w.]+)?\b/g;
const CODE_RE = /`([^`\n]{2,80})`/g;
/** Words that mix letters with digits, or are joined by - or _ : ticket keys, branch names, ids. */
const MIXED_RE = /\b(?=[\w-]*\d)(?=[\w-]*[A-Za-z])[A-Za-z0-9]+(?:[-_][A-Za-z0-9]+)*\b|\b[A-Za-z0-9]+(?:[_-][A-Za-z0-9]+){1,}\b/g;

/**
 * Things that must match exactly or not at all: URLs, domains, e-mail
 * addresses, paths, version numbers, quoted code, ticket and branch names.
 */
export function extractIdentifiers(text: string): string[] {
  const found = new Set<string>();
  const add = (value: string | undefined) => {
    const v = value?.trim().replace(/[.,;:!?]+$/, '');
    if (v && v.length >= 3 && v.length <= 200) found.add(v);
  };
  for (const m of text.matchAll(URL_RE)) add(m[0]);
  for (const m of text.matchAll(EMAIL_RE)) add(m[0]);
  for (const m of text.matchAll(DOMAIN_RE)) {
    // "e.g." or "i.e" are not domains: require a known shape (a dot followed by 2+ letters and a longer name).
    if (m[0].length >= 5 && !/^(e\.g|i\.e|etc\.)/i.test(m[0])) add(m[0]);
  }
  for (const m of text.matchAll(PATH_RE)) add(m[1]);
  for (const m of text.matchAll(VERSION_RE)) add(m[0]);
  for (const m of text.matchAll(CODE_RE)) add(m[1]);
  for (const m of text.matchAll(MIXED_RE)) if (m[0].length >= 4) add(m[0]);
  return [...found];
}

export type ExactValueType = 'url' | 'domain' | 'email' | 'path' | 'version' | 'hash' | 'code' | 'identifier' | 'number' | 'date' | 'time';

export interface ExactValue {
  type: ExactValueType;
  /** Exactly as written in the text: case and punctuation inside the value are kept. */
  value: string;
}

const HASH_RE = /\b(?=[0-9a-f]*\d)(?=[0-9a-f]*[a-f])[0-9a-f]{7,64}\b/g;
const ISO_DATE_RE = /\b\d{4}-\d{2}-\d{2}\b/g;
const DOTTED_DATE_RE = /\b\d{1,2}\.\s?\d{1,2}\.\s?\d{4}\b/g;
const CLOCK_RE = /\b(?:[01]?\d|2[0-3])[:.][0-5]\d\b|(?<![\p{L}])kell\s+\d{1,2}(?:[:.][0-5]\d)?(?![\d\p{L}])/giu;
const NUMBER_RE = /(?<![\w.-])\d[\d ]{2,}\d(?![\w-]|\.\d)|(?<![\w.-])\d{3,}(?![\w-]|\.\d)/g;

/**
 * Exact values written in a text, with their kind: the things a person asks
 * to have repeated character for character (addresses, hashes, paths,
 * versions, commands, ticket keys, reference numbers, dates). Pure and
 * deterministic; a value found as one kind is not reported again as a
 * shorter kind inside it.
 */
export function extractExactValues(text: string): ExactValue[] {
  const out: ExactValue[] = [];
  const taken: Array<[number, number]> = [];
  const overlaps = (start: number, end: number) => taken.some(([s, e]) => start < e && end > s);
  const add = (type: ExactValueType, value: string | undefined, index: number | undefined) => {
    if (!value || index === undefined) return;
    const trimmed = value.replace(/[.,;:!?)\]]+$/, '');
    if (trimmed.length < 2 || trimmed.length > 300) return;
    const end = index + trimmed.length;
    if (overlaps(index, end)) return;
    taken.push([index, end]);
    out.push({ type, value: trimmed });
  };
  const scan = (type: ExactValueType, re: RegExp, group = 0) => {
    for (const m of text.matchAll(re)) {
      const value = m[group];
      if (value === undefined) continue;
      add(type, value, (m.index ?? 0) + m[0].indexOf(value));
    }
  };
  scan('code', CODE_RE, 1);
  scan('url', URL_RE);
  scan('email', EMAIL_RE);
  // A path that cannot be a web address (a drive, a backslash, or a leading ./ ../ /) before domains: "C:\app\run.bat" is not the domain "run.bat".
  for (const m of text.matchAll(PATH_RE)) {
    const value = m[1];
    if (value && (/^[A-Za-z]:\\/.test(value) || value.includes('\\') || /^\.{0,2}\//.test(value))) add('path', value, (m.index ?? 0) + m[0].indexOf(value));
  }
  for (const m of text.matchAll(DOMAIN_RE)) if (m[0].length >= 5 && !/^(e\.g|i\.e|etc\.)/i.test(m[0])) add('domain', m[0], m.index);
  scan('path', PATH_RE, 1);
  scan('date', ISO_DATE_RE);
  scan('date', DOTTED_DATE_RE);
  scan('time', CLOCK_RE);
  scan('version', VERSION_RE);
  scan('hash', HASH_RE);
  for (const m of text.matchAll(MIXED_RE)) if (m[0].length >= 4) add('identifier', m[0], m.index);
  scan('number', NUMBER_RE);
  return out;
}

/** The word parts of an identifier as the full-text index sees them ("staging.example.ee" → staging example ee). */
export function identifierTokens(identifier: string): string[] {
  return tokenizeWords(identifier);
}

// ---------------------------------------------------------------------------
// Entities that can be recognised without a model
// ---------------------------------------------------------------------------

export const ENTITY_TYPES = [
  'person',
  'company',
  'project',
  'website',
  'repository',
  'technology',
  'product',
  'task',
  'decision',
  'event',
  'environment',
  'other',
] as const;
export type EntityType = (typeof ENTITY_TYPES)[number];

export interface DetectedEntity {
  type: EntityType;
  name: string;
}

/** Canonical names of widely used technologies; matching is on the folded name and listed aliases. */
const TECHNOLOGIES: Array<[name: string, ...aliases: string[]]> = [
  ['WordPress', 'wp'], ['WooCommerce'], ['Elementor'], ['Astro'], ['Next.js', 'nextjs', 'next js'], ['React'], ['Vue', 'vue.js', 'vuejs'],
  ['Svelte', 'sveltekit'], ['Angular'], ['Nuxt'], ['Remix'], ['Gatsby'], ['Hugo'], ['Jekyll'], ['Shopify'], ['Webflow'], ['Wix'],
  ['Tailwind CSS', 'tailwind', 'tailwindcss'], ['Bootstrap'], ['TypeScript'], ['JavaScript'], ['Python'], ['Rust'], ['Go', 'golang'],
  ['Java'], ['Kotlin'], ['Swift'], ['PHP'], ['Ruby'], ['C#', 'csharp'], ['C++', 'cpp'], ['Node.js', 'nodejs', 'node js'], ['Deno'], ['Bun'],
  ['FastAPI'], ['Django'], ['Flask'], ['Laravel'], ['Express'], ['NestJS'], ['Spring Boot', 'spring'], ['Rails', 'ruby on rails'],
  ['PostgreSQL', 'postgres'], ['MySQL'], ['MariaDB'], ['SQLite'], ['MongoDB', 'mongo'], ['Redis'], ['Supabase'], ['Firebase'],
  ['Prisma'], ['Drizzle'], ['Docker'], ['Kubernetes', 'k8s'], ['Terraform'], ['Ansible'], ['Nginx'], ['Apache'], ['Caddy'],
  ['Vercel'], ['Netlify'], ['Cloudflare'], ['AWS', 'amazon web services'], ['Azure'], ['Google Cloud', 'gcp'], ['Hetzner'], ['DigitalOcean'],
  ['GitHub'], ['GitLab'], ['Bitbucket'], ['GitHub Actions'], ['Stripe'], ['PayPal'], ['Montonio'], ['Ollama'], ['llama.cpp'],
  ['Electron'], ['Tauri'], ['Expo'], ['React Native'], ['Flutter'], ['Vite'], ['Webpack'], ['pnpm'], ['npm'], ['Yarn'], ['Vitest'],
  ['Jest'], ['Playwright'], ['Cypress'], ['ESLint'], ['Prettier'], ['GraphQL'], ['tRPC'], ['Zod'], ['Lovable'], ['Cursor'], ['Codex'],
  ['Claude Code'], ['Figma'], ['Canva'], ['Linux'], ['Windows'], ['macOS'], ['Ubuntu'], ['Debian'],
];

const TECH_LOOKUP: Map<string, string> = new Map(TECHNOLOGIES.flatMap(([name, ...aliases]) => [name, ...aliases].map((a) => [foldText(a), name] as const)));
/** Short or ambiguous names are only recognised with their exact capitalisation. */
const CASE_SENSITIVE_TECH = new Set(['Go', 'Vue', 'Bun', 'Hugo', 'Java', 'Swift', 'Rust', 'Ruby', 'Astro', 'Remix', 'Express', 'Rails', 'Cursor', 'Codex', 'Apache', 'Windows', 'React', 'Angular', 'Prisma', 'Caddy', 'Deno', 'Expo', 'Flask', 'Jest', 'Vite', 'Yarn', 'wp']);

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

const TECH_PATTERNS: Array<{ name: string; re: RegExp }> = [...TECH_LOOKUP.entries()].map(([folded, name]) => {
  const alias = [name, ...TECHNOLOGIES.find(([n]) => n === name)!.slice(1)].find((a) => foldText(a) === folded) ?? name;
  const strict = CASE_SENSITIVE_TECH.has(alias);
  // Estonian attaches case endings ("WordPressiga", "Astros"): allow a short lowercase tail.
  return { name, re: new RegExp(`(?<![\\p{L}\\p{N}])${escapeRegExp(alias)}(?:[a-zõäöü]{0,5})?(?![\\p{L}\\p{N}])`, strict ? 'u' : 'iu') };
});

const GITHUB_REPO_RE = /\b(?:https?:\/\/)?(?:www\.)?(github|gitlab|bitbucket)\.(?:com|org)\/([\w.-]+)\/([\w.-]+?)(?:\.git)?(?=[\s/?#)"'`,.;]|$)/gi;

/** Websites, repositories and well-known technologies named in a text. No model involved. */
export function detectEntities(text: string): DetectedEntity[] {
  const out = new Map<string, DetectedEntity>();
  const add = (type: EntityType, name: string) => out.set(`${type}:${foldText(name)}`, { type, name });

  const repoHosts = new Set<string>();
  for (const m of text.matchAll(GITHUB_REPO_RE)) {
    add('repository', `${m[2]}/${m[3]}`);
    repoHosts.add(m[0].toLowerCase());
  }
  for (const m of text.matchAll(DOMAIN_RE)) {
    const host = (m[0].split('/')[0] ?? '').toLowerCase().replace(/^www\./, '');
    if (!host || /^(github|gitlab|bitbucket)\.(com|org)$/.test(host)) continue;
    // File names such as "index.html" or "models.yaml" look like domains; skip common file extensions.
    if (/\.(js|ts|tsx|jsx|json|yaml|yml|md|html|css|py|rs|go|sql|txt|png|jpg|svg|bat|ps1|sh|env|lock|toml|mjs|cjs)$/.test(host)) continue;
    add('website', host);
  }
  for (const { name, re } of TECH_PATTERNS) if (re.test(text)) add('technology', name);
  return [...out.values()];
}

/** Canonical technology name for a word, if it is one. */
export function canonicalTechnology(name: string): string | undefined {
  return TECH_LOOKUP.get(foldText(name));
}
