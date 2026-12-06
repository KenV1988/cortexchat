import { languageEvidence, detectLanguage } from './language.js';

/**
 * Which language a chat reply is written in — decided by the application,
 * not left to the model. Pure and synchronous: no model call, no I/O.
 *
 * Order: an explicit request in the latest message ("answer in English",
 * "vasta eesti keeles") → an earlier explicit request in the conversation →
 * the user's fixed preference (Estonian or English) → in automatic mode, the
 * latest message's language when it is clear → the language the
 * conversation already has → the fallback.
 */

export type ReplyLanguageCode = 'et' | 'en';
export type ReplyLanguagePreference = 'auto' | ReplyLanguageCode;
export type ReplyLanguageReason = 'explicit' | 'earlier_request' | 'preference' | 'detected' | 'conversation' | 'default';

export interface ReplyLanguage {
  language: ReplyLanguageCode;
  reason: ReplyLanguageReason;
  /** The user asked for a translation into this language. */
  translateTo?: ReplyLanguageCode;
  /** The latest message is only a greeting (in `language` when detected). */
  greeting?: boolean;
}

export interface LanguageRequest {
  language: ReplyLanguageCode;
  kind: 'reply' | 'translate';
}

const NAME: Record<string, ReplyLanguageCode> = { english: 'en', estonian: 'et', inglise: 'en', eesti: 'et' };
const code = (word: string | undefined): ReplyLanguageCode | null => (word ? (NAME[word.toLowerCase()] ?? null) : null);

const TRANSLATE_PATTERNS: readonly RegExp[] = [
  /\btranslate\b[\s\S]{0,400}?\b(?:to|into)\s+(english|estonian)\b/i,
  /\bhow\s+(?:do|would|can)\s+(?:you|i|we)\s+say\b[\s\S]{0,200}?\bin\s+(english|estonian)\b/i,
  /\bin\s+(english|estonian)\s+translation\b/i,
  /\btõlgi\b[\s\S]{0,400}?\b(eesti|inglise)\s+keelde\b/i,
  /\b(eesti|inglise)\s+keelde\b[\s\S]{0,60}?\btõlgi/i,
  /\bkuidas\s+(?:on|öelda|ütled|öeldakse)\b[\s\S]{0,200}?\b(eesti|inglise)\s+keeles\b/i,
];

