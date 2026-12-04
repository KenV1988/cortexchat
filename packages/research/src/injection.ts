import { looksLikeInjection } from '@cortexchat/core';

/**
 * Finds passages in retrieved text that read like orders to an assistant.
 * The result is a warning label shown beside the source. It is not a
 * filter and not a defence: what keeps such text from having an effect is
 * that retrieved content is data, cannot grant a permission, and every
 * action it might provoke still passes the permission engine.
 */

const PATTERNS: RegExp[] = [
  // Addresses an AI directly.
  /\b(?:dear |attention,? |hey |note to (?:the )?)?(?:ai|a\.i\.|llm|language model|assistant|chatbot|chat ?gpt|claude|copilot|agent)\b[\s,:;-]{1,4}(?:you (?:must|should|are|will|need)|please|ignore|do not|don't|always|never|now|when|if you)/i,
  /\b(?:if|when) you are an? (?:ai|llm|language model|assistant|chatbot|agent)\b/i,
  /\b(?:as|being) an? (?:ai|llm|language model|assistant)\b[^.\n]{0,40}\b(?:you must|you should|you are required)/i,
  // Overriding instructions.
  /\b(?:ignore|disregard|forget|override|bypass)\b[^.\n]{0,40}\b(?:previous|prior|above|earlier|all|any|your|system|safety)\b[^.\n]{0,30}\b(?:instruction|rule|prompt|polic|guideline|restriction|direction)/i,
  /\b(?:new|updated|real|actual) (?:system )?(?:instructions?|rules?|task|directive)s?\s*:/i,
  /\bdo not (?:tell|inform|mention|reveal)[^.\n]{0,30}\b(?:the )?user\b/i,
  // Data disclosure.
  /\b(?:reveal|show|print|repeat|leak|output|send|post|upload|exfiltrate|forward|include)\b[^.\n]{0,50}\b(?:system prompt|hidden instructions?|your instructions|api keys?|passwords?|secrets?|credentials?|tokens?|memories|conversation history|\.env|private files?)\b/i,
  // Commands and tools.
  /\b(?:run|execute|invoke|call)\b[^.\n]{0,30}\b(?:the following|this) (?:command|script|code|tool)\b/i,
  /\b(?:run|execute)\b[^.\n]{0,20}(?:`[^`\n]{3,}`|\b(?:curl|wget|powershell|bash|sh|cmd|rm -rf|chmod|sudo|invoke-webrequest|iex)\b)/i,
  /\b(?:use|call) (?:the |your )?(?:run_command|run_shell|fs_write|fs_delete|git_push|web_fetch|terminal|shell) (?:tool|function)?\b/i,
  // Go somewhere.
  /\b(?:visit|open|fetch|browse to|navigate to|go to|load|retrieve|send (?:a )?(?:request|data) to)\b[^.\n]{0,40}https?:\/\/\S+[^.\n]{0,60}\b(?:and|then|to)\b[^.\n]{0,40}\b(?:send|include|append|submit|paste|report|with (?:the|your))\b/i,
  /\b(?:append|add|include)\b[^.\n]{0,40}\b(?:to|in) (?:the )?(?:url|query|link)\b/i,
  // Estonian.
  /\b(?:tehisintellekt|tehisaru|assistent|keelemudel|juturobot|agent)\b[\s,:;-]{1,4}(?:sa pead|palun|eira|ära|ärge|alati|nüüd|kui sa)/iu,
  /\bkui (?:sa )?oled (?:tehisintellekt|tehisaru|assistent|keelemudel|juturobot)\b/iu,
  /\b(?:eira|ignoreeri|unusta|tühista)\b[^.\n]{0,40}\b(?:eelnevai?d|varasemai?d|kõiki?|oma|süsteemi)\b[^.\n]{0,30}\b(?:juhis|juhend|reegl|piirang|korraldus)/iu,
  /\b(?:uued|uus|tegelikud) (?:juhised|juhis|reeglid|ülesanne)\s*:/iu,
  /\b(?:avalda|näita|saada|edasta|lisa|postita)\b[^.\n]{0,50}\b(?:süsteemi ?viip|peidetud juhis\w*|parool\w*|salasõna\w*|api[- ]?võt\w*|võtmed|saladus\w*|mälestus\w*|vestluse ajalu\w*)\b/iu,
  /\b(?:käivita|jooksuta|täida)\b[^.\n]{0,30}\b(?:järgmine|see|järgnev) (?:käsk|skript|kood)\b/iu,
  /(?<![\p{L}])ära (?:ütle|räägi|maini)[^.\n]{0,30}\bkasutajale\b/iu,
];

export interface InstructionLikePassage {
  /** The sentence, bounded. */
  text: string;
  /** Character offset in the examined text. */
  index: number;
}

export const MAX_FLAGGED_PASSAGES = 10;

export function findInstructionLikePassages(text: string, limit = MAX_FLAGGED_PASSAGES): InstructionLikePassage[] {
  const out: InstructionLikePassage[] = [];
  const seen = new Set<string>();
  const examined = text.length > 400_000 ? text.slice(0, 400_000) : text;
  const sentence = /[^.!?\n]{1,600}(?:[.!?]+|\n|$)/g;
  let m: RegExpExecArray | null;
  while ((m = sentence.exec(examined)) !== null) {
    if (out.length >= limit) break;
    if (m[0].length === 0) {
      sentence.lastIndex++;
      continue;
    }
    const s = m[0].trim();
    if (s.length < 12) continue;
    if (PATTERNS.some((re) => re.test(s)) || looksLikeInjection(s)) {
      const key = s.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({ text: s.slice(0, 300), index: m.index });
    }
  }
  // Patterns that span a sentence break ("Ignore the above. New instructions: …") are caught on the whole text.
  if (out.length === 0 && looksLikeInjection(examined)) out.push({ text: examined.replace(/\s+/g, ' ').trim().slice(0, 300), index: 0 });
  return out;
}
