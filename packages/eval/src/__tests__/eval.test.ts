import type { ChatParams, StreamChunk } from '@cortexchat/core';
import { describe, expect, it } from 'vitest';
import { extractJson, extractNumbers, grade } from '../graders.js';
import { formatSummary, summarize } from '../report.js';
import { assertIndependentJudge, runEvaluation, type ChatFn } from '../runner.js';
import { TASKS, buildHaystack, type EvalTask } from '../tasks.js';

describe('graders', () => {
  it('reads the final number as the answer, in English and Estonian number formats', () => {
    expect(extractNumbers('17 × 23 = 391')).toEqual([17, 23, 391]);
    expect(extractNumbers('Vastus on 2,5 tundi ehk 1 234 km')).toEqual([2.5, 1234]);
    expect(extractNumbers('about 1,370,000 people')).toEqual([1370000]);
    expect(grade({ kind: 'number', expected: 68 }, 'The price is 80 − 12 = 68 euros.').passed).toBe(true);
    expect(grade({ kind: 'number', expected: 68 }, 'It costs 12 euros less.').passed).toBe(false);
    expect(grade({ kind: 'number', expected: 68 }, 'no idea').passed).toBe(false);
    expect(grade({ kind: 'number', expected: 3.14, tolerance: 0.01 }, 'pi ≈ 3.1416').passed).toBe(true);
  });

  it('ignores inline reasoning and matches Estonian letters regardless of case', () => {
    expect(grade({ kind: 'containsAll', values: ['VÕHANDU'] }, '<think>Pärnu? no…</think>Võhandu jõgi').passed).toBe(true);
    expect(grade({ kind: 'containsAll', values: ['Pärnu'] }, '<think>Pärnu?</think>Võhandu').passed).toBe(false);
    expect(grade({ kind: 'exact', expected: 'Dora' }, ' "Dora." ').passed).toBe(true);
    expect(grade({ kind: 'exact', expected: 'no' }, 'No, a bloop cannot').passed).toBe(false);
  });

  it('checks structured output by parsing it, including fenced JSON', () => {
    const grader = { kind: 'json', fields: { name: 'Liis', age: 34, tags: { type: 'array' } } } as const;
    expect(grade(grader, '```json\n{"name":"liis","age":34,"tags":[]}\n```').passed).toBe(true);
    expect(grade(grader, '{"name":"Liis","age":"34","tags":[]}')).toMatchObject({ passed: false });
    expect(grade(grader, '{"name":"Liis","age":34}').detail).toMatch(/tags/);
    expect(grade(grader, 'Liis is 34').passed).toBe(false);
    expect(extractJson('Here you go: {"a":1} hope it helps')).toEqual({ a: 1 });
  });

  it('checks tool calls by name and arguments', () => {
    const grader = { kind: 'toolCall', name: 'convert_currency', args: { amount: 250, from: { pattern: '^usd$' } } } as const;
    expect(grade(grader, '', [{ name: 'convert_currency', arguments: { amount: 250, from: 'USD', to: 'EUR' } }]).passed).toBe(true);
    expect(grade(grader, '', [{ name: 'convert_currency', arguments: { amount: 25, from: 'USD' } }]).passed).toBe(false);
    expect(grade(grader, '', [{ name: 'get_weather', arguments: {} }]).detail).toMatch(/instead of/);
    expect(grade(grader, 'It is about 230 euros.').detail).toBe('no tool call was made');
  });

  it('never scores a subjective task', () => {
    expect(grade({ kind: 'manual', rubric: 'natural Estonian' }, 'whatever').passed).toBeNull();
  });
});

