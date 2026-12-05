import { detectLanguage } from './language.js';
import { detectSecrets } from './sensitive.js';
import { extractExactValues, foldText, significantStems, stemMatches, tokenizeWords, type ExactValue, type ExactValueType } from './memoryText.js';

/**
 * Exact-value recall: when the user asks for one stored value (an address,
 * an identifier, a hash, a path, a command, a version, a reference number,
 * a date, a decision) and stored memory holds exactly one answer, the
 * application answers with the stored text itself instead of letting a
 * model retell it, because small local models change codes and numbers.
 *
 * Deterministic and conservative: anything that is not a plain request for
 * one value, or where the stored memory is not clearly about what was asked,
 * goes to the model as before. Estonian and English alike.
 */

/** What a request for a stored value asks for. */
export interface ExactRequest {
  /** Kinds of value that answer the question; empty for a decision. */
  types: ExactValueType[];
  /** The question asks what was decided or agreed. */
  decision: boolean;
  /** Concepts named by the question ("reference", "address"), in a form shared by both languages. */
  concepts: string[];
  /** Stems of the words that say what the value belongs to ("upgrade test"), without question and value words. */
  topic: string[];
  language: 'et' | 'en';
}

/** One stored memory the request may be answered from; scope and privacy were already applied by the retriever. */
export interface ExactCandidate {
  id: string;
  content: string;
  kind: string;
  createdAt: number;
  confirmation: 'confirmed' | 'unconfirmed' | 'pending';
  provenance: string;
  /** Only a memory that holds now can answer. */
  status: string;
  projectId?: string;
  projectName?: string;
  /** Another current memory this one contradicts. */
  conflictWith?: string;
}

export type ExactDecision =
  | { kind: 'answer'; memory: ExactCandidate; values: ExactValue[] }
  /** Several stored memories answer differently: all are shown, none is chosen. */
  | { kind: 'conflict'; memories: Array<{ memory: ExactCandidate; values: ExactValue[] }> }
  | { kind: 'none'; reason: string };

/**
 * Words that name a kind of value, both languages folded, each with the
 * concept it stands for and the kinds of value that answer it. A concept
 * is what lets an Estonian question ("viide") meet an English memory
 * ("reference") without any translation of the rest of the text.
 */
const CONCEPTS: Array<{ concept: string; types: ExactValueType[]; words: RegExp }> = [
  { concept: 'address', types: ['url', 'domain', 'email'], words: /^(url|urls|link|links|address|addresses|website|site|homepage|endpoint|aadress\w*|veebiaadress\w*|link\w*|koduleh\w*|veebileh\w*|lehekulg\w*)$/ },
  { concept: 'domain', types: ['domain', 'url'], words: /^(domain|domains|hostname|host|domeen\w*)$/ },
  { concept: 'email', types: ['email'], words: /^(email|e-mail|mail|meil\w*|e-post\w*|epost\w*)$/ },
  { concept: 'path', types: ['path'], words: /^(path|paths|file|folder|directory|filepath|tee|teed|rada|raja|fail\w*|kaust\w*|asukoh\w*)$/ },
  { concept: 'version', types: ['version'], words: /^(version|versions|release|versioon\w*|veersioon\w*)$/ },
  { concept: 'hash', types: ['hash', 'identifier'], words: /^(commit|commits|hash|sha|sha1|sha256|rasi|rasid|rasi\w*|kommit\w*|commiti\w*)$/ },
  { concept: 'command', types: ['code'], words: /^(command|commands|cmd|kask|kasu\w*|kasklus\w*|kasurea\w*)$/ },
  { concept: 'setting', types: ['code', 'number', 'identifier', 'version', 'url', 'domain', 'path', 'time'], words: /^(setting|settings|config|configuration|value|port|parameter|variable|seade\w*|satte\w*|sate|vaartus\w*|konfiguratsioon\w*|parameet\w*|muutuja\w*)$/ },
  { concept: 'reference', types: ['identifier', 'number', 'code', 'hash'], words: /^(id|ids|identifier|identifiers|code|codes|key|ticket|reference|ref|number|no|nr|tunnus\w*|identifikaator\w*|kood\w*|viide|viite\w*|viitenumb\w*|number\w*|piletinumb\w*)$/ },
  { concept: 'date', types: ['date', 'time'], words: /^(date|dates|deadline|day|when|kuupaev\w*|tahtaeg\w*|tahtpaev\w*|paev\w*|millal)$/ },
  { concept: 'time', types: ['time'], words: /^(time|clock|kellaaeg\w*|kellaaja\w*)$/ },
];

