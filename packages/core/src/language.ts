/**
 * Lightweight, deterministic language detection for the two languages the
 * assistant treats as first-class: Estonian and English. No model call, no
 * dictionary download — a few hundred function words and the letters that
 * only one of the two languages uses.
 */

export type DetectedLanguage = 'et' | 'en' | 'unknown';

export interface LanguageDetection {
  language: DetectedLanguage;
  /** 0..1 — how clearly the text is in that language. */
  confidence: number;
}

// High-frequency function words and very common verbs/pronouns. Words that
// exist in both languages ("on", "see", "me", "ma") are deliberately only in
// the Estonian list when they are far more frequent there, or left out.
const ESTONIAN_WORDS = new Set(
  (
    'ja ning ei ole olen oled oleme olete oli olid olla on see seda selle need neid mis mida mille kes keda kelle kus kuhu kust millal miks kuidas kas kui ' +
    'et aga või ega vaid siis nii ka veel juba väga ainult praegu täna homme eile mina sina tema meie teie nemad mul sul tal meil teil neil minu sinu ' +
    'mulle sulle talle palun aitäh tänan tere tervist head hea halb suur väike uus vana võib saab peab tuleb tahan tahaks soovin vajan oskad saad kirjuta ' +
    'selgita ütle räägi näita tee leia arvuta tõlgi paranda kokku üle alla vastu kohta jaoks poolt pärast enne ilma koos läbi kuni sest kuna kuigi mitte ' +
    'midagi keegi kõik iga mõni mitu palju vähe rohkem kõige eesti keeles tekst lause sõna küsimus vastus näide viga kood fail ' +
    // Greetings and the short words a conversation is made of: a one-word message must be recognised.
    'hei tsau tšau hommikust õhtust päevast nägemist aega jah jaa tänud vabandust aita aidake aitad jätka jätkame jätkake läheb arvad arvate ' +
    'arvan mõtled sa ta ma teed tead tean muide okei selge hästi'
  ).split(/\s+/),
);

const ENGLISH_WORDS = new Set(
  (
    'the and is are was were be been being have has had do does did will would should could can may might must shall this that these those what which who ' +
    'whom whose when where why how a an of to in for with on at by from as into about than then so but or if not no yes it its he she they them their we ' +
    'our you your my me i please thanks thank hello write explain tell show make find calculate translate fix give need want know think use using between ' +
    'there here some any all more most very just also only because while although ' +
    // Greetings and the short words a conversation is made of: a one-word message must be recognised.
    'hi hey hiya morning afternoon evening good night help continue okay sure sorry bye goodbye cheers great'
  ).split(/\s+/),
);

const ESTONIAN_LETTERS = /[õäöüšž]/gi;

/** The counts behind a detection. */
export interface LanguageEvidence {
  /** Words of prose. */
  words: number;
  /** Known Estonian words, plus 0.75 for each letter only Estonian uses. */
  et: number;
  /** Known English words. */
  en: number;
}

/**
 * Removes what says nothing about the human language of a text: code blocks
 * and inline code always; with `technical`, also web addresses, paths and
 * tokens with digits or symbols (`staging-02.example.ee`, `--filter`, `v1.5`).
 */
export function proseOf(text: string, technical = false): string {
  const prose = text.replace(/```[\s\S]*?```/g, ' ').replace(/`[^`\n]*`/g, ' ');
  if (!technical) return prose;
  return prose
    .replace(/\b(?:https?:\/\/|www\.)\S+/gi, ' ')
    .split(/\s+/)
    .filter((token) => !/[\d_@#$=<>{}[\]|\\/]|^-|\w\.\w/.test(token))
    .join(' ');
}

export function languageEvidence(text: string, options: { technical?: boolean } = {}): LanguageEvidence {
  const prose = proseOf(text, options.technical);
  const words = prose.toLowerCase().match(/[\p{L}]+/gu) ?? [];
  let et = 0;
  let en = 0;
  for (const word of words) {
    if (ESTONIAN_WORDS.has(word)) et++;
    if (ENGLISH_WORDS.has(word)) en++;
  }
  // Letters English does not use are strong evidence on their own.
  const estonianLetters = (prose.match(ESTONIAN_LETTERS) ?? []).length;
  return { words: words.length, et: et + Math.min(estonianLetters, words.length) * 0.75, en };
}

export function detectLanguage(text: string, options: { technical?: boolean } = {}): LanguageDetection {
  // Code blocks and inline code say nothing about the human language used.
  const evidence = languageEvidence(text, options);
  if (evidence.words === 0) return { language: 'unknown', confidence: 0 };
  const etScore = evidence.et;
  const enScore = evidence.en;

  const total = etScore + enScore;
  if (total === 0) return { language: 'unknown', confidence: 0 };

  const share = Math.max(etScore, enScore) / total;
  // Evidence relative to length: one stray function word in a long text is weak.
  const coverage = Math.min(total / Math.max(evidence.words * 0.25, 1), 1);
  const confidence = Number((share * coverage).toFixed(2));
  if (share < 0.6 || confidence < 0.25) return { language: 'unknown', confidence };
  return { language: etScore > enScore ? 'et' : 'en', confidence };
}