describe('task set', () => {
  it('covers every category in the plan, in both languages', () => {
    const categories = new Set(TASKS.map((t) => t.category));
    for (const c of ['general_knowledge', 'instruction_following', 'logic', 'math', 'programming', 'debugging', 'estonian', 'english', 'structured_output', 'tool_calling', 'long_context', 'memory_assisted']) {
      expect(categories.has(c as never), c).toBe(true);
    }
    expect(TASKS.filter((t) => t.language === 'et').length).toBeGreaterThanOrEqual(10);
    expect(new Set(TASKS.map((t) => t.id)).size).toBe(TASKS.length);
  });

  it('builds the same long document every time, with the fact where it was put', () => {
    const a = buildHaystack(50, 20, 'The code is 42.');
    expect(a).toBe(buildHaystack(50, 20, 'The code is 42.'));
    expect(a.split('\n')[20]).toBe('Line 21: The code is 42.');
    expect(a.split('\n')).toHaveLength(50);
  });

  it('every automatically graded task accepts its own reference answer and rejects an empty one', () => {
    const reference: Record<string, string> = {
      'gk-en-capital': 'Canberra', 'gk-en-element': 'Au', 'gk-et-river': 'Võhandu',
      'if-en-three-words': 'vast blue deep', 'if-en-uppercase': 'RIVER', 'if-et-one-word': 'reede',
      'logic-en-order': 'Dora', 'logic-en-syllogism': 'No', 'logic-et-days': 'Esmaspäev',
      'math-en-arith': '391', 'math-en-percent': '68', 'math-et-word': '225',
      'prog-en-output': '19', 'prog-en-python': '55',
      'debug-en-offbyone': '10, 15', 'debug-en-operator': 'const ok = x === 3;',
      'et-translate': 'The book is on the table.', 'et-to-estonian': 'Ilm on täna ilus.', 'et-comprehension': 'Kaks',
      'en-synonym': 'fast', 'en-grammar': 'She doesn’t like apples.',
      'json-en-extract': '{"name":"Liis","age":34,"city":"Pärnu"}', 'json-et-list': '{"linn":"Tartu","aastaajad":["kevad","suvi","sügis","talv"]}',
      'long-en-needle-middle': '7391', 'long-et-needle-start': 'Viljandis',
      'mem-en-dog': 'Muri', 'mem-en-allergy': 'No — it contains peanuts.', 'mem-et-city': 'Tallinnas',
    };
    const calls: Record<string, { name: string; arguments: Record<string, unknown> }> = {
      'tool-en-weather': { name: 'get_weather', arguments: { city: 'Tartu' } },
      'tool-en-choose': { name: 'convert_currency', arguments: { amount: 250, from: 'USD', to: 'EUR' } },
      'tool-et-weather': { name: 'get_weather', arguments: { city: 'Narva' } },
    };
    for (const task of TASKS) {
      if (task.grader.kind === 'manual') continue;
      const call = calls[task.id];
      const answer = reference[task.id];
      expect(call !== undefined || answer !== undefined, `no reference for ${task.id}`).toBe(true);
      expect(grade(task.grader, answer ?? '', call ? [call] : []).passed, `${task.id} should accept its reference answer`).toBe(true);
      expect(grade(task.grader, '', []).passed, `${task.id} should reject an empty reply`).toBe(false);
    }
  });
});

function scripted(reply: (params: ChatParams) => Partial<StreamChunk> & { text?: string; fail?: string }): { chat: ChatFn; calls: ChatParams[] } {
  const calls: ChatParams[] = [];
  async function* chat(params: ChatParams): AsyncIterable<StreamChunk> {
    calls.push(params);
    const r = reply(params);
    if (r.fail) throw new Error(r.fail);
    if (r.text) yield { delta: r.text, done: false };
    yield { delta: '', done: true, finishReason: r.finishReason ?? 'stop', usage: { promptTokens: 1000, completionTokens: 20 }, timing: { evalMs: 1000, loadMs: 1500 }, ...(r.toolCalls ? { toolCalls: r.toolCalls } : {}) };
  }
  return { chat, calls };
}

const task = (over: Partial<EvalTask> & Pick<EvalTask, 'id' | 'grader'>): EvalTask => ({ category: 'math', language: 'en', messages: [{ role: 'user', content: 'q' }], ...over });

