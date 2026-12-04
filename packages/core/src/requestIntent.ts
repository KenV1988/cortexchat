/**
 * What a request is asking for and how much machinery it deserves.
 *
 * Pure and synchronous, like the routing classifier: it looks at the text of
 * one message, calls no model and reads no state. Its answer decides whether
 * a request is answered directly or offered as an agent task; it never
 * grants anything — permissions are decided by the permission engine.
 *
 * Estonian and English (and a mix of both) are covered by the same rules.
 */
import { uw } from './unicodeWord.js';

export const REQUEST_INTENTS = [
  'conversation',
  'factual',
  'reasoning',
  'math',
  'coding',
  'file_inspection',
  'file_modification',
  'repository',
  'project_continuation',
  'research',
  'multi_step',
  'memory',
  'external_action',
] as const;
export type RequestIntent = (typeof REQUEST_INTENTS)[number];

export interface RequestAssessment {
  intent: RequestIntent;
  complexity: 'simple' | 'moderate' | 'complex';
  needs: {
    /** Stored memory is likely to matter. */
    memory: boolean;
    /** Cannot be done by text alone: files, commands, calculation. */
    tools: boolean;
    planning: boolean;
    /** The result can and should be checked by something other than the model's word. */
    verification: boolean;
    /** Something the user must approve is likely (writing, running, publishing). */
    permission: boolean;
    strongerModel: boolean;
    multipleSteps: boolean;
  };
  /** True when this should be offered as an agent task instead of a direct reply. */
  agent: boolean;
  /** The rules that fired, for the decision summary shown to the user. */
  signals: string[];
}

function fold(text: string): string {
  return text.toLowerCase().normalize('NFKC');
}

