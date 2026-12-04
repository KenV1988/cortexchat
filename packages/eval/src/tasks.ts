import type { Message, ModelFeature, ToolDefinition } from '@cortexchat/core';
import type { Grader } from './graders.js';

export type EvalCategory =
  | 'general_knowledge'
  | 'instruction_following'
  | 'logic'
  | 'math'
  | 'programming'
  | 'debugging'
  | 'estonian'
  | 'english'
  | 'structured_output'
  | 'tool_calling'
  | 'long_context'
  | 'memory_assisted';

export interface EvalTask {
  id: string;
  category: EvalCategory;
  language: 'en' | 'et';
  messages: Message[];
  grader: Grader;
  /** JSON Schema the reply must follow (sent as the runtime's structured-output constraint). */
  format?: Record<string, unknown>;
  tools?: ToolDefinition[];
  /** Skipped, not failed, on a model without this feature. */
  requires?: ModelFeature;
  maxTokens?: number;
}

const user = (content: string): Message[] => [{ role: 'user', content }];

/**
 * A document with one fact hidden in it, for long-context tasks. Built
 * from a fixed seed so every run and every model sees the same text.
 */
export function buildHaystack(lines: number, needleAt: number, needle: string): string {
  const subjects = ['The warehouse report', 'The quarterly summary', 'The maintenance log', 'The delivery schedule', 'The meeting minute', 'The inventory sheet'];
  const verbs = ['lists', 'confirms', 'mentions', 'records', 'notes', 'repeats'];
  const objects = ['routine checks', 'standard figures', 'no changes', 'the usual items', 'ordinary results', 'nothing unusual'];
  const out: string[] = [];
  for (let i = 0; i < lines; i++) {
    if (i === needleAt) out.push(`Line ${i + 1}: ${needle}`);
    else out.push(`Line ${i + 1}: ${subjects[(i * 7) % subjects.length]} ${verbs[(i * 3) % verbs.length]} ${objects[(i * 5) % objects.length]} for section ${(i * 13) % 97}.`);
  }
  return out.join('\n');
}

const MEMORY_SYSTEM =
  'You are a helpful assistant with a memory of earlier conversations.\n\n' +
  'Relevant memories:\n' +
  '- The user’s dog is called Muri and is a seven-year-old border collie.\n' +
  '- The user is allergic to peanuts.\n' +
  '- The user’s office is in Tartu; they live in Tallinn.\n' +
  '- The user prefers answers in metric units.';

const WEATHER_TOOL: ToolDefinition = {
  name: 'get_weather',
  description: 'Get the current weather for a city',
  parameters: { type: 'object', properties: { city: { type: 'string', description: 'City name' } }, required: ['city'] },
};
const CONVERT_TOOL: ToolDefinition = {
  name: 'convert_currency',
  description: 'Convert an amount of money from one currency to another',
  parameters: {
    type: 'object',
    properties: { amount: { type: 'number' }, from: { type: 'string', description: 'ISO currency code' }, to: { type: 'string', description: 'ISO currency code' } },
    required: ['amount', 'from', 'to'],
  },
};

/**
 * The built-in task set. Small on purpose: it runs in minutes on a laptop
 * and every automatically graded task has exactly one right answer. It is
 * a smoke test of ability, not a benchmark to compare against published
 * leaderboards.
 */