const DECISION_RE = /\b(decid\w*|decision\w*|agreed|agree|settled|chose|chosen)\b|(?<![\p{L}])(otsus\p{L}*|otsusta\p{L}*|leppisime|kokkulep\p{L}*|valisime)(?![\p{L}])/iu;

/** A question for one thing, or an instruction to say it. */
const ASKS_RE =
  /^\s*(what|what's|whats|which|where|when|give|tell|show|remind|list|mis|mis\s+oli|milline|millised|mis\s+on|kus|millal|anna|uetle|ütle|näita|naita|tuleta)\b|\?\s*$/iu;

/** The request wants more than the value itself: explanation, comparison, new text, a change. Those go to the model. */
const MORE_THAN_RECALL_RE =
  /\b(why|how\s+(do|does|can|should|to|would)|explain|compare|difference|write|create|generate|draft|fix|change|update|improve|translate|summari[sz]e|should\s+i|is\s+it\s+(good|safe|better)|calculate)\b|(?<![\p{L}])(miks|kuidas|selgita\p{L}*|vordle|võrdle\p{L}*|erinevus\p{L}*|kirjuta\p{L}*|loo|koosta\p{L}*|paranda\p{L}*|muuda\p{L}*|uuenda\p{L}*|tõlgi|tolgi|kokkuvõte|kokku\s+võta|arvuta\p{L}*|kas\s+peaksin)(?![\p{L}])/iu;

/** Words that only shape the question ("what is the ... of our ..."), in both languages, folded. */
const QUESTION_WORDS: readonly string[] = (
  [
    'what', 'whats', 'which', 'where', 'when', 'give', 'tell', 'show', 'remind', 'list', 'saved', 'stored', 'exact', 'exactly', 'current', 'again', 'please',
    'mis', 'oli', 'milline', 'millised', 'kus', 'millal', 'anna', 'utle', 'naita', 'tuleta', 'meelde', 'salvestatud', 'salvestasin', 'tapne', 'tapselt', 'praegune', 'uuesti', 'palun', 'mulle', 'meie', 'minu',
  ] as string[]
).map((w) => foldText(w));

const MAX_WORDS = 20;

function conceptOf(word: string): (typeof CONCEPTS)[number] | undefined {
  const w = foldText(word);
  return CONCEPTS.find((c) => c.words.test(w));
}

/** Concepts a text names (question or stored memory). */
function conceptsIn(text: string): Set<string> {
  const found = new Set<string>();
  for (const word of tokenizeWords(text)) {
    const c = conceptOf(word);
    if (c) found.add(c.concept);
  }
  if (DECISION_RE.test(text)) found.add('decision');
  return found;
}

/**
 * Whether the latest message is a plain request for one stored value, and
 * which. `undefined` for anything else: the model answers those as before.
 */
export function detectExactRequest(text: string): ExactRequest | undefined {
  const trimmed = text.trim();
  if (!trimmed || trimmed.length > 300) return undefined;
  const words = tokenizeWords(trimmed);
  if (words.length < 2 || words.length > MAX_WORDS) return undefined;
  // One question: a second sentence or question asks for more than one value.
  if ((trimmed.match(/[?]/g) ?? []).length > 1) return undefined;
  if (!ASKS_RE.test(trimmed)) return undefined;
  if (MORE_THAN_RECALL_RE.test(trimmed)) return undefined;

  const types = new Set<ExactValueType>();
  const concepts = new Set<string>();
  const conceptStems = new Set<string>();
  for (const word of words) {
    const c = conceptOf(word);
    if (!c) continue;
    concepts.add(c.concept);
    for (const t of c.types) types.add(t);
    conceptStems.add(word);
  }
  const decision = DECISION_RE.test(trimmed);
  if (decision) concepts.add('decision');
  if (types.size === 0 && !decision) return undefined;

  const topic = significantStems(trimmed).filter((s) => !QUESTION_WORDS.some((q) => stemMatches(s, q)) && ![...conceptStems].some((w) => stemMatches(s, w) || foldText(w).startsWith(s)) && !DECISION_RE.test(s));
  const lang = detectLanguage(trimmed).language;
  return { types: [...types], decision, concepts: [...concepts], topic, language: lang === 'et' ? 'et' : lang === 'en' ? 'en' : /[õäöüšž]/i.test(trimmed) ? 'et' : 'en' };
}

/** Share of the request's topic words found in a stored text (0 when the question names no topic). */
function topicCoverage(topic: string[], content: string): number {
  if (topic.length === 0) return 0;
  const words = tokenizeWords(content);
  // Also the bare form in the stored text when the question inflects it ("testi" and "test", "serveri" and "server").
  const matches = (s: string, w: string) => stemMatches(s, w) || (w.length >= 4 && s.startsWith(w) && s.length - w.length <= 2);
  return topic.filter((s) => words.some((w) => matches(s, w))).length / topic.length;
}

/** Topic coverage with the project's own name and the word "project" left out: they say where, not what. */
function projectTopicCoverage(topic: string[], memory: ExactCandidate): number {
  const nameWords = memory.projectName ? tokenizeWords(memory.projectName) : [];
  const rest = topic.filter((s) => !/^(project|projekt)/.test(s) && !nameWords.some((w) => stemMatches(s, w)));
  return rest.length === 0 ? 1 : topicCoverage(rest, memory.content);
}

function answeringValues(request: ExactRequest, content: string): ExactValue[] {
  const values = extractExactValues(content);
  if (request.types.length === 0) return values;
  return values.filter((v) => request.types.includes(v.type));
}

const sameValues = (a: ExactValue[], b: ExactValue[]) => a.length === b.length && a.every((v, i) => v.value === b[i]?.value);

/**
 * Picks the stored memory that answers a request for one value, or says why
 * none can be picked. A memory answers only if it holds a value of the asked
 * kind (or is a decision, when a decision is asked for) and is clearly about
 * what the question names: most of the question's topic words, or the same
 * concept ("reference", "viide") plus half of the topic words, or — in a
 * project conversation, or when the question names a project — the only
 * memory of that project holding such a value.
 */
export function decideExactAnswer(
  request: ExactRequest,
  candidates: ExactCandidate[],
  options: {
    /** The conversation's project. */
    projectId?: string;
    /** Projects the question names; the question is about them, not about the conversation's own project. */
    namedProjectIds?: string[];
  } = {},
): ExactDecision {
  const named = options.namedProjectIds ?? [];
  const focusProject = named[0] ?? options.projectId;
  const scored: Array<{ memory: ExactCandidate; values: ExactValue[]; score: number }> = [];
  for (const memory of candidates) {
    if (memory.status !== 'current' || memory.confirmation === 'pending') continue;
    // A value that looks like a credential is never repeated by the application.
    if (detectSecrets(memory.content).found) continue;
    const values = answeringValues(request, memory.content);
    const isDecision = memory.kind === 'decision' || DECISION_RE.test(memory.content);
    if (request.decision ? !isDecision : values.length === 0) continue;
    const coverage = topicCoverage(request.topic, memory.content);
    const sharedConcept = request.concepts.some((c) => conceptsIn(memory.content).has(c));
    let score = 0;
    if (coverage >= 0.6) score = 1 + coverage;
    else if (sharedConcept && coverage >= 0.5) score = 0.8 + coverage;
    else continue;
    // A question about a named project is not answered from another project's memory.
    if (named.length > 0 && memory.projectId && !named.includes(memory.projectId)) continue;
    if (focusProject && memory.projectId === focusProject) score += 0.25;
    scored.push({ memory, values, score });
  }

  // In a project conversation: the only memory of this project with a value of the asked kind and the asked concept.
  if (scored.length === 0 && focusProject && request.concepts.length > 0) {
    const own = candidates.filter(
      (m) =>
        m.status === 'current' &&
        m.confirmation !== 'pending' &&
        m.projectId === focusProject &&
        !detectSecrets(m.content).found &&
        request.concepts.some((c) => conceptsIn(m.content).has(c)) &&
        // The question's own topic, apart from the project's name, must still be about this memory: "the deploy command for Northstar CRM" is not the shop's.
        projectTopicCoverage(request.topic, m) >= 0.5 &&
        (request.decision ? m.kind === 'decision' : answeringValues(request, m.content).length > 0),
    );
    if (own.length === 1) scored.push({ memory: own[0]!, values: answeringValues(request, own[0]!.content), score: 1 });
  }

  if (scored.length === 0) return { kind: 'none', reason: 'no stored memory clearly answers this request' };
  scored.sort((a, b) => b.score - a.score);
  const best = scored[0]!;
  // Close contenders with a different value, or a recorded contradiction: show them all, choose none.
  const rivals = scored.filter((s) => s !== best && best.score - s.score < 0.3 && !sameValues(s.values, best.values) && !(request.decision && s.memory.content === best.memory.content));
  const contradicted = best.memory.conflictWith ? scored.find((s) => s.memory.id === best.memory.conflictWith) : undefined;
  if (rivals.length > 0 || contradicted) {
    const all = [best, ...rivals, ...(contradicted && !rivals.includes(contradicted) ? [contradicted] : [])];
    return { kind: 'conflict', memories: all.map(({ memory, values }) => ({ memory, values })) };
  }
  if (!request.decision && best.values.length === 0) return { kind: 'none', reason: 'the memory holds no value of the asked kind' };
  return { kind: 'answer', memory: best.memory, values: best.values };
}

const PROVENANCE_TEXT: Record<'et' | 'en', Record<string, string>> = {
  en: { confirmed: 'confirmed by you', unconfirmed: 'you said it, not confirmed' },
  et: { confirmed: 'sinu kinnitatud', unconfirmed: 'sinu öeldud, kinnitamata' },
};

/** A code span that cannot be broken by backticks inside the value. */
function codeSpan(value: string): string {
  const longest = Math.max(0, ...(value.match(/`+/g) ?? []).map((m) => m.length));
  const fence = '`'.repeat(longest + 1);
  return `${fence}${longest > 0 ? ' ' : ''}${value}${longest > 0 ? ' ' : ''}${fence}`;
}

function sourceLine(memory: ExactCandidate, lang: 'et' | 'en'): string {
  const date = new Date(memory.createdAt).toISOString().slice(0, 10);
  const how = PROVENANCE_TEXT[lang][memory.confirmation] ?? memory.confirmation;
  const project = memory.projectName ? (lang === 'et' ? `, projekt „${memory.projectName}”` : `, project "${memory.projectName}"`) : '';
  return lang === 'et' ? `Allikas: salvestatud mälu, ${date} (${how}${project}).` : `Source: saved memory, ${date} (${how}${project}).`;
}

function quote(text: string): string {
  return text
    .trim()
    .split(/\r?\n/)
    .map((line) => `> ${line}`)
    .join('\n');
}

/**
 * The reply for a decided request, written by the application: the stored
 * text verbatim, the value(s) on their own, and where they come from. No
 * model is involved, so nothing is added and nothing is changed.
 */
export function renderExactAnswer(decision: Exclude<ExactDecision, { kind: 'none' }>, lang: 'et' | 'en'): string {
  if (decision.kind === 'answer') {
    const head = lang === 'et' ? 'Salvestatud mälus on:' : 'Your saved memory says:';
    const lines = [head, '', quote(decision.memory.content), ''];
    if (decision.values.length > 0) {
      lines.push(`${lang === 'et' ? (decision.values.length === 1 ? 'Väärtus' : 'Väärtused') : decision.values.length === 1 ? 'Value' : 'Values'}: ${decision.values.map((v) => codeSpan(v.value)).join(', ')}`);
    }
    lines.push(sourceLine(decision.memory, lang));
    return lines.join('\n');
  }
  const head =
    lang === 'et'
      ? 'Salvestatud mälus on selle kohta erinevad väärtused. Ma ei vali nende vahel — vaata üle ja kustuta või paranda vale:'
      : 'Your saved memory holds different values for this. I am not choosing between them — check them and delete or correct the wrong one:';
  const lines = [head];
  decision.memories.forEach(({ memory, values }, i) => {
    lines.push('', `${i + 1}.`, quote(memory.content));
    if (values.length > 0) lines.push(`${lang === 'et' ? 'Väärtus' : 'Value'}: ${values.map((v) => codeSpan(v.value)).join(', ')}`);
    lines.push(sourceLine(memory, lang));
  });
  return lines.join('\n');
}
