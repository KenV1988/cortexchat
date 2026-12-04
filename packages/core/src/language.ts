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
    'midagi keegi kõik iga mõni mitu palju vähe rohkem kõige eesti keeles tekst lause sõna küsimus vastus näide viga kood fail'
  ).split(/\s+/),
);

const ENGLISH_WORDS = new Set(
  (
    'the and is are was were be been being have has had do does did will would should could can may might must shall this that these those what which who ' +
    'whom whose when where why how a an of to in for with on at by from as into about than then so but or if not no yes it its he she they them their we ' +
    'our you your my me i please thanks thank hello write explain tell show make find calculate translate fix give need want know think use using between ' +
    'there here some any all more most very just also only because while although'
  ).split(/\s+/),
);

const ESTONIAN_LETTERS = /[õäöüšž]/gi;

export function detectLanguage(text: string): LanguageDetection {
  // Code blocks and inline code say nothing about the human language used.
  const prose = text.replace(/```[\s\S]*?```/g, ' ').replace(/`[^`\n]*`/g, ' ');
  const words = prose.toLowerCase().match(/[\p{L}]+/gu) ?? [];
  if (words.length === 0) return { language: 'unknown', confidence: 0 };

  let et = 0;
  let en = 0;
  for (const word of words) {
    if (ESTONIAN_WORDS.has(word)) et++;
    if (ENGLISH_WORDS.has(word)) en++;
  }
  // Letters English does not use are strong evidence on their own.
  const estonianLetters = (prose.match(ESTONIAN_LETTERS) ?? []).length;
  const etScore = et + Math.min(estonianLetters, words.length) * 0.75;
  const enScore = en;

  const total = etScore + enScore;
  if (total === 0) return { language: 'unknown', confidence: 0 };

  const share = Math.max(etScore, enScore) / total;
  // Evidence relative to length: one stray function word in a long text is weak.
  const coverage = Math.min(total / Math.max(words.length * 0.25, 1), 1);
  const confidence = Number((share * coverage).toFixed(2));
  if (share < 0.6 || confidence < 0.25) return { language: 'unknown', confidence };
  return { language: etScore > enScore ? 'et' : 'en', confidence };
}