const PATH_RE = uw(/(?:^|[\s"'`(])(?:\.{0,2}[\\/])?[\w.-]+(?:[\\/][\w.-]+)+|\b[\w-]+\.(?:ts|tsx|js|jsx|mjs|cjs|py|rs|go|java|cs|cpp|c|h|rb|php|sql|json|ya?ml|toml|md|txt|csv|html|css|sh|ps1|bat)\b/i);
const FILE_NOUN = uw(/\b(?:files?|folders?|director(?:y|ies)|fail\w*|kaust\w*|kataloog\w*|functions?|funktsioon\w*|class(?:es)?|klass\w*|modules?|moodul\w*|tests?|test\w*|code|kood\w*|bugs?|vea|viga|vead|defects?|scripts?|skript\w*|config\w*|readme)\b/i);

/** Things that already exist on disk, as opposed to code the user wants written from nothing. */
const STORED_NOUN = uw(/\b(?:files?|folders?|director(?:y|ies)|fail\w*|kaust\w*|kataloog\w*|tests?|testi\w*|bugs?|vea|viga|vead|defects?|config\w*|readme|repo\w*|project|projekt\w*)\b/i);

const RULES: Array<{ intent: RequestIntent; signal: string; test: (t: string) => boolean }> = [
  {
    intent: 'memory',
    signal: 'memory management wording',
    test: (t) => uw(/\b(?:remember (?:that|this)|forget (?:that|this|about|what)|what do you (?:know|remember) about me|don'?t remember|jäta meelde|pea meeles|unusta|mida sa (?:minust|minu kohta) (?:tead|mäletad)|ära (?:jäta meelde|mäleta))/).test(t),
  },
  {
    intent: 'external_action',
    signal: 'asks for an action with effects outside this computer',
    test: (t) => uw(/\b(?:git push|push (?:it|this|the|to)|deploy\w*|publish\w*|release (?:it|this|the|a)|send (?:an? )?(?:e-?mail|message)|upload\w*|post (?:it|this) (?:to|on)|purchase|buy|lükka (?:üles|serverisse)|avalda\w*|saada (?:e-?kiri|meil|sõnum)|laadi üles|osta|juuruta\w*)\b/).test(t),
  },
  {
    intent: 'file_modification',
    signal: 'asks to change files or code',
    test: (t) =>
      uw(/\b(?:edit|change|modify|fix|rename|delete|remove|create|write|add|refactor|patch|update|replace|move|muuda|paranda|kustuta|eemalda|loo|lisa|kirjuta|refaktoor\w*|uuenda|asenda|teisalda|nimeta ümber)\b/).test(t) && (STORED_NOUN.test(t) || PATH_RE.test(t)) && !uw(/\b(?:how (?:do|can|would) (?:i|you)|kuidas (?:ma |saab |saaks ))/).test(t),
  },
  {
    intent: 'repository',
    signal: 'refers to a repository or its history',
    test: (t) => uw(/\b(?:repo(?:sitory)?|repositoorium\w*|git|commit\w*|branch\w*|haru\w*|codebase|koodibaas\w*|diff|pull request|staged)\b/).test(t),
  },
  {
    intent: 'file_inspection',
    signal: 'asks to look at files',
    test: (t) => uw(/\b(?:read|open|show|list|look at|inspect|check|find|search|loe|ava|näita|vaata|loetle|kontrolli|leia|otsi)\b/).test(t) && (FILE_NOUN.test(t) || PATH_RE.test(t)),
  },
  {
    intent: 'project_continuation',
    signal: 'refers to earlier work',
    test: (t) => uw(/\b(?:continue|carry on|resume|pick up where|where (?:did|were) we|last time|jätka\w*|kus me pooleli|pooleli jäi|eelmi(?:ne|sel) kor\w+|viimati)\b/).test(t),
  },
  {
    intent: 'research',
    signal: 'asks for an investigation across sources',
    test: (t) => uw(/\b(?:research|investigate|look into|compare (?:the )?sources|literature|uuri\w*|uurimus\w*|võrdle allika\w*|otsi infot)\b/).test(t),
  },
  {
    intent: 'math',
    signal: 'a calculation',
    test: (t) => /\d\s*[-+*/×÷^%]\s*\d/.test(t) || uw(/\b(?:calculate|compute|how much is|percent(?:age)?|average|mean|median|convert|arvuta\w*|palju on|protsen\w*|keskmi\w*|mediaan\w*|teisenda\w*)\b/).test(t),
  },
  {
    intent: 'coding',
    signal: 'asks for code',
    test: (t) => /```/.test(t) || uw(/\b(?:implement\w*|function|script|regex|algorithm|typescript|javascript|python|sql|api endpoint|unit test|funktsioon\w*|skript\w*|algoritm\w*|programmeeri\w*|koodi\w*)\b/).test(t),
  },
  {
    intent: 'reasoning',
    signal: 'asks for analysis or a judgement',
    test: (t) => uw(/\b(?:why|explain|compare|analy[sz]e|trade-?offs?|pros and cons|design|architecture|strategy|evaluate|miks|selgita\w*|võrdle\w*|analüüsi\w*|plussid ja miinused|arhitektuur\w*|strateegia\w*|hinda)\b/).test(t),
  },
  {
    intent: 'factual',
    signal: 'a question',
    test: (t) => /\?/.test(t) || uw(/^(?:what|who|when|where|which|how|is|are|does|do|can|mis|kes|millal|kus|milline|kuidas|kas|mitu|palju)\b/).test(t.trim()),
  },
];

const STEP_CONNECTORS = uw(/\b(?:and then|then|after that|afterwards|once (?:that|it)|finally|first\b[\s\S]{0,200}\b(?:then|next)|seejärel|ja siis|pärast seda|lõpuks|kõigepealt|esmalt|esiteks)\b/);
const ACTION_VERBS = uw(/\b(?:read|find|fix|run|test|write|create|edit|change|commit|check|list|search|update|delete|rename|install|build|loe|leia|paranda|käivita|testi|kirjuta|loo|muuda|kontrolli|loetle|otsi|uuenda|kustuta|ehita)\b/g);

/** Assesses one user message. Deterministic: the same text always gives the same answer. */
export function assessRequest(text: string): RequestAssessment {
  const t = fold(text);
  const signals: string[] = [];
  let intent: RequestIntent = 'conversation';
  for (const rule of RULES) {
    if (rule.test(t)) {
      intent = rule.intent;
      signals.push(rule.signal);
      break;
    }
  }

  const numbered = (t.match(/(?:^|\n)\s*(?:\d+[.)]|[-*•])\s+\S/g) ?? []).length;
  const verbs = new Set(t.match(ACTION_VERBS) ?? []).size;
  const multipleSteps = STEP_CONNECTORS.test(t) || numbered >= 3 || verbs >= 3;
  if (multipleSteps) signals.push('several steps are named');

  const toolIntents: RequestIntent[] = ['file_inspection', 'file_modification', 'repository', 'external_action'];
  const tools = toolIntents.includes(intent) || intent === 'math';
  if (intent === 'conversation' && multipleSteps && verbs >= 2) intent = 'multi_step';
  if (intent === 'coding' && multipleSteps) signals.push('code with several steps');

  const words = t.split(/\s+/).filter(Boolean).length;
  const long = words > 120;
  if (long) signals.push('a long request');

  let complexity: RequestAssessment['complexity'] = 'simple';
  if (toolIntents.includes(intent) || intent === 'multi_step' || intent === 'research' || intent === 'coding' || intent === 'reasoning' || intent === 'project_continuation') complexity = 'moderate';
  if ((multipleSteps && (toolIntents.includes(intent) || intent === 'multi_step' || intent === 'coding' || intent === 'research')) || (long && complexity === 'moderate')) complexity = 'complex';
  if (intent === 'file_modification' && complexity === 'simple') complexity = 'moderate';

  const personal = uw(/\b(?:my|mine|our|i (?:said|told|prefer)|minu|meie|mu|ma (?:ütlesin|eelistan))\b/).test(t);
  const agent = (toolIntents.includes(intent) || intent === 'multi_step' || (intent === 'coding' && multipleSteps && (FILE_NOUN.test(t) || PATH_RE.test(t)))) && intent !== 'memory';

  return {
    intent,
    complexity,
    needs: {
      memory: intent === 'memory' || intent === 'project_continuation' || personal,
      tools: tools || agent,
      planning: complexity === 'complex',
      verification: intent === 'file_modification' || intent === 'coding' || intent === 'math' || intent === 'repository' || intent === 'external_action',
      permission: intent === 'file_modification' || intent === 'external_action',
      strongerModel: complexity === 'complex' || intent === 'reasoning' || (intent === 'coding' && complexity !== 'simple'),
      multipleSteps,
    },
    agent,
    signals,
  };
}
