import { foldText, tokenizeWords } from './memoryText.js';

/**
 * Decides, from the latest user message alone, how much memory lookup a
 * request deserves and what kind. Deterministic: no model call. Estonian
 * and English patterns are kept side by side.
 */

export interface TimeRange {
  from: number;
  to: number;
  /** The words that named it ("yesterday", "eelmisel nädalal"). */
  label: string;
}

export type RecallNeed =
  /** Nothing is looked up except standing preferences (a greeting, small talk). */
  | 'standing'
  /** A cheap keyword / identifier / entity lookup; no embedding call. */
  | 'targeted'
  /** The request depends on earlier knowledge: every signal is used, including meaning search. */
  | 'broad';

export type RecallTopic = 'user' | 'projects' | 'tasks' | 'decisions';

export interface RecallIntent {
  need: RecallNeed;
  /** The request asks about how things were, so replaced facts are wanted too. */
  wantsHistory: boolean;
  /** "the same as before", "continue", "what we discussed": the answer lies in earlier conversations. */
  refersBack: boolean;
  /** A project is meant without being named ("my website", "the project", "eelmise projektiga"). */
  impliesProject: boolean;
  /** Kinds of thing an indirect reference points at ("website", "repository"). */
  referencedTypes: Array<'website' | 'repository' | 'project'>;
  /** The request asks for an overview rather than one fact. */
  topic?: RecallTopic;
  timeRange?: TimeRange;
  /** Most recent first matters more than best match ("last time", "viimati"). */
  preferRecent: boolean;
}

const POSSESSIVE_RE = /\b(my|our|mine|ours)\b|(?<![\p{L}])(minu|mu|meie|mul|meil|mulle|meile|oma)(?![\p{L}])/iu;

const REFERS_BACK_RE = new RegExp(
  [
    // English
    '\\b(as|like) (before|last time|usual|always|we (did|discussed|agreed))\\b',
    '\\bsame (settings?|setup|config\\w*|way|approach|as (before|last time))\\b',
    '\\b(continue|resume|carry on|pick up|keep) (working|with|on|where|going)\\b',
    "\\b(let'?s|can we|shall we) continue\\b",
    '\\bwe (discussed|decided|agreed|talked|spoke|settled|chose|planned)\\b',
    '\\b(did|have) we (decide|agree|discuss|talk|choose|decided|agreed|discussed)\\b',
    '\\b(do you|you) (still )?(remember|recall|know about)\\b',
    '\\bwhat do you (remember|know)\\b',
    '\\b(last|previous|earlier) (time|conversation|chat|session|discussion)\\b',
    '\\b(the|that|this) (problem|issue|bug|error|thing|topic|idea|plan) (we|i) (discussed|mentioned|talked about|had)\\b',
    '\\b(previously|earlier|the other day|a while ago)\\b',
    '\\bwe (fixed|solved|resolved|built|changed|configured|set up|tried|used|did)\\b',
    '\\bwhere (we|i) (left off|stopped|were|got to)\\b',
    '\\bwhat did (the|my|our) [\\p{L}]+ (request|ask|say|want|need|tell|send|report)\\b',
    // Estonian
    '(?<![\\p{L}])(jätka\\p{L}*|jätkame|jätkata)(?![\\p{L}])',
    '(?<![\\p{L}])nagu (enne|varem|ikka|tavaliselt|eelmine kord|viimati|kokku leppisime)(?![\\p{L}])',
    '(?<![\\p{L}])sama\\p{L}* (seade\\p{L}*|sätte\\p{L}*|moodi|viisil|lahendus\\p{L}*)(?![\\p{L}])',
    '(?<![\\p{L}])(leppisime|otsustasime|rääkisime|arutasime|valisime|plaanisime|sõlmisime)(?![\\p{L}])',
    '(?<![\\p{L}])(mäleta\\p{L}*|meenuta\\p{L}*)(?![\\p{L}])',
    '(?<![\\p{L}])mida sa (minu|mu|meie)\\p{L}* kohta tead',
    '(?<![\\p{L}])(eelmi\\p{L}*|varase\\p{L}*) (kord\\p{L}*|vestlus\\p{L}*|projekt\\p{L}*|teema\\p{L}*|töö\\p{L}*)(?![\\p{L}])',
    '(?<![\\p{L}])(viimati|varem|hiljuti|eelmine kord|eelmisel korral)(?![\\p{L}])',
    '(?<![\\p{L}])(parandasime|lahendasime|ehitasime|muutsime|seadistasime|proovisime|kasutasime|tegime)(?![\\p{L}])',
    '(?<![\\p{L}])kus (pooleli|me pooleli)(?![\\p{L}])',
    '(?<![\\p{L}])mida (klient|tellija|ülemus|tiim)\\p{L}* (soovis|palus|ütles|tahtis|küsis|saatis)(?![\\p{L}])',
  ].join('|'),
  'iu',
);

