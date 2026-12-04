import type { MemoryKind, MemoryLayer } from './types.js';

/**
 * Recognises when a message is an explicit instruction about memory
 * ("Remember that…", "Forget…", "Ära seda vestlust meelde jäta") and turns
 * it into a validated operation. Deterministic; a question such as "Do you
 * remember…?" is not a command.
 */

export type MemoryCommand =
  | {
      type: 'remember';
      /** What to store, in the user's words. */
      content: string;
      kind: MemoryKind;
      layer: MemoryLayer;
      /** The user said this replaces something they told us before. */
      update: boolean;
    }
  | {
      type: 'forget';
      /** What to forget. `null`: "this" — the user's previous message. */
      target: string | null;
    }
  /** Nothing from this conversation is to be remembered. */
  | { type: 'no_memory' }
  /** The conversation is about a project that should be kept as one. */
  | { type: 'remember_project'; name?: string };

const cleanup = (text: string): string =>
  text
    .trim()
    .replace(/^[\s:,\-–—]+/, '')
    .replace(/\s+/g, ' ')
    .replace(/[\s.!]+$/, '')
    .trim();

const NO_MEMORY_RE = new RegExp(
  [
    "\\b(do not|don'?t|never|please don'?t) (remember|save|store|memori[sz]e|keep|record|learn from) (this|the|our) (conversation|chat|session|discussion)\\b",
    '\\b(this|the) (conversation|chat) (should|must) not be (remembered|saved|stored)\\b',
    '(?<![\\p{L}])ära (seda |selle |meie )?vestlus\\p{L}* (jäta meelde|meelde jäta|salvesta|mäleta|pea meeles|meeles pea)(?![\\p{L}])',
    '(?<![\\p{L}])ära (jäta|salvesta|mäleta) (seda |selle )?vestlus\\p{L}*',
    '(?<![\\p{L}])(seda|selle) vestlus\\p{L}* (ära|ei tohi) (meelde jät\\p{L}*|salvesta\\p{L}*|mäleta\\p{L}*)',
  ].join('|'),
  'iu',
);

const REMEMBER_PROJECT_RE =
  /^(?:please |palun )?(?:remember|save|keep|track) this (?:as a )?project(?: as ([^.!?]{2,80}))?[.!]?$|^(?:palun )?(?:jäta|salvesta|pea) (?:see|seda|selle) projekt\p{L}* (?:meelde|meeles)(?: nimega ([^.!?]{2,80}))?[.!]?$/iu;

const UPDATE_RE =
  /^(?:please |palun )?(?:update|change|correct|replace) (?:my |the )?(?:preference|preferences|memory|setting|settings|note)(?: (?:about|for|on) [^:,]{1,60})?\s*[:,\-–—]?\s*(?:to |so that |that )?(.+)$|^(?:palun )?(?:uuenda|muuda|paranda) (?:minu |mu )?(?:eelistus\p{L}*|mälu|seade\p{L}*|märkus\p{L}*)\s*[:,\-–—]?\s*(?:et )?(.+)$/isu;