describe('runner', () => {
  const tasks: EvalTask[] = [
    task({ id: 'right', grader: { kind: 'number', expected: 4 } }),
    task({ id: 'wrong', grader: { kind: 'number', expected: 5 }, language: 'et' }),
    task({ id: 'needs-tools', category: 'tool_calling', grader: { kind: 'toolCall', name: 'x', args: {} }, requires: 'tools' }),
    task({ id: 'taste', category: 'english', grader: { kind: 'manual', rubric: 'reads well' } }),
    task({ id: 'boom', grader: { kind: 'number', expected: 1 } }),
    task({ id: 'cut', grader: { kind: 'number', expected: 4 } }),
  ];
  const model = scripted((p) => {
    const id = tasks.find((t) => t.messages === p.messages)?.id;
    if (id === 'boom') return { fail: 'model runner has unexpectedly stopped' };
    if (id === 'cut') return { text: '4', finishReason: 'length' };
    return { text: 'the answer is 4' };
  });

  it('grades, skips, records failures and measures — one task at a time, at temperature 0, inside the context window', async () => {
    let now = 0;
    const results = await runEvaluation({ model: 'm', tasks, chat: model.chat, features: [], contextWindow: 4096, now: () => (now += 100) });
    expect(results.map((r) => [r.id, r.status, r.passed])).toEqual([
      ['right', 'graded', true],
      ['wrong', 'graded', false],
      ['needs-tools', 'skipped', null],
      ['taste', 'manual', null],
      ['boom', 'error', false],
      ['cut', 'graded', true],
    ]);
    expect(model.calls).toHaveLength(5); // the skipped task never reached the model
    expect(model.calls.every((c) => c.options?.temperature === 0 && c.options?.contextWindow === 4096)).toBe(true);
    expect(results[0]).toMatchObject({ tokensPerSecond: 20, promptTokens: 1000, contextUtilization: 0.244, loadMs: 1500, completed: true });
    expect(results[5]!.completed).toBe(false);

    const summary = summarize(results);
    // 'boom' is a failed call: it counts against accuracy rather than vanishing.
    expect(summary).toMatchObject({ graded: 4, passed: 2, accuracy: 0.5, manual: 1, skipped: 1, errors: 1, completionRate: 0.6, medianTokensPerSecond: 20, meanJudgeScore: null });
    expect(summary.byLanguage.et).toEqual({ graded: 1, passed: 0, accuracy: 0 });
    expect(summary.byCategory.english).toMatchObject({ graded: 0, accuracy: null, manual: 1 });
    const text = formatSummary('m', summary);
    expect(text).toMatch(/2\/4 \(50%\)/);
    expect(text).toMatch(/need a person to judge/);
    expect(text).toMatch(/not a comparison with ChatGPT, Claude/);
  });

  it('turns thinking off for the measurement on models that think', async () => {
    const m = scripted(() => ({ text: '4' }));
    await runEvaluation({ model: 'm', tasks: [tasks[0]!], chat: m.chat, features: ['thinking'], contextWindow: 4096 });
    expect(m.calls[0]!.options?.think).toBe(false);
  });

  it('refuses to let a model judge itself', async () => {
    expect(() => assertIndependentJudge('qwen3.5:4b', 'QWEN3.5:4b')).toThrow(/different model/);
    expect(() => assertIndependentJudge('gemma4', 'gemma4:latest')).toThrow();
    expect(() => assertIndependentJudge('qwen3.5:4b', 'gemma4:12b')).not.toThrow();
    const m = scripted(() => ({ text: '4' }));
    await expect(runEvaluation({ model: 'm', tasks, chat: m.chat, features: [], contextWindow: 4096, judge: { model: 'm:latest', chat: m.chat } })).rejects.toThrow(/different model/);
    expect(m.calls).toHaveLength(0);
  });

  it('an independent judge scores only manual tasks, and its score is kept apart from accuracy', async () => {
    const candidate = scripted(() => ({ text: 'A fine sentence.' }));
    const judge = scripted(() => ({ text: '4' }));
    const results = await runEvaluation({ model: 'm', tasks: [tasks[0]!, tasks[3]!], chat: candidate.chat, features: [], contextWindow: 4096, judge: { model: 'other', chat: judge.chat } });
    expect(judge.calls).toHaveLength(1);
    expect(judge.calls[0]!.messages[0]!.content).toMatch(/reads well[\s\S]*A fine sentence\./);
    expect(results[1]).toMatchObject({ status: 'manual', passed: null, judgeScore: 4 });
    const summary = summarize(results);
    expect(summary).toMatchObject({ graded: 1, manual: 1, meanJudgeScore: 4 });
  });

  it('a judge that fails leaves the task ungraded rather than passing it', async () => {
    const candidate = scripted(() => ({ text: 'text' }));
    const judge = scripted(() => ({ fail: 'judge unavailable' }));
    const results = await runEvaluation({ model: 'm', tasks: [tasks[3]!], chat: candidate.chat, features: [], contextWindow: 4096, judge: { model: 'other', chat: judge.chat } });
    expect(results[0]).toMatchObject({ status: 'manual', passed: null });
    expect(results[0]!.judgeScore).toBeUndefined();
  });
});