const REPLY_PATTERNS: readonly RegExp[] = [
  /\b(?:answer|reply|respond|write|speak|talk|continue|switch|chat)\b(?:\s+[\w']+){0,4}?\s+(?:in|to|into)\s+(english|estonian)\b/i,
  /^\s*(?:please\s+)?(?:in\s+)?(english|estonian)(?:\s+please)?\s*[.!]?\s*$/i,
  /\bin\s+(english|estonian),?\s+please\b/i,
  /\b(?:can|could)\s+you\s+speak\s+(english|estonian)\b/i,
  /\b(?:vasta|vastake|vastaksid|vastad|kirjuta|kirjutage|räägi|räägime|räägiksid|jätka|jätkame|suhtle|suhtleme|seleta|selgita)\b(?:\s+\S+){0,4}?\s+(eesti|inglise)\s+keeles\b/i,
  /^\s*(?:palun\s+)?(eesti|inglise)\s+keeles(?:\s+palun)?\s*[.!]?\s*$/i,
  /\b(eesti|inglise)\s+keeles,?\s+palun\b/i,
  /\b(?:räägi|räägid|oskad|räägime)\s+(eesti|inglise)\s+keelt\b/i,
  /\b(?:lähme|mine)\s+üle\s+(eesti|inglise)\s+keelele\b/i,
];

/** An explicit request about the reply's language, or a translation request, in one message. */
export function languageRequest(text: string): LanguageRequest | null {
  for (const pattern of TRANSLATE_PATTERNS) {
    const language = code(pattern.exec(text)?.[1]);
    if (language) return { language, kind: 'translate' };
  }
  for (const pattern of REPLY_PATTERNS) {
    const language = code(pattern.exec(text)?.[1]);
    if (language) return { language, kind: 'reply' };
  }
  return null;
}

const GREETINGS: ReadonlyMap<string, ReplyLanguageCode> = new Map<string, ReplyLanguageCode>([
  ...[
    'tere',
    'tere tere',
    'tervist',
    'hei',
    'tsau',
    'tšau',
    'hommikust',
    'tere hommikust',
    'head hommikut',
    'õhtust',
    'tere õhtust',
    'head õhtut',
    'päevast',
    'tere päevast',
    'head päeva',
    'head aega',
    'nägemist',
    'head ööd',
  ].map((g) => [g, 'et'] as [string, ReplyLanguageCode]),
  ...['hi', 'hello', 'hey', 'hiya', 'hi there', 'hello there', 'good morning', 'good afternoon', 'good evening', 'good night', 'bye', 'goodbye'].map(
    (g) => [g, 'en'] as [string, ReplyLanguageCode],
  ),
]);

/** The language of a message that is only a greeting ("tere!", "Good morning"), else null. */
export function greetingLanguage(text: string): ReplyLanguageCode | null {
  const normalized = text
    .toLowerCase()
    .replace(/[\p{P}\p{S}]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return GREETINGS.get(normalized) ?? null;
}

/** Text without quotations: quoted lines, and passages in quotation marks (straight, curly or Estonian „…“). */
function withoutQuotations(text: string): string {
  return text.replace(/^\s*>.*$/gm, ' ').replace(/(?:["“„«][^"“”„«»\n]{1,300}["”“»])|(?:(?<!\w)'[^'\n]{1,300}'(?!\w))/g, ' ');
}

/** The latest message's language when there is enough evidence for it, and whether that evidence is strong. */
function messageLanguage(message: string): { language: ReplyLanguageCode; strong: boolean } | null {
  const greeting = greetingLanguage(message);
  if (greeting) return { language: greeting, strong: true };
  // Quoted words ("how do you say 'thank you' in Estonian?") are what the message is about, not its language.
  const text = withoutQuotations(message);
  const detection = detectLanguage(text, { technical: true });
  if (detection.language === 'unknown') return null;
  const evidence = languageEvidence(text, { technical: true });
  const own = detection.language === 'et' ? evidence.et : evidence.en;
  // Three recognised words: a sentence, not a stray "ok", "jah" or "help".
  return { language: detection.language, strong: own >= 3 };
}

export function resolveReplyLanguage(input: {
  latest: string;
  /** Earlier user messages of the conversation, oldest first. */
  earlier?: readonly string[];
  preference?: ReplyLanguagePreference;
  /** Used when nothing else decides (automatic mode, nothing recognisable yet). */
  fallback?: ReplyLanguageCode;
}): ReplyLanguage {
  const earlier = input.earlier ?? [];
  const request = languageRequest(input.latest);
  const greeting = greetingLanguage(input.latest) !== null;
  const extra = { ...(greeting ? { greeting: true } : {}) };
  if (request?.kind === 'reply') return { language: request.language, reason: 'explicit', ...extra };
  const translateTo = request?.kind === 'translate' ? { translateTo: request.language } : {};

  for (let i = earlier.length - 1; i >= 0; i--) {
    const earlierRequest = languageRequest(earlier[i]!);
    if (earlierRequest?.kind === 'reply') return { language: earlierRequest.language, reason: 'earlier_request', ...translateTo, ...extra };
  }
  if (input.preference === 'et' || input.preference === 'en') return { language: input.preference, reason: 'preference', ...translateTo, ...extra };

  let established: ReplyLanguageCode | null = null;
  for (let i = earlier.length - 1; i >= 0 && !established; i--) {
    const found = messageLanguage(earlier[i]!);
    if (found) established = found.language;
  }
  const latest = messageLanguage(input.latest);
  // A short or unclear message ("ok", "jah", a command name) does not move an established conversation to another language.
  if (latest && (latest.strong || !established || latest.language === established)) return { language: latest.language, reason: 'detected', ...translateTo, ...extra };
  if (established) return { language: established, reason: 'conversation', ...translateTo, ...extra };
  return { language: input.fallback ?? 'en', reason: 'default', ...translateTo, ...extra };
}

const LANGUAGE_NAME: Record<ReplyLanguageCode, string> = { et: 'Estonian', en: 'English' };

/** The rule the model is given for this turn. */
export function replyLanguageInstruction(resolved: ReplyLanguage): string {
  const parts: string[] = [];
  if (resolved.language === 'et') {
    parts.push(
      'Reply language: Estonian. Write the whole reply in natural, fluent Estonian (vasta eesti keeles), also when the message is very short or only a greeting such as "tere" (Estonian for "hello"). ' +
        'Do not reply in English, Finnish, Dutch, German or any other language unless the user asks for it.',
    );
    if (resolved.greeting) parts.push('The latest message is a greeting: greet back briefly in Estonian and offer help.');
  } else {
    parts.push('Reply language: English. Write the whole reply in English.');
    if (resolved.greeting) parts.push('The latest message is a greeting: greet back briefly and offer help.');
  }
  parts.push('Keep code, commands, file names, product names and quoted text exactly as they are.');
  if (resolved.translateTo) {
    parts.push(
      `The user asks for a translation into ${LANGUAGE_NAME[resolved.translateTo]}: write the translation itself in ${LANGUAGE_NAME[resolved.translateTo]}; anything you add around it in ${LANGUAGE_NAME[resolved.language]}.`,
    );
  }
  return parts.join(' ');
}

/** Words of a reply that say something about its language: no code, quotations, addresses or identifiers. */
function replyProse(text: string): string {
  return withoutQuotations(text.replace(/```[\s\S]*?```/g, ' '));
}

/** Fewer words than this and a reply's language is not judged. */
export const REPLY_LANGUAGE_MIN_WORDS = 12;

/**
 * Whether a finished reply is in the expected language. Only an obvious
 * case is a mismatch: at least 12 words of prose with no Estonian word or
 * letter at all when Estonian was expected, or almost no English words when
 * English was expected. Code, quotations and identifiers are not counted.
 */
export function checkReplyLanguage(reply: string, expected: ReplyLanguageCode): 'match' | 'mismatch' | 'unsure' {
  const evidence = languageEvidence(replyProse(reply), { technical: true });
  if (evidence.words < REPLY_LANGUAGE_MIN_WORDS) return 'unsure';
  if (expected === 'et') {
    if (evidence.et >= Math.max(1, evidence.words * 0.05)) return 'match';
    return evidence.et === 0 ? 'mismatch' : 'unsure';
  }
  if (evidence.en >= evidence.words * 0.1) return 'match';
  return evidence.en < evidence.words * 0.03 ? 'mismatch' : 'unsure';
}

/** Sent once, after a reply in the wrong language, to have it written again. */
export function replyLanguageCorrection(language: ReplyLanguageCode): string {
  return language === 'et'
    ? 'Su eelmine vastus ei olnud eesti keeles. Kirjuta sama vastus uuesti, täielikult eesti keeles. Väljasta ainult vastus. ' +
        '(Your previous answer was not in Estonian. Write the same answer again, entirely in Estonian, and output only the answer.)'
    : 'Your previous answer was not in English. Write the same answer again, entirely in English, and output only the answer.';
}
