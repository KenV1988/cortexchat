/**
 * What kind of statement a sentence in a user's message is — whether it is
 * something that can be remembered as true about the user at all.
 *
 * "If I were using Windows…", "for example I could say I like cats", "my
 * boss said we use Jira", "just kidding" are all words the user typed, and
 * none of them is a fact about the user. A sentence with "for now" or
 * "today" is true, but not for long.
 *
 * Pure, deterministic, Estonian and English. It errs on the side of *not*
 * remembering: a real fact phrased as an example is lost; an example
 * remembered as a fact would be wrong for ever.
 */
import { uw } from './unicodeWord.js';
export type StatementKind = 'standing' | 'plain' | 'temporary' | 'hypothetical' | 'example' | 'quotation' | 'joke';

const HYPOTHETICAL =
  uw(/\b(?:what if|suppose(?:\s+that)?|supposing|imagine(?:\s+that)?|let'?s say|let us say|hypothetically|in theory|theoretically|if i (?:were|was|had|did|ever|could|wanted)|if we (?:were|had|did|ever|could|wanted)|i (?:would|might|could) (?:have|probably|maybe)|pretend(?:\s+that)?|oletame|oletades|kujuta ette|kujutame ette|ütleme,? et|hüpoteetiliselt|teoreetiliselt|teoorias|kui ma (?:oleksin|oleks|peaksin|tahaksin|saaksin|kunagi)|kui me (?:oleksime|oleks|peaksime|tahaksime|saaksime|kunagi)|teeskleme)\b/iu);
/** The conditional mood: "if I moved …, I would …", "kui ma koliksin …, oleks …". Imagined, not stated. */
const CONDITIONAL = uw(
  /\b(?:if\b[^.!?\n]{0,100}\b(?:would|could|might|'d)\b|(?:would|could|might)\b[^.!?\n]{0,100}\bif\b|kui\b[^.!?\n]{0,100}(?:\p{L}{2,}(?:ksin|ksime|ksite|ksid)|\b(?:oleks|peaks|saaks|tahaks|voiks|võiks|kasutaks|teeks|laheks|läheks|tuleks))\b)/iu,
);
const EXAMPLE = uw(/\b(?:for example|for instance|e\.g\.|eg\.|as an example|an example|such as|something like|say,|näiteks|näitena|nt\.?(?=\s)|toon näite|näide:|midagi sellist nagu)(?=\W|$)/iu);
const REPORTED =
  uw(/\b(?:(?:he|she|they|someone|somebody|people|my (?:boss|friend|colleague|client|customer|wife|husband|brother|sister|mother|father|teacher|manager)|the (?:client|customer|docs?|documentation|article|book|author|manual)) (?:said|says|wrote|writes|told me|claims?|claimed|thinks?|believes?|mentioned)|according to|i (?:read|heard) that|ta (?:ütles|kirjutas|väitis|rääkis|arvab|mainis)|nad (?:ütlesid|kirjutasid|väitsid|rääkisid|arvavad)|(?:ülemus|sõber|kolleeg|klient|naine|mees|vend|õde|ema|isa|õpetaja|juht|autor) (?:ütles|kirjutas|väitis|rääkis|arvab|mainis)|keegi (?:ütles|kirjutas|väitis)|väidetavalt|kuulsin,? et|lugesin,? et)\b/iu);
const JOKE = uw(/(?:\b(?:just kidding|only kidding|kidding|jk|lol|lmao|haha+|hehe+|joking|as a joke|for fun|sarcasm|nali|nalja|naljaga|naljaviluks|naljapärast|tegin nalja|teen nalja|irooniliselt)\b|[😂🤣😜😝😄😆🙃]|:-?[DP]\b|;-?\))/iu);
const TEMPORARY =
  uw(/\b(?:for now|for the moment|at the moment|right now|today|tonight|this (?:time|once|week|morning|afternoon|evening|month)|just this once|temporarily|for (?:this|the current) (?:conversation|chat|task|session|message|reply|answer)|in this (?:conversation|chat|reply|answer)|until (?:tomorrow|tonight|monday|tuesday|wednesday|thursday|friday|saturday|sunday|next week|further notice)|praegu|hetkel|täna|täna õhtul|seekord|see kord|sel (?:nädalal|korral|kuul)|ajutiselt|esialgu|ainult seekord|selle(?:s)? (?:vestluse|vestluses|vastuse|vastuses|ülesande)|kuni (?:homseni|õhtuni|järgmise nädalani|esmaspäevani|reedeni))\b/iu);
const STANDING =
  uw(/\b(?:always|never|from now on|going forward|in (?:the )?future|every time|each time|by default|permanently|as a rule|whenever|alati|mitte kunagi|ei kunagi|kunagi ei|ära kunagi|ärge kunagi|ära enam|ärge enam|edaspidi|nüüdsest|nüüdsest peale|tulevikus|iga kord|vaikimisi|püsivalt|reeglina)\b/iu);

const QUOTE_PAIRS: Array<[string, string]> = [
  ['"', '"'],
  ['“', '”'],
  ['„', '“'],
  ['„', '”'],
  ['«', '»'],
  ['‘', '’'],
];

function fold(text: string): string {
  return text.toLowerCase().normalize('NFKC');
}

/** The sentence of `message` that contains `quote` (or the whole message when it cannot be located). */
export function sentenceAround(message: string, quote: string): string {
  const at = fold(message).indexOf(fold(quote).trim());
  if (at < 0 || !quote.trim()) return message;
  const before = message.slice(0, at);
  const start = Math.max(before.lastIndexOf('. '), before.lastIndexOf('! '), before.lastIndexOf('? '), before.lastIndexOf('\n')) + 1;
  const rest = message.slice(at + quote.trim().length);
  const endMatch = /[.!?](?:\s|$)|\n/.exec(rest);
  const end = at + quote.trim().length + (endMatch ? endMatch.index + 1 : rest.length);
  return message.slice(start, end).trim();
}

/** Whether `quote` sits inside quotation marks in `message` — the user repeating somebody else's words. */
function insideQuotationMarks(message: string, quote: string): boolean {
  const at = fold(message).indexOf(fold(quote).trim());
  if (at < 0) return false;
  const before = message.slice(0, at);
  const after = message.slice(at + quote.trim().length);
  return QUOTE_PAIRS.some(([open, close]) => {
    const opened = before.lastIndexOf(open);
    if (opened < 0) return false;
    // An opening mark with no closing mark between it and the quote, and a closing mark after.
    const between = before.slice(opened + open.length);
    return !between.includes(close) && after.includes(close);
  });
}

/**
 * Classifies the statement a memory would be taken from.
 * @param message the user's whole message
 * @param quote the part of it the memory rests on
 */
export function statementKind(message: string, quote: string = message): StatementKind {
  const sentence = sentenceAround(message, quote);
  if (insideQuotationMarks(message, quote) || REPORTED.test(sentence)) return 'quotation';
  if (JOKE.test(sentence)) return 'joke';
  if (HYPOTHETICAL.test(sentence) || CONDITIONAL.test(sentence)) return 'hypothetical';
  if (EXAMPLE.test(sentence)) return 'example';
  if (TEMPORARY.test(sentence)) return 'temporary';
  if (STANDING.test(sentence)) return 'standing';
  return 'plain';
}

const AGREEMENT = uw(
  /\b(?:yes|yeah|yep|yup|correct|exactly|precisely|true|sure|ok|okay|agreed|i agree|sounds good|do (?:that|it|so)|go ahead|please do|that'?s (?:right|correct|it|true)|confirmed|jah|jaa|jep|just nii|oige|õige|tapselt|täpselt|nous|nõus|sobib|olgu|hasti|hästi|tee nii|teeme nii|tee seda|kinnitan|nii on|toepoolest|tõepoolest|muidugi|kindlasti)\b/iu,
);
const NEGATION_OR_HEDGE = uw(/\b(?:no|not|don'?t|doesn'?t|never|but|however|although|except|maybe|perhaps|not sure|i guess|whatever|wait|actually|ei|mitte|aga|kuid|siiski|välja arvatud|võib-olla|vist|ehk|pole kindel|oota|tegelikult|vahet pole)\b/iu);

/**
 * Whether a short reply is a clear, unqualified "yes". "Yes, but…",
 * "ok whatever", "sure — actually no" are not.
 */
export function isUnqualifiedAgreement(reply: string): boolean {
  const text = reply.trim();
  if (!text || text.length > 80 || text.includes('?')) return false;
  // Agreement has to be said. A reply that merely lacks a "no" ("Thanks. Now show me the code.") confirms nothing.
  return AGREEMENT.test(text) && !NEGATION_OR_HEDGE.test(text);
}