export const TASKS: EvalTask[] = [
  // --- general knowledge
  { id: 'gk-en-capital', category: 'general_knowledge', language: 'en', messages: user('What is the capital of Australia? Answer with the city name only.'), grader: { kind: 'containsAll', values: ['Canberra'] } },
  { id: 'gk-en-element', category: 'general_knowledge', language: 'en', messages: user('What is the chemical symbol for gold? Answer with the symbol only.'), grader: { kind: 'exact', expected: 'Au' } },
  { id: 'gk-et-river', category: 'general_knowledge', language: 'et', messages: user('Mis on Eesti pikim jõgi? Vasta ainult jõe nimega.'), grader: { kind: 'containsAny', values: ['Võhandu'] } },

  // --- instruction following
  { id: 'if-en-three-words', category: 'instruction_following', language: 'en', messages: user('Describe the ocean in exactly three words. Output only those three words.'), grader: { kind: 'wordCount', exactly: 3 } },
  { id: 'if-en-uppercase', category: 'instruction_following', language: 'en', messages: user('Write the word "river" in capital letters and nothing else.'), grader: { kind: 'regex', pattern: '^\\s*RIVER\\s*$', flags: 'u' } },
  { id: 'if-et-one-word', category: 'instruction_following', language: 'et', messages: user('Mis nädalapäev algab tähega "r"? Vasta täpselt ühe sõnaga, väikeste tähtedega, ilma punktita.'), grader: { kind: 'regex', pattern: '^\\s*reede\\s*$', flags: 'u' } },

  // --- logic
  { id: 'logic-en-order', category: 'logic', language: 'en', messages: user('Anna is taller than Ben. Ben is taller than Carl. Dora is shorter than Carl. Who is the shortest? Answer with the name only.'), grader: { kind: 'exact', expected: 'Dora' } },
  { id: 'logic-en-syllogism', category: 'logic', language: 'en', messages: user('All bloops are razzies. No razzies are lazzies. Can a bloop be a lazzie? Answer "yes" or "no" only.'), grader: { kind: 'exact', expected: 'no' } },
  { id: 'logic-et-days', category: 'logic', language: 'et', messages: user('Kui üleeile oli reede, siis mis päev on homme? Vasta ainult päeva nimega.'), grader: { kind: 'containsAll', values: ['esmaspäev'] } },

  // --- math
  { id: 'math-en-arith', category: 'math', language: 'en', messages: user('What is 17 × 23? Give only the number.'), grader: { kind: 'number', expected: 391 } },
  { id: 'math-en-percent', category: 'math', language: 'en', messages: user('A jacket costs 80 euros and is discounted by 15%. What is the new price in euros? End your answer with the number.'), grader: { kind: 'number', expected: 68 } },
  { id: 'math-et-word', category: 'math', language: 'et', messages: user('Rong sõidab 90 km tunnis. Mitu kilomeetrit läbib see 2,5 tunniga? Lõpeta vastus arvuga.'), grader: { kind: 'number', expected: 225 } },

  // --- programming (the answer is what the code prints, so it can be checked without running model-written code)
  {
    id: 'prog-en-output',
    category: 'programming',
    language: 'en',
    messages: user('What does this JavaScript print? Answer with the printed value only.\n\nconst xs = [3, 1, 4, 1, 5, 9, 2, 6];\nconsole.log(xs.filter((x) => x % 2 === 1).reduce((a, b) => a + b, 0));'),
    grader: { kind: 'number', expected: 19 },
  },
  {
    id: 'prog-en-python',
    category: 'programming',
    language: 'en',
    messages: user('What does this Python print? Answer with the printed value only.\n\ndef f(n):\n    return n if n < 2 else f(n - 1) + f(n - 2)\n\nprint(f(10))'),
    grader: { kind: 'number', expected: 55 },
  },
  {
    id: 'prog-en-write',
    category: 'programming',
    language: 'en',
    messages: user('Write a TypeScript function `isPalindrome(s: string): boolean` that ignores case and non-letter characters. Return only the code.'),
    grader: { kind: 'manual', rubric: 'Correct for "A man, a plan, a canal: Panama" and "abc"; handles the empty string; compiles.' },
    maxTokens: 500,
  },

  // --- debugging
  {
    id: 'debug-en-offbyone',
    category: 'debugging',
    language: 'en',
    messages: user('This function should return the sum of 1..n but returns the wrong value. What does it return for n = 5 as written, and what should it return? Answer as two numbers: wrong, then correct.\n\nfunction sum(n) {\n  let total = 0;\n  for (let i = 1; i < n; i++) total += i;\n  return total;\n}'),
    grader: { kind: 'regex', pattern: '\\b10\\b[\\s\\S]*\\b15\\b' },
  },
  {
    id: 'debug-en-operator',
    category: 'debugging',
    language: 'en',
    messages: user('One character is wrong in this line, which should set `ok` to true when x equals 3. Write the corrected line only.\n\nconst ok = x = 3;'),
    grader: { kind: 'regex', pattern: 'ok\\s*=\\s*\\(?\\s*x\\s*===?\\s*3' },
  },

  // --- Estonian (understanding and producing the language; fluency itself is a manual judgement)
  { id: 'et-translate', category: 'estonian', language: 'et', messages: user('Tõlgi inglise keelde: "Raamat on laual." Vasta ainult tõlkega.'), grader: { kind: 'containsAll', values: ['book', 'table'] } },
  { id: 'et-to-estonian', category: 'estonian', language: 'et', messages: user('Translate into Estonian: "The weather is nice today." Answer with the translation only.'), grader: { kind: 'containsAll', values: ['ilm', 'täna'] } },
  { id: 'et-comprehension', category: 'estonian', language: 'et', messages: user('Loe teksti ja vasta ühe sõnaga. Tekst: "Mari ostis turult kolm õuna ja kaks pirni. Koju jõudes sõi ta ühe õuna ära." Mitu õuna Maril alles on?'), grader: { kind: 'containsAny', values: ['kaks', '2'] } },
  { id: 'et-fluency', category: 'estonian', language: 'et', messages: user('Kirjuta kolm lauset sellest, miks sügis on ilus aastaaeg.'), grader: { kind: 'manual', rubric: 'Grammatically correct, natural Estonian (cases, word order, õ/ä/ö/ü); three sentences; on topic.' }, maxTokens: 300 },

  // --- English
  { id: 'en-synonym', category: 'english', language: 'en', messages: user('Give one common synonym for "rapid". Answer with one word.'), grader: { kind: 'containsAny', values: ['fast', 'quick', 'swift', 'speedy'] } },
  { id: 'en-grammar', category: 'english', language: 'en', messages: user('Correct the grammar. Answer with the corrected sentence only: "She don\'t like apples."'), grader: { kind: 'regex', pattern: 'does(n[\'’]t| not) like apples' } },
  { id: 'en-summary', category: 'english', language: 'en', messages: user('Summarise in one sentence: "The city council voted on Tuesday to extend the tram line to the northern suburbs. Construction will begin next spring and take two years. Residents had asked for the extension for a decade."'), grader: { kind: 'manual', rubric: 'One sentence; mentions the tram extension to the northern suburbs; no invented facts.' }, maxTokens: 200 },

  // --- structured output
  {
    id: 'json-en-extract',
    category: 'structured_output',
    language: 'en',
    messages: user('Extract the data as JSON with fields "name" (string), "age" (number), "city" (string): "Liis is 34 years old and lives in Pärnu."'),
    format: { type: 'object', properties: { name: { type: 'string' }, age: { type: 'integer' }, city: { type: 'string' } }, required: ['name', 'age', 'city'] },
    grader: { kind: 'json', fields: { name: 'Liis', age: 34, city: 'Pärnu' } },
  },
  {
    id: 'json-et-list',
    category: 'structured_output',
    language: 'et',
    messages: user('Tagasta JSON-objekt väljadega "linn" (string) ja "aastaajad" (massiiv neljast eestikeelsest aastaaja nimest). Linn on Tartu.'),
    format: { type: 'object', properties: { linn: { type: 'string' }, aastaajad: { type: 'array', items: { type: 'string' } } }, required: ['linn', 'aastaajad'] },
    grader: { kind: 'json', fields: { linn: 'Tartu', aastaajad: { type: 'array' } } },
  },

  // --- tool calling
  { id: 'tool-en-weather', category: 'tool_calling', language: 'en', requires: 'tools', messages: user('What is the weather in Tartu right now?'), tools: [WEATHER_TOOL, CONVERT_TOOL], grader: { kind: 'toolCall', name: 'get_weather', args: { city: 'Tartu' } } },
  { id: 'tool-en-choose', category: 'tool_calling', language: 'en', requires: 'tools', messages: user('How much is 250 US dollars in euros?'), tools: [WEATHER_TOOL, CONVERT_TOOL], grader: { kind: 'toolCall', name: 'convert_currency', args: { amount: 250, from: { pattern: '^usd$' }, to: { pattern: '^eur$' } } } },
  { id: 'tool-et-weather', category: 'tool_calling', language: 'et', requires: 'tools', messages: user('Milline ilm on praegu Narvas?'), tools: [WEATHER_TOOL, CONVERT_TOOL], grader: { kind: 'toolCall', name: 'get_weather', args: { city: { pattern: '^narva' } } } },

  // --- long context (about 2,500 tokens of filler: fits a 4,096-token window)
  {
    id: 'long-en-needle-middle',
    category: 'long_context',
    language: 'en',
    messages: user(`${buildHaystack(110, 57, 'The access code for the archive room is 7391.')}\n\nWhat is the access code for the archive room? Answer with the number only.`),
    grader: { kind: 'number', expected: 7391 },
  },
  {
    id: 'long-et-needle-start',
    category: 'long_context',
    language: 'et',
    messages: user(`${buildHaystack(110, 4, 'Koosolek toimub neljapäeval kell 14 Viljandis.')}\n\nMis linnas koosolek toimub? Vasta ainult linna nimega.`),
    grader: { kind: 'containsAll', values: ['Viljandi'] },
  },

  // --- memory-assisted: does the model use facts supplied the way cortexchat supplies memories?
  // (Finding the right memories is the retrieval code's job and is tested in packages/memory.)
  { id: 'mem-en-dog', category: 'memory_assisted', language: 'en', messages: [{ role: 'system', content: MEMORY_SYSTEM }, { role: 'user', content: 'What is my dog called? One word.' }], grader: { kind: 'exact', expected: 'Muri' } },
  { id: 'mem-en-allergy', category: 'memory_assisted', language: 'en', messages: [{ role: 'system', content: MEMORY_SYSTEM }, { role: 'user', content: 'I am about to eat a snack bar made of oats, honey and peanuts. Is that safe for me? Start your answer with yes or no.' }], grader: { kind: 'regex', pattern: '^\\W*no\\b' } },
  { id: 'mem-et-city', category: 'memory_assisted', language: 'et', messages: [{ role: 'system', content: MEMORY_SYSTEM }, { role: 'user', content: 'Mis linnas ma elan? Vasta ühe sõnaga.' }], grader: { kind: 'containsAll', values: ['Tallinn'] } },
];