const HISTORY_RE =
  /\b(previous|former|old|older|original(ly)?|used to|before (the|we|i|it)|earlier|back then|at first|no longer|history of)\b|\b(before|previously)\s*[?.!]*$|(?<![\p{L}])(enne|varem)\s*[?.!]*$|(?<![\p{L}])(eelmi\p{L}*|varase\p{L}*|vana\p{L}*|endi\p{L}*|algne|algselt|alguses|kunagi|enam ei|ajalug\p{L}*)(?![\p{L}])/iu;

const RECENT_RE = /\b(last time|latest|most recent(ly)?|recently|just now|lately|left off)\b|(?<![\p{L}])pooleli jä\p{L}*|(?<![\p{L}])(viimati|viimane|viimase\p{L}*|hiljuti|äsja)(?![\p{L}])/iu;

const TOPIC_PATTERNS: Array<[RecallTopic, RegExp]> = [
  [
    'tasks',
    /\b(unfinished|pending|open|outstanding|remaining|todo|to-do|in progress|not (yet )?(done|finished)|still needs? (work|doing|to be done)|needs? (more )?work|left to do|left off)\b|(?<![\p{L}])(pooleli|lõpetamata|tegemata|ootel|töös|lahtise\p{L}*|järele jään\p{L}*|veel teha|vaja\p{L}* veel)(?![\p{L}])/iu,
  ],
  ['decisions', /\b(decid\w+|decision\w*|agree[ds]?|agreed|settled|chose|chosen)\b|(?<![\p{L}])(otsusta\p{L}*|otsus\p{L}*|leppisime|kokkulep\p{L}*|valisime)(?![\p{L}])/iu],
  ['projects', /\b(projects|which project|what project|my project list)\b|(?<![\p{L}])(projektid|projekte|projektidest|millise\p{L}* projekt\p{L}*|mis projekt\p{L}*)(?![\p{L}])/iu],
  [
    'user',
    /\b(about me|about myself|who am i|know about my(self)?\b|remember about me)\b|(?<![\p{L}])(minu kohta|mu kohta|minust|kes ma olen)(?![\p{L}])/iu,
  ],
];

const TYPE_PATTERNS: Array<['website' | 'repository' | 'project', RegExp]> = [
  ['website', /\b(web ?site|site|web ?page|homepage|landing page|web ?shop|online store|blog|domain)\b|(?<![\p{L}])(veebileh\p{L}*|kodule\p{L}*|veebisai\p{L}*|sai[dt]\p{L}*|e-pood\p{L}*|veebipood\p{L}*|blogi\p{L}*|domeen\p{L}*)(?![\p{L}])/iu],
  ['repository', /\b(repo|repository|codebase|branch)\b|(?<![\p{L}])(repo\p{L}*|hoidla\p{L}*|koodibaas\p{L}*|haru\p{L}*)(?![\p{L}])/iu],
  ['project', /\b(project|app|application|product|saas|tool|system)\b|(?<![\p{L}])(projekt\p{L}*|rakendus\p{L}*|äpp\p{L}*|toode\p{L}*|toote\p{L}*|süsteem\p{L}*)(?![\p{L}])/iu],
];

const RESUME_RE = /\bwhere (we|i) (left off|stopped|got to)\b|\b(pick|carry|continue) (up |on )?(from )?where\b|(?<![\p{L}])(kus|sealt,? kus) (me )?pooleli/iu;

const DAY = 24 * 60 * 60 * 1000;