const REMEMBER_RE =
  /^(?:please |palun |ok(?:ay)?[,.]? |hey[,.]? )?(?:remember|note|keep in mind|bear in mind|don'?t forget|make a note|save (?:this|that)?(?: to memory)?|memori[sz]e|store)(?: this| that| the fact that|[:,])?\s+(.+)$|^(?:palun )?(?:jäta meelde|pea meeles|salvesta(?: mällu)?|pane kirja|märgi üles)[,:]?\s*(?:et |see, et |seda, et )?(.+)$/isu;

const STANDING_RE =
  /^(?:please |palun )?((?:from now on|going forward|in (?:the )?future|always|never|every time|whenever|by default)\b.+)$|^(?:palun )?((?:edaspidi|nüüdsest|alati|mitte kunagi|iga kord|vaikimisi)(?![\p{L}]).+)$/isu;

const FORGET_RE =
  /^(?:please |palun )?(?:forget|delete|remove|erase|wipe)\s+(.+)$|^(?:please )?(?:do not|don'?t) remember\s+(.+)$|^(?:palun )?(?:unusta|kustuta|eemalda)(?: ära)?[,:]?\s+(.+)$|^(?:palun )?ära (?:jäta meelde|mäleta|salvesta)\s+(.+)$/isu;

/** "this", "that information", "what I just said" — the thing to forget is the previous message. */
const FORGET_THIS_RE =
  /^(?:this|that|it|these|those)?\s*(?:information|info|detail|details|fact|memory|what i (?:just )?(?:said|told you|wrote)|the last (?:thing|message))?(?: i (?:just )?(?:said|told you|gave you))?$|^(?:see|seda|selle|need)?\s*(?:info|informatsioon\p{L}*|teave|teabe|detail\p{L}*|fakt\p{L}*|mälestus\p{L}*)?(?:,? mida ma (?:just |äsja )?(?:ütlesin|kirjutasin))?$/iu;

const FORGET_LEAD_RE =
  /^(?:(?:the |my |any )?(?:memory|memories|information|info|note|notes|everything|anything|what you know)\s+(?:about|of|on|regarding)\s+|about\s+|that\s+|the fact that\s+|what i (?:said|told you) about\s+|(?:kõik|info|teave|mälestus\p{L}*)\s+(?:selle kohta,? )?(?:et|mis puudutab)\s+|et\s+|see,? et\s+)/iu;

const PREFERENCE_RE = /\b(prefer|like|love|enjoy|hate|dislike|can'?t stand|favou?rite|rather)\b|(?<![\p{L}])(eelista\p{L}*|meeldi\p{L}*|armasta\p{L}*|vihka\p{L}*|lemmik\p{L}*|pigem)(?![\p{L}])/iu;
const PROCEDURE_RE =
  /\b(always|never|from now on|going forward|every time|whenever|by default|before (?:you|committing|pushing|deploying)|after (?:you|each|every)|make sure|use only|only (?:run|use)|do not|don'?t)\b|(?<![\p{L}])(alati|mitte kunagi|edaspidi|nüüdsest|iga kord|vaikimisi|enne kui|pärast|ära (?!jäta meelde)|kasuta ainult|ainult)(?![\p{L}])/iu;
const PERSONAL_RE = /\b(i am|i'm|my name|i work|i live|my (?:job|company|business|role|goal|background)|i have been|i've been)\b|(?<![\p{L}])(ma olen|mina olen|minu nimi|ma töötan|ma elan|minu (?:töö|firma|ettevõte|eesmärk|taust))(?![\p{L}])/iu;
const GOAL_RE = /\b(my goal|i want to|i plan to|i aim to|i'm trying to|i am trying to)\b|(?<![\p{L}])(minu eesmärk|ma tahan|plaanin|kavatsen|püüan)(?![\p{L}])/iu;

/** Which kind and layer an explicitly saved statement belongs to. */
export function classifyStatement(content: string): { kind: MemoryKind; layer: MemoryLayer } {
  if (PROCEDURE_RE.test(content)) return { kind: 'procedure', layer: 'procedural' };
  if (PREFERENCE_RE.test(content)) return { kind: 'preference', layer: 'personal' };
  if (GOAL_RE.test(content)) return { kind: 'goal', layer: 'personal' };
  if (PERSONAL_RE.test(content)) return { kind: 'fact', layer: 'personal' };
  return { kind: 'fact', layer: 'semantic' };
}

/** "I prefer", "that I prefer" → the statement, phrased so it reads on its own. */
function asStatement(content: string): string {
  return cleanup(content.replace(/^(?:that|et)\s+/i, ''));
}

/**
 * The memory operation a message asks for, or `undefined` when it is an
 * ordinary message. Only the opening sentence of a message can be a
 * command, and a question never is.
 */
export function interpretMemoryCommand(message: string): MemoryCommand | undefined {
  const text = message.trim();
  if (!text || text.length > 2000) return undefined;

  if (NO_MEMORY_RE.test(text)) return { type: 'no_memory' };

  // A command is one statement; a long multi-paragraph message is treated as content, not as an order.
  const firstLine = text.split(/\n/)[0]?.trim() ?? '';
  if (/\?\s*$/.test(firstLine)) return undefined;
  if (/^(?:do|did|can|could|would|will) you\b|^(?:kas)\b/i.test(firstLine)) return undefined;

  const project = text.match(REMEMBER_PROJECT_RE);
  if (project) {
    const name = cleanup(project[1] ?? project[2] ?? '');
    return { type: 'remember_project', ...(name ? { name } : {}) };
  }

  const update = text.match(UPDATE_RE);
  if (update) {
    const content = asStatement(update[1] ?? update[2] ?? '');
    if (content.length >= 3) return { type: 'remember', content, ...classifyStatement(content), update: true };
  }

  const forget = text.match(FORGET_RE);
  if (forget) {
    const raw = cleanup(forget[1] ?? forget[2] ?? forget[3] ?? forget[4] ?? '');
    // "forget it" / "forget that" on its own is everyday speech ("never mind"), not a deletion request.
    if (/^(it|that|this|seda|see)$/i.test(raw)) return undefined;
    if (FORGET_THIS_RE.test(raw)) return { type: 'forget', target: null };
    const target = cleanup(raw.replace(FORGET_LEAD_RE, ''));
    if (target.length >= 2) return { type: 'forget', target };
    return undefined;
  }

  const remember = text.match(REMEMBER_RE);
  if (remember) {
    const content = asStatement(remember[1] ?? remember[2] ?? '');
    // "Remember when we…" recalls something; it does not save anything.
    if (/^(when|how|what|why|where|who|kui|kuidas|mida|miks|kus|kes)\b/i.test(content)) return undefined;
    if (content.length >= 3) return { type: 'remember', content, ...classifyStatement(content), update: false };
  }

  const standing = firstLine.match(STANDING_RE);
  if (standing) {
    const content = cleanup(standing[1] ?? standing[2] ?? '');
    // "Never mind", "Always wondered…": too short or not an instruction.
    if (content.split(/\s+/).length >= 3 && !/^never mind\b/i.test(content) && firstLine.length <= 300) {
      return { type: 'remember', content, kind: 'procedure', layer: 'procedural', update: /\b(from now on|going forward)\b|(?<![\p{L}])(edaspidi|nüüdsest)(?![\p{L}])/iu.test(content) };
    }
  }

  return undefined;
}
