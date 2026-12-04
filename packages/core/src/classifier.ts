import { estimateTokens } from './tokens.js';
import { detectLanguage } from './language.js';
import type { Category, Classification, Message } from './types.js';

/**
 * Deterministic, rule-based request classifier.
 *
 * Deliberately NOT an LLM call: spending inference (and therefore watts and
 * dollars) to decide which model should spend more inference defeats the
 * entire point of the router. Every signal here is a cheap regex/keyword/
 * structural check that runs in microseconds on a laptop CPU.
 */

/**
 * Builds a case-insensitive pattern whose alternatives must stand as whole
 * words. JavaScript's `\b` only knows ASCII word characters, so it breaks
 * inside Estonian words (õ, ä, ö, ü, š, ž); these lookarounds use Unicode
 * letter classes instead. Estonian inflects heavily, so stems are written
 * with `\p{L}*` to accept any ending.
 */
function words(alternatives: string): RegExp {
  return new RegExp(`(?<![\\p{L}\\p{N}])(?:${alternatives})(?![\\p{L}\\p{N}])`, 'iu');
}

const GREETING_RE =
  /^\s*(hi|hello|hey|hiya|yo|good\s(morning|afternoon|evening)|sup|tere|terekest|tervist|hei|t[sš]au|tšau|tere\s(hommikust|õhtust|päevast)|head\s(päeva|õhtut))(?![\p{L}\p{N}])[!.\s]*$/iu;
const SMALL_TALK_RE =
  /\b(how are you|what'?s up|how'?s it going|thanks?|thank you|lol|haha|nice one|good bot)\b/i;