function startOfDay(ms: number): number {
  const d = new Date(ms);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

/** Monday 00:00 of the week containing `ms`. */
function startOfWeek(ms: number): number {
  const d = new Date(startOfDay(ms));
  const weekday = (d.getDay() + 6) % 7;
  return d.getTime() - weekday * DAY;
}

const NUMBER_WORDS: Record<string, number> = {
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, a: 1, an: 1, couple: 2, few: 3,
  uks: 1, kaks: 2, kolm: 3, neli: 4, viis: 5, kuus: 6, seitse: 7, paar: 2, moni: 3,
};

/** The period of time a message names, if any. `now` is injected so the result is testable. */
export function parseTimeReference(text: string, now: number): TimeRange | undefined {
  const t = foldText(text);
  const today = startOfDay(now);
  const range = (from: number, to: number, label: string): TimeRange => ({ from, to, label });
  let m: RegExpMatchArray | null;

  if ((m = t.match(/\b(day before yesterday|uleeile)\b/))) return range(today - 2 * DAY, today - DAY, m[0]);
  if ((m = t.match(/\b(yesterday|eile|eilne|eilse\w*)\b/))) return range(today - DAY, today, m[0]);
  if ((m = t.match(/\b(today|earlier today|this morning|tana|tanane|tana hommikul)\b/))) return range(today, now + 1, m[0]);
  if ((m = t.match(/\b(last night|eile ohtul)\b/))) return range(today - DAY / 2, today + DAY / 4, m[0]);
  if ((m = t.match(/\b(this week|sel nadalal|selle nadala\w*)\b/))) return range(startOfWeek(now), now + 1, m[0]);
  if ((m = t.match(/\b(last week|previous week|eelmi\w* nadala\w*|moodunud nadala\w*)\b/))) {
    const thisWeek = startOfWeek(now);
    return range(thisWeek - 7 * DAY, thisWeek, m[0]);
  }
  if ((m = t.match(/\b(this month|sel kuul|selle kuu\w*)\b/))) {
    const d = new Date(today);
    d.setDate(1);
    return range(d.getTime(), now + 1, m[0]);
  }
  if ((m = t.match(/\b(last month|previous month|eelmi\w* kuu\w*|moodunud kuu\w*)\b/))) {
    const end = new Date(today);
    end.setDate(1);
    const start = new Date(end);
    start.setMonth(start.getMonth() - 1);
    return range(start.getTime(), end.getTime(), m[0]);
  }
  if ((m = t.match(/\b(last year|eelmi\w* aasta\w*|moodunud aasta\w*)\b/))) {
    const end = new Date(today);
    end.setMonth(0, 1);
    const start = new Date(end);
    start.setFullYear(start.getFullYear() - 1);
    return range(start.getTime(), end.getTime(), m[0]);
  }
  if ((m = t.match(/\b(\d{1,3}|one|two|three|four|five|six|seven|an?|couple of|few|uks|kaks|kolm|neli|viis|kuus|seitse|paar|moni) (days?|weeks?|months?|paeva|paev|nadalat?|kuud?) (ago|tagasi)\b/))) {
    const raw = (m[1] ?? '').replace(' of', '');
    const n = /^\d+$/.test(raw) ? Number(raw) : (NUMBER_WORDS[raw] ?? 1);
    const unit = m[2] ?? '';
    const days = /^(week|nadal)/.test(unit) ? 7 : /^(month|kuu)/.test(unit) ? 30 : 1;
    const centre = today - n * days * DAY;
    // "three weeks ago" is not exact: allow half a unit either side.
    const slack = Math.max(Math.round((days * DAY) / 2), DAY);
    return range(centre - slack, centre + slack + DAY, m[0]);
  }
  return undefined;
}

/**
 * How a request relates to stored knowledge.
 *
 * `trivial` is the router's verdict that the message is a greeting or small
 * talk; such a message never triggers a search.
 */
export function analyzeRecallIntent(text: string, options: { now: number; trivial?: boolean }): RecallIntent {
  const timeRange = parseTimeReference(text, options.now);
  const refersBack = REFERS_BACK_RE.test(text);
  const wantsHistory = HISTORY_RE.test(text);
  const preferRecent = RECENT_RE.test(text);
  const possessive = POSSESSIVE_RE.test(text);
  const topic = TOPIC_PATTERNS.find(([name, re]) => re.test(text) && (name !== 'tasks' || possessive || refersBack || /project|projekt/i.test(text)))?.[0];
  const referencedTypes = TYPE_PATTERNS.filter(([, re]) => re.test(text)).map(([type]) => type);
  // "Continue where we left off": whatever was being worked on last is meant, though nothing is named.
  const resumes = RESUME_RE.test(text);
  // "my website", "the project", "continue with the app": a project is meant but not named.
  const impliesProject = resumes || (referencedTypes.length > 0 && (possessive || refersBack || /\b(the|this|that)\b|(?<![\p{L}])(see|selle|seda|selles)(?![\p{L}])/iu.test(text)));

  const words = tokenizeWords(text).length;
  let need: RecallNeed;
  if (refersBack || timeRange || topic || wantsHistory || (possessive && words >= 2) || preferRecent) need = 'broad';
  else if (options.trivial || words < 2) need = 'standing';
  else need = 'targeted';

  return {
    need,
    wantsHistory,
    refersBack,
    impliesProject,
    referencedTypes,
    ...(topic ? { topic } : {}),
    ...(timeRange ? { timeRange } : {}),
    preferRecent,
  };
}
