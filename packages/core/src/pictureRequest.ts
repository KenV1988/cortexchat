/**
 * Does a chat message ask for a picture to be made, and of what?
 *
 * Pure and deterministic: word patterns in Estonian and English, no model.
 * It looks only at the latest user message. It answers "yes" only for an
 * explicit request to make a picture ("create an image of…", "joonista…",
 * "tee pilt…"); questions about pictures ("how do I make a picture in
 * Photoshop?", "kuidas pilti teha?") and requests to look at a picture
 * ("describe this image") are not requests. Bounded: an unusual phrasing is
 * missed and then answered by the chat model as before; the Files page
 * always offers "Create a picture".
 */

export interface PictureRequest {
  /** What to draw, as the user said it (request words removed). */
  description: string;
  language: 'et' | 'en';
}

const EN_VERB = String.raw`(?:create|make|generate|draw|paint|render|produce|design|sketch|illustrate)`;
const EN_NOUN = String.raw`(?:image|picture|pic|photo|photograph|drawing|illustration|painting|artwork|sketch|render(?:ing)?)`;
const ET_VERB = String.raw`(?:teha|luua|genereerida|joonistada|maalida|tee|teeks(?:id)?|loo|looks(?:id)?|genereeri|genereeriks(?:id)?|joonista|joonistaks(?:id)?|maali|maaliks(?:id)?|kujuta|visanda)`;
const ET_NOUN = String.raw`(?:pilt|pildi|pilti|pildike|pildikese|joonistus|joonistuse|joonistust|illustratsioon|illustratsiooni|foto|fotot|maal|maali|visand|visandi)`;

/** "how do I…", "kuidas…", "what is…": asking about pictures, not for one. */
const QUESTION_ABOUT = /^\s*(?:how\b|what\b|why\b|which\b|where\b|is it\b|kuidas\b|mis\b|miks\b|kas saab\b|kus\b)/i;

const EN_PATTERNS: RegExp[] = [
  // "(please) (can you) create (me) an image of X", "generate a picture showing X"
  new RegExp(String.raw`^(?:please\s+|pls\s+)?(?:(?:can|could|would|will)\s+you\s+(?:please\s+)?)?${EN_VERB}\s+(?:me\s+|us\s+)?(?:an?\s+|the\s+|one\s+|some\s+)?(?:\w+\s+){0,2}?${EN_NOUN}s?\b[\s,:-]*(?:of|showing|that shows|with|depicting|where|in which|about|for)?\s*(.*)$`, 'is'),
  // "I want / I'd like / give me an image of X"
  new RegExp(String.raw`^(?:i\s+(?:want|need|would like|'d like)|give\s+me|show\s+me)\s+(?:an?\s+)?(?:\w+\s+){0,2}?${EN_NOUN}\s+(?:of|showing|depicting|with)\s+(.+)$`, 'is'),
  // "draw a cat", "paint the sea": a drawing verb is a request on its own
  new RegExp(String.raw`^(?:please\s+)?(?:(?:can|could|would)\s+you\s+(?:please\s+)?)?(?:draw|paint|sketch|illustrate)\s+(?:me\s+)?(.+)$`, 'is'),
];

const ET_PATTERNS: RegExp[] = [
  // "(palun) (kas sa saaksid) tee/loo/genereeri (mulle) (üks) pilt X-ist", "tee pilt, kus …", "pilt: …"
  new RegExp(String.raw`^(?:palun\s+)?(?:(?:kas\s+)?(?:sa\s+|te\s+)?(?:saaksid|saaksite|võiksid|võiksite)\s+)?(?:palun\s+)?${ET_VERB}\s+(?:mulle\s+|meile\s+)?(?:palun\s+)?(?:üks\s+|ühe\s+)?(?:\S+\s+){0,2}?${ET_NOUN}\b[\s,:-]*(?:kus|millel|mis kujutab|mis näitab|sellest,? kuidas|kuidas|kujutades|millest)?\s*(.*)$`, 'is'),
  // "joonista kass", "maali meri": the verb alone is a request
  new RegExp(String.raw`^(?:palun\s+)?(?:joonista|maali|visanda|kujuta)\s+(?:mulle\s+)?(.+)$`, 'is'),
  // "ma tahan/soovin pilti X-ist"
  new RegExp(String.raw`^(?:ma\s+)?(?:tahan|soovin|tahaksin|sooviksin)\s+(?:üht\s+|ühte\s+)?${ET_NOUN}\s+(.+)$`, 'is'),
];

function clean(description: string): string {
  return description
    .replace(/\s+/g, ' ')
    .replace(/^[\s,:;.\-–—"'“„]+|[\s"'”“]+$/g, '')
    .replace(/[.!?]+$/, '')
    .trim();
}

export function detectPictureRequest(text: string): PictureRequest | undefined {
  const message = text.trim();
  if (!message || message.length > 2000 || QUESTION_ABOUT.test(message)) return undefined;
  // A message of several lines or sentences after the request is still one request; only the first line decides.
  const firstLine = message.split(/\r?\n/)[0] ?? '';
  for (const [patterns, language] of [
    [ET_PATTERNS, 'et'],
    [EN_PATTERNS, 'en'],
  ] as const) {
    for (const pattern of patterns) {
      const m = pattern.exec(firstLine);
      if (!m) continue;
      const rest = message.slice(firstLine.length).trim();
      const description = clean([m[1] ?? '', rest].filter(Boolean).join(' '));
      if (description.length < 2) return undefined;
      return { description, language };
    }
  }
  return undefined;
}