const SMALL_TALK_ET_RE = words('kuidas (sul |teil )?läheb|mis teed|aitäh|aitähh|tänan|suur tänu|tänud|tubli|lahe|vahva');
const CODE_FENCE_RE = /```|`[^`\n]+`/;
const PROGRAMMING_RE =
  /\b(function|class\s+\w+|import\s+\w|def\s+\w|const\s+\w|stack trace|traceback|exception|npm|pnpm|pip install|compile|refactor|unit test|regex|api endpoint|null pointer|segfault|bug\b)\b/i;
const PROGRAMMING_ET_RE = words(
  'koodi\\p{L}*|kood|funktsioon\\p{L}*|programmeeri\\p{L}*|programmi\\p{L}*|skript\\p{L}*|andmebaas\\p{L}*|veatea\\p{L}*|kompileeri\\p{L}*|silu\\p{L}*|refaktoori\\p{L}*|' +
    'päring\\p{L}*|muutuja\\p{L}*|massiiv\\p{L}*|tsük\\p{L}*|bugi\\p{L}*|ühiktest\\p{L}*|regulaaravaldis\\p{L}*',
);
/** Technology names are the same in both languages ("kuidas Pythonis faili lugeda?"). */
const TECH_NAME_RE = words(
  'python\\p{L}*|javascript\\p{L}*|typescript\\p{L}*|java|c\\+\\+|c#|rust|golang|sql\\p{L}*|html|css|react\\p{L}*|node\\.?js|fastapi|django|docker\\p{L}*|git|powershell\\p{L}*|bash|json|postgres\\p{L}*|sqlite',
);
const MATH_RE =
  /(\d+\s*[+\-*/^]\s*\d+|\bsolve\b|\bequation\b|\bderivative\b|\bintegral\b|\bcalculate\b|\bmatrix\b|\bprobability\b|√|∑|∫)/i;
const MATH_ET_RE = words(
  'arvuta\\p{L}*|võrrand\\p{L}*|tuletis\\p{L}*|integraal\\p{L}*|tõenäosus\\p{L}*|maatriks\\p{L}*|lahenda\\p{L}*|protsen\\p{L}*|ruutjuur\\p{L}*|korruta\\p{L}*|kui palju on \\d',
);
const OCR_RE = /\b(ocr|extract (the )?text from|read the text in|scan this (image|document))\b/i;
const OCR_ET_RE = words('tuvasta\\p{L}* tekst\\p{L}*|loe tekst\\p{L}* (pildilt|fotolt)|tekst\\p{L}* (pildilt|fotolt)');
const IMAGE_RE = /\b(this image|this photo|this screenshot|what'?s in (the|this) (image|picture))\b/i;
const IMAGE_ET_RE = words('see pilt|sellel pildil|seda pilti|sellel fotol|seda fotot|ekraanipil\\p{L}*|kuvatõmmis\\p{L}*|mis on (sellel )?pildil');
const AUDIO_RE = /\b(transcribe|this audio|this recording|voice memo|voicemail)\b/i;
const AUDIO_ET_RE = words('transkribeeri\\p{L}*|helifail\\p{L}*|helisalvestis\\p{L}*|häälsõnum\\p{L}*');
const TRANSLATION_RE =
  /\btranslate\b.*\b(into|to)\b|\bin (spanish|french|german|estonian|russian|chinese|japanese|italian|portuguese)\b/i;
const TRANSLATION_ET_RE = words('tõlgi\\p{L}*|tõlkida|tõlge|tõlke\\p{L}*|\\p{L}+ keelde|kuidas (öelda|on) .{1,60} keeles');
const RESEARCH_RE =
  /\b(latest|current|recent news|search the web|find sources|cite (your )?sources|up[- ]to[- ]date|what happened|who won)\b/i;
const RESEARCH_ET_RE = words('viimas\\p{L}* uudis\\p{L}*|uusim\\p{L}*|värskeim\\p{L}*|otsi veebist|otsi internetist|allika\\p{L}*|viita\\p{L}*|mis juhtus|kes võitis|praegu\\p{L}* seis\\p{L}*');
const PLANNING_RE = /\b(plan|roadmap|itinerary|step[- ]by[- ]step plan|schedule|outline a plan)\b/i;
const PLANNING_ET_RE = words('plaan\\p{L}*|planeeri\\p{L}*|tegevuskava\\p{L}*|ajakava\\p{L}*|reisikava\\p{L}*|teekaar\\p{L}*|samm-sammult');
const WRITING_RE =
  /\b(write (a|an|me)|draft (a|an)|compose|essay|blog post|short story|poem|cover letter)\b/i;
const WRITING_ET_RE = words(
  'kirjuta\\p{L}* (mulle |meile |üks |lühike |pikk )*(kiri|e-kiri|essee|luuletus|jutt|lugu|artikkel|postitus|tekst|kõne|kirjeldus|vastus)\\p{L}*|koosta\\p{L}*|sõnasta\\p{L}*|' +
    'essee\\p{L}*|luuletus\\p{L}*|blogipostitus\\p{L}*|motivatsioonikir\\p{L}*|kaaskir\\p{L}*',
);
const DOCUMENT_RE =
  /\b(summarize (this|the) (document|pdf|file|report)|analyze (this|the) (document|pdf|file)|attached (document|file|pdf))\b/i;
const DOCUMENT_ET_RE = new RegExp(
  '(?<![\\p{L}])(dokumen\\p{L}*|pdf\\p{L}*|fail\\p{L}*|aruan\\p{L}*|lepingu?\\p{L}*).{0,40}(kokkuvõt\\p{L}*|kokku|analüüs\\p{L}*)|' +
    '(?<![\\p{L}])(kokkuvõt\\p{L}*|võta kokku|tee kokku|analüüsi\\p{L}*).{0,40}(dokumen\\p{L}*|pdf|fail\\p{L}*|aruan\\p{L}*|lepingu?\\p{L}*)|' +
    '(?<![\\p{L}])(manuses|lisatud (fail|dokument)\\p{L}*)',
  'iu',
);
const MULTI_STEP_RE = /\b(step 1|first,.*then,|and then also|multiple agents|use agents)\b/i;
const MULTI_STEP_ET_RE = words('1\\. samm|esiteks.{1,200}seejärel|kõigepealt.{1,200}(siis|seejärel)|mitu agenti|kasuta agente');
const QUESTION_WORDS_RE = /^(what|who|when|where|how many|how much|which|is|does|do|can)\b/i;
const QUESTION_WORDS_ET_RE = /^(mis|kes|millal|kus|kuhu|kust|mitu|kui palju|kui vana|kui suur|kui pikk|milline|missugune|kas)(?![\p{L}])/iu;
/** Requests that ask for an argument or a comparison rather than a fact. */
const REASONING_RE = /\b(why|explain|compare|analy[sz]e|pros and cons|trade-?offs?|prove|justify|evaluate|what would happen)\b/i;
const REASONING_ET_RE = words('miks|selgita\\p{L}*|põhjenda\\p{L}*|võrdle\\p{L}*|analüüsi\\p{L}*|plussid ja miinused|eelised ja puudused|tõesta\\p{L}*|arutle\\p{L}*|hinda\\p{L}*');

/**
 * A single request this large (a pasted document, log or source file) needs a
 * model with a big context window. Deliberately measured on the LATEST USER
 * MESSAGE only — never on the conversation's lifetime history, which the
 * context assembler bounds separately. Measuring history here used to turn
 * every long-running chat into a permanent "long_context" request that local
 * models could not serve.
 */
export const LONG_CONTEXT_TOKEN_THRESHOLD = 16_000;

function countDistinctImperatives(text: string): number {
  const imperatives = text.match(/(?<![\p{L}])(write|build|research|then|also|and|kirjuta|ehita|uuri|seejärel|samuti|lisaks)(?![\p{L}])/giu);
  return imperatives ? new Set(imperatives.map((s) => s.toLowerCase())).size : 0;
}

interface Detector {
  category: Category;
  test(latest: string, fullText: string, wordCount: number): number | null; // returns confidence or null
  signal: string;
}

const DETECTORS: Detector[] = [
  { category: 'greeting', signal: 'matched greeting pattern', test: (l) => (GREETING_RE.test(l) ? 0.95 : null) },
  {
    category: 'ocr',
    signal: 'matched OCR/text-extraction keywords',
    test: (l) => (OCR_RE.test(l) || OCR_ET_RE.test(l) ? 0.9 : null),
  },
  {
    category: 'audio',
    signal: 'matched audio/transcription keywords',
    test: (l) => (AUDIO_RE.test(l) || AUDIO_ET_RE.test(l) ? 0.9 : null),
  },
  {
    category: 'image_understanding',
    signal: 'matched image-reference keywords',
    test: (l) => (IMAGE_RE.test(l) || IMAGE_ET_RE.test(l) ? 0.85 : null),
  },
  {
    category: 'document_analysis',
    signal: 'matched document-analysis keywords',
    test: (l) => (DOCUMENT_RE.test(l) || DOCUMENT_ET_RE.test(l) ? 0.85 : null),
  },
  {
    category: 'programming',
    signal: 'matched code fence or programming keywords',
    test: (l) => {
      if (CODE_FENCE_RE.test(l)) return 0.95;
      if (PROGRAMMING_RE.test(l) || PROGRAMMING_ET_RE.test(l)) return 0.8;
      if (TECH_NAME_RE.test(l)) return 0.75;
      return null;
    },
  },
  { category: 'math', signal: 'matched math notation or keywords', test: (l) => (MATH_RE.test(l) || MATH_ET_RE.test(l) ? 0.85 : null) },
  {
    category: 'translation',
    signal: 'matched translation request pattern',
    test: (l) => (TRANSLATION_RE.test(l) || TRANSLATION_ET_RE.test(l) ? 0.85 : null),
  },
  {
    category: 'multi_agent_task',
    signal: 'detected multiple distinct sub-tasks in one request',
    test: (l, _f, wc) => {
      if (MULTI_STEP_RE.test(l) || MULTI_STEP_ET_RE.test(l)) return 0.8;
      if (wc > 60 && countDistinctImperatives(l) >= 4) return 0.6;
      return null;
    },
  },
  {
    category: 'research',
    signal: 'matched research/current-events keywords',
    test: (l) => (RESEARCH_RE.test(l) || RESEARCH_ET_RE.test(l) ? 0.75 : null),
  },
  { category: 'planning', signal: 'matched planning keywords', test: (l) => (PLANNING_RE.test(l) || PLANNING_ET_RE.test(l) ? 0.75 : null) },
  { category: 'writing', signal: 'matched creative/long-form writing keywords', test: (l) => (WRITING_RE.test(l) || WRITING_ET_RE.test(l) ? 0.75 : null) },
  {
    category: 'small_talk',
    signal: 'matched small-talk pattern',
    test: (l, _f, wc) => ((SMALL_TALK_RE.test(l) || SMALL_TALK_ET_RE.test(l)) && wc < 12 ? 0.75 : null),
  },
  {
    category: 'simple_question',
    signal: 'short factual question',
    test: (l, _f, wc) => ((QUESTION_WORDS_RE.test(l.trim()) || QUESTION_WORDS_ET_RE.test(l.trim())) && wc <= 20 ? 0.6 : null),
  },
  {
    category: 'complex_reasoning',
    signal: 'asks for an explanation, comparison or argument, or is long with no more specific match',
    test: (l, _f, wc) => {
      if (wc >= 15 && (REASONING_RE.test(l) || REASONING_ET_RE.test(l))) return 0.65;
      return wc > 40 ? 0.55 : null;
    },
  },
];

export function classify(messages: Message[]): Classification {
  const latestUser = [...messages].reverse().find((m) => m.role === 'user');
  const latest = (latestUser?.content ?? '').trim();
  const fullText = messages.map((m) => m.content).join('\n');
  const wordCount = latest.split(/\s+/).filter(Boolean).length;
  const estimatedTokens = estimateTokens(latest);

  if (estimatedTokens > LONG_CONTEXT_TOKEN_THRESHOLD) {
    return {
      category: 'long_context',
      confidence: 0.9,
      signals: [`the request itself is ~${estimatedTokens} tokens, above the ${LONG_CONTEXT_TOKEN_THRESHOLD} long-context threshold`],
      estimatedTokens,
      language: detectLanguage(latest.slice(0, 4000)).language,
    };
  }

  let best: { category: Category; confidence: number; signal: string } | null = null;
  for (const detector of DETECTORS) {
    const confidence = detector.test(latest, fullText, wordCount);
    if (confidence !== null && (!best || confidence > best.confidence)) {
      best = { category: detector.category, confidence, signal: detector.signal };
    }
  }

  if (!best) {
    // Nothing matched at all: short non-question -> small talk, otherwise a
    // plain simple question. This keeps classification total (never throws).
    best =
      wordCount <= 8
        ? { category: 'small_talk', confidence: 0.4, signal: 'short message with no stronger signal, default to small talk' }
        : { category: 'simple_question', confidence: 0.4, signal: 'no stronger signal, default to simple question' };
  }

  return {
    category: best.category,
    confidence: best.confidence,
    signals: [best.signal],
    estimatedTokens,
    language: detectLanguage(latest).language,
  };
}
