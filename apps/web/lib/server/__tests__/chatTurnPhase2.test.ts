import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Router, estimateMessagesTokens, type ChatParams, type ModelInfo, type StreamChunk } from '@cortexchat/core';
import { conversations, createDb, messages } from '@cortexchat/db';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runChatTurn, type ChatStreamEvent, type ChatTurnDeps, type ChatTurnParams } from '../chatTurn';

const MIGRATIONS = path.resolve(__dirname, '../../../../../packages/db/drizzle');
const OOM = 'model requires more system memory (10.2 GiB) than is available (4.1 GiB)';
const CODE_REQUEST = 'Write a TypeScript function that sorts an array of numbers';

type Step = string | { think: string } | { fail: string } | 'HANG' | { done: NonNullable<StreamChunk['finishReason']>; promptTokens?: number };

/** One script per model call, in order; the last script repeats. */
function scriptedCalls(scripts: Step[][]) {
  const calls: Array<{ model: ModelInfo; params: ChatParams }> = [];
  async function* chat(model: ModelInfo, params: ChatParams): AsyncIterable<StreamChunk> {
    const steps = scripts[Math.min(calls.length, scripts.length - 1)]!;
    calls.push({ model, params });
    const signal = params.options?.signal;
    for (const step of steps) {
      if (signal?.aborted) throw signal.reason;
      if (step === 'HANG') {
        await new Promise((_, reject) => signal?.addEventListener('abort', () => reject(signal.reason), { once: true }));
      } else if (typeof step === 'string') {
        yield { delta: step, done: false };
      } else if ('think' in step) {
        yield { delta: '', thinking: step.think, done: false };
      } else if ('fail' in step) {
        throw new Error(step.fail);
      } else {
        yield { delta: '', done: true, finishReason: step.done, usage: { promptTokens: step.promptTokens ?? 10, completionTokens: 5 } };
        return;
      }
    }
  }
  return { calls, chat };
}

const local = (id: string, tier: ModelInfo['tier'], extra: Partial<ModelInfo> = {}): ModelInfo => ({
  id, provider: 'ollama', tier, contextWindow: 8192, local: true, costPerMTokIn: 0, costPerMTokOut: 0,
  capabilities: tier === 'tiny_local' ? ['greeting', 'small_talk', 'simple_question'] : ['greeting', 'simple_question', 'programming', 'writing', 'complex_reasoning', 'math'],
  ...extra,
});
const SMALL = local('small:1b', 'tiny_local');
const MID = local('mid:8b', 'medium_local', { features: ['thinking'] });
const HOSTED: ModelInfo = {
  id: 'hosted/strong', provider: 'openrouter', tier: 'open_cloud', contextWindow: 128000, local: false, costPerMTokIn: 0, costPerMTokOut: 0,
  capabilities: ['greeting', 'simple_question', 'programming', 'writing', 'complex_reasoning', 'math'],
};

describe('runChatTurn — Phase 2', () => {
  let dir: string;
  let ctx: ReturnType<typeof createDb>;

  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'cortexchat-turn2-'));
    ctx = createDb(path.join(dir, 't.sqlite'));
    migrate(ctx.db, { migrationsFolder: MIGRATIONS });
  });
  afterEach(() => {
    ctx.sqlite.close();
    if (existsSync(dir)) rmSync(dir, { recursive: true, force: true });
  });

  function seed(question: string, historyTokens = 0) {
    ctx.db.insert(conversations).values({ id: 'c1', title: 't', createdAt: 1, updatedAt: 1 }).run();
    const rows: Array<{ id: string; conversationId: string; role: 'user' | 'assistant'; content: string; createdAt: number }> = [];
    const count = Math.floor(historyTokens / 250 / 2) * 2;
    for (let i = 0; i < count; i++) {
      rows.push({ id: `m${i}`, conversationId: 'c1', role: i % 2 === 0 ? 'user' : 'assistant', content: (`[msg-${i}] ` + 'lorem ipsum '.repeat(100)).slice(0, 1000), createdAt: 100 + i });
    }
    rows.push({ id: 'latest', conversationId: 'c1', role: 'user', content: question, createdAt: 100 + count });
    for (let i = 0; i < rows.length; i += 100) ctx.db.insert(messages).values(rows.slice(i, i + 100)).run();
  }

  function deps(chat: ChatTurnDeps['chat'], overrides: Partial<ChatTurnDeps> & { models?: ModelInfo[]; available?: (m: ModelInfo) => boolean } = {}): ChatTurnDeps {
    const router = new Router(overrides.models ?? [SMALL, MID, HOSTED], { isAvailable: overrides.available ?? (() => true) });
    return {
      db: ctx.db,
      route: (msgs, options) => router.route(msgs, options),
      chat,
      retrieveMemories: async () => [],
      getSummary: () => ({ text: '', coversThroughIndex: -1 }),
      enqueueSummarization: () => undefined,
      systemPrompt: 'You are cortexchat.',
      setupGuidance: 'Run the installer to download a local model.',
      stallTimeoutMs: 5_000,
      ...overrides,
    };
  }

  async function run(d: ChatTurnDeps, params: Partial<ChatTurnParams> = {}) {
    const events: ChatStreamEvent[] = [];
    for await (const event of runChatTurn(d, { conversationId: 'c1', ...params })) events.push(event);
    return events;
  }
  const of = <T extends ChatStreamEvent['type']>(events: ChatStreamEvent[], type: T) => events.filter((e) => e.type === type) as Array<Extract<ChatStreamEvent, { type: T }>>;
  const saved = () => ctx.db.select().from(messages).all().filter((m) => m.role === 'assistant' && !m.id.startsWith('m'));
  const text = (events: ChatStreamEvent[]) => {
    // What the user ends up seeing: deltas after the last 'revision'.
    let out = '';
    for (const e of events) {
      if (e.type === 'revision') out = '';
      if (e.type === 'delta') out += e.text;
    }
    return out;
  };

  describe('inference slot', () => {
    it('tells the user when the request is queued, then answers and releases the slot', async () => {
      seed('Tere');
      const model = scriptedCalls([['Tere!', { done: 'stop' }]]);
      let released = 0;
      const acquireSlot = () => new Promise<() => void>((resolve) => setTimeout(() => resolve(() => void released++), 500));
      const events = await run(deps(model.chat, { acquireSlot }));
      expect(events[0]).toEqual({ type: 'status', message: 'Waiting for another request to finish…' });
      expect(events.at(-1)?.type).toBe('done');
      expect(released).toBe(1);
    });

    it('a request cancelled while queued never reaches a model', async () => {
      seed('Tere');
      const model = scriptedCalls([['x', { done: 'stop' }]]);
      const controller = new AbortController();
      const acquireSlot = (signal: AbortSignal | undefined) =>
        new Promise<() => void>((_, reject) => signal?.addEventListener('abort', () => reject(signal.reason), { once: true }));
      setTimeout(() => controller.abort(), 50);
      const events = await run(deps(model.chat, { acquireSlot }), { signal: controller.signal });
      expect(events.map((e) => e.type)).toEqual(['stopped']);
      expect(model.calls).toHaveLength(0);
      expect(saved()).toHaveLength(0);
    });

    it('releases the slot when the turn fails', async () => {
      seed('Tere');
      const model = scriptedCalls([[{ fail: 'boom' }]]);
      let released = 0;
      const events = await run(deps(model.chat, { acquireSlot: async () => () => void released++ }));
      expect(events.at(-1)?.type).toBe('error');
      expect(released).toBe(1);
    });
  });

  describe('mode and explicit model', () => {
    it('uses the model the user picked and says so', async () => {
      seed('Tere');
      const model = scriptedCalls([['Tere!', { done: 'stop' }]]);
      const events = await run(deps(model.chat), { explicitModel: 'ollama:mid:8b' });
      expect(of(events, 'meta')[0]!.routing).toMatchObject({ model: 'mid:8b', explicit: true });
      expect(model.calls[0]!.model.id).toBe('mid:8b');
    });

    it('says so visibly when the picked model cannot be used, instead of switching silently', async () => {
      seed('Tere');
      const model = scriptedCalls([['Tere!', { done: 'stop' }]]);
      const events = await run(deps(model.chat, { available: (m) => m.id !== 'mid:8b' }), { explicitModel: 'ollama:mid:8b' });
      const routing = of(events, 'meta')[0]!.routing;
      expect(routing.model).not.toBe('mid:8b');
      expect(routing.notice).toMatch(/mid:8b/);
      expect(routing.explicit).toBeUndefined();
    });

    it('private (local-only) turn never uses a hosted model, even one the user picked', async () => {
      seed(CODE_REQUEST);
      const model = scriptedCalls([['code', { done: 'stop' }]]);
      const events = await run(deps(model.chat), { localOnly: true, explicitModel: 'openrouter:hosted/strong' });
      expect(of(events, 'meta')[0]!.routing.local).toBe(true);
      expect(of(events, 'meta')[0]!.routing.notice).toBeTruthy();
      expect(model.calls.every((c) => c.model.local)).toBe(true);
    });

    it('private turn with only hosted models available fails with an explanation and calls nothing', async () => {
      seed('Tere');
      const model = scriptedCalls([['x', { done: 'stop' }]]);
      const events = await run(deps(model.chat, { models: [HOSTED] }), { localOnly: true, mode: 'private' });
      expect(events.map((e) => e.type)).toEqual(['error']);
      expect(of(events, 'error')[0]!.message).toMatch(/Private mode is on/);
      expect(model.calls).toHaveLength(0);
    });
  });

  describe('recovery from failed model loads', () => {
    it('out of memory: retries the same model once with half the context window', async () => {
      seed(CODE_REQUEST);
      const model = scriptedCalls([[{ fail: OOM }], ['function sort() {}', { done: 'stop' }]]);
      const failures: string[] = [];
      const events = await run(deps(model.chat, { models: [SMALL, MID], recordFailure: (m) => (failures.push(m.id), 'out_of_memory') }));
      expect(model.calls.map((c) => [c.model.id, c.params.options?.contextWindow])).toEqual([['mid:8b', 8192], ['mid:8b', 4096]]);
      expect(of(events, 'status')[0]!.message).toMatch(/ran out of memory; retrying with a smaller context window \(4096 tokens\)/);
      expect(events.at(-1)).toMatchObject({ type: 'done', status: 'complete' });
      expect(saved()).toHaveLength(1);
      expect(saved()[0]).toMatchObject({ content: 'function sort() {}', model: 'mid:8b' });
      expect(failures).toEqual(['mid:8b']);
    });

    it('still out of memory: moves to another LOCAL model — never to a hosted one', async () => {
      seed(CODE_REQUEST);
      const model = scriptedCalls([[{ fail: OOM }], [{ fail: OOM }], ['small answer', { done: 'stop' }]]);
      const events = await run(deps(model.chat));
      expect(model.calls.map((c) => c.model.id)).toEqual(['mid:8b', 'mid:8b', 'small:1b']);
      expect(model.calls.some((c) => !c.model.local)).toBe(false);
      expect(of(events, 'meta').at(-1)!.routing).toMatchObject({ model: 'small:1b', local: true });
      expect(saved()[0]).toMatchObject({ content: 'small answer', model: 'small:1b' });
    });

    it('gives up after three attempts with a clear message, having never called a hosted model', async () => {
      seed(CODE_REQUEST);
      const model = scriptedCalls([[{ fail: OOM }]]);
      const events = await run(deps(model.chat));
      expect(model.calls).toHaveLength(3);
      expect(model.calls.some((c) => !c.model.local)).toBe(false);
      expect(of(events, 'error')[0]!.message).toMatch(/ran out of memory on this computer/);
      expect(saved()).toHaveLength(0);
    });

    it('with no other local model left, says so rather than going to the cloud', async () => {
      seed(CODE_REQUEST);
      const model = scriptedCalls([[{ fail: OOM }]]);
      const events = await run(deps(model.chat, { models: [MID, HOSTED] }));
      expect(model.calls.map((c) => c.model.id)).toEqual(['mid:8b', 'mid:8b']);
      expect(of(events, 'error')[0]!.message).toMatch(/No other local model is available/);
    });

    it('a failure after text arrived is not retried: the partial reply is kept', async () => {
      seed(CODE_REQUEST);
      const model = scriptedCalls([['half an ans', { fail: OOM }]]);
      const events = await run(deps(model.chat));
      expect(model.calls).toHaveLength(1);
      expect(of(events, 'error')[0]!.partialMessageId).toBe(saved()[0]!.id);
      expect(saved()[0]).toMatchObject({ content: 'half an ans', status: 'error' });
    });

    it('an ordinary error (not memory) is reported, not retried on other models', async () => {
      seed(CODE_REQUEST);
      const model = scriptedCalls([[{ fail: 'invalid request: bad option' }]]);
      const events = await run(deps(model.chat));
      expect(model.calls).toHaveLength(1);
      expect(of(events, 'error')[0]!.message).toMatch(/bad option/);
    });
  });

  describe('resource guard', () => {
    it('uses the window, threads and keep-alive the guard decided, and shows its notes', async () => {
      seed(CODE_REQUEST);
      const model = scriptedCalls([['ok then', { done: 'stop' }]]);
      const prepare: ChatTurnDeps['prepare'] = async () => ({ contextWindow: 4096, threads: 4, keepAliveSeconds: 300, notes: ['Context reduced to 4096 tokens to fit free memory.'] });
      const events = await run(deps(model.chat, { prepare }));
      expect(model.calls[0]!.params.options).toMatchObject({ contextWindow: 4096, threads: 4, keepAliveSeconds: 300 });
      expect(of(events, 'context')[0]).toMatchObject({ contextWindow: 4096 });
      expect(of(events, 'context')[0]!.notes[0]).toMatch(/Context reduced/);
    });

    it('a model the guard refuses is not called; another local model answers', async () => {
      seed(CODE_REQUEST);
      const model = scriptedCalls([['small answer', { done: 'stop' }]]);
      const failed: string[] = [];
      const prepare: ChatTurnDeps['prepare'] = async (m) => {
        if (m.id === 'mid:8b') throw new Error('mid:8b needs about 9 GB but only 3 GB is free.');
        return { contextWindow: m.contextWindow, notes: [] };
      };
      const events = await run(deps(model.chat, { prepare, recordFailure: (m) => (failed.push(m.id), 'out_of_memory') }));
      expect(model.calls.map((c) => c.model.id)).toEqual(['small:1b']);
      expect(of(events, 'status')[0]!.message).toMatch(/cannot be loaded right now/);
      expect(failed).toEqual(['mid:8b']);
      expect(events.at(-1)?.type).toBe('done');
    });

    it('when the guard refuses everything, the reason reaches the user', async () => {
      seed(CODE_REQUEST);
      const model = scriptedCalls([['x', { done: 'stop' }]]);
      const prepare: ChatTurnDeps['prepare'] = async (m) => {
        throw new Error(`${m.id} needs more memory than is free.`);
      };
      const events = await run(deps(model.chat, { prepare, models: [SMALL, MID] }));
      expect(model.calls).toHaveLength(0);
      expect(of(events, 'error')[0]!.message).toMatch(/needs more memory than is free/);
    });

    it('plans a smaller prompt for a model whose real token counts run above the estimate', async () => {
      seed('what is the capital of Estonia?', 30_000);
      const model = scriptedCalls([['Tallinn', { done: 'stop' }]]);
      await run(deps(model.chat, { tokenScale: () => 1.5 }));
      const { params } = model.calls[0]!;
      const window = params.options!.contextWindow!;
      expect(estimateMessagesTokens(params.messages) * 1.5 + params.options!.maxTokens!).toBeLessThanOrEqual(window);
      expect(params.messages.at(-1)).toEqual({ role: 'user', content: 'what is the capital of Estonia?' });
    });

    it('records real measurements after a successful call', async () => {
      seed('what is the capital of Estonia?', 4_000);
      const model = scriptedCalls([['Tallinn', { done: 'stop', promptTokens: 5000 }]]);
      const measured: Array<{ id: string; ratio?: number }> = [];
      const events = await run(deps(model.chat, { recordSuccess: (m, x) => void measured.push({ id: m.id, ...(x.tokenRatio !== undefined ? { ratio: x.tokenRatio } : {}) }) }));
      const context = of(events, 'context')[0]!;
      expect(measured).toHaveLength(1);
      expect(measured[0]!.ratio).toBeCloseTo(5000 / context.promptTokens, 5);
      expect(of(events, 'done')[0]!.performance).toMatchObject({ totalMs: expect.any(Number) });
    });

    it('records a stall as a failure of that model', async () => {
      seed('Tere');
      const model = scriptedCalls([['HANG']]);
      const failed: string[] = [];
      const events = await run(deps(model.chat, { stallTimeoutMs: 40, recordFailure: (m, e) => (failed.push(`${m.id}:${(e as Error).name}`), 'timeout') }));
      expect(of(events, 'error')[0]!.message).toMatch(/produced no output/);
      expect(failed).toHaveLength(1);
      expect(failed[0]).toMatch(/TimeoutError$/);
    });
  });

  describe('Deep Think', () => {
    it('asks the strongest local model to think, with a larger reply budget, and reviews the draft once', async () => {
      seed(CODE_REQUEST);
      const model = scriptedCalls([['draft answer', { done: 'stop' }], ['OK', { done: 'stop' }]]);
      const events = await run(deps(model.chat, { models: [SMALL, MID] }), { mode: 'deep' });
      expect(model.calls).toHaveLength(2);
      expect(model.calls[0]!.model.id).toBe('mid:8b');
      expect(model.calls[0]!.params.options?.think).toBe(true);
      // The review sees the request, the draft and the instruction — nothing invented.
      const review = model.calls[1]!.params.messages;
      expect(review.at(-2)).toEqual({ role: 'assistant', content: 'draft answer' });
      expect(review.at(-1)?.content).toMatch(/Check your answer above carefully/);
      expect(of(events, 'revision')).toHaveLength(0);
      expect(text(events)).toBe('draft answer');
      expect(of(events, 'done')[0]).toMatchObject({ status: 'complete', review: 'unchanged' });
      expect(saved()).toHaveLength(1);
      expect(saved()[0]!.content).toBe('draft answer');
    });

    it('replaces the draft with the corrected answer when the review finds a problem', async () => {
      seed(CODE_REQUEST);
      const model = scriptedCalls([['draft with bug', { done: 'stop' }], ['correc', 'ted answer', { done: 'stop' }]]);
      const events = await run(deps(model.chat, { models: [SMALL, MID] }), { mode: 'deep' });
      expect(of(events, 'revision')).toHaveLength(1);
      expect(text(events)).toBe('corrected answer');
      expect(of(events, 'done')[0]!.review).toBe('revised');
      expect(saved()).toHaveLength(1);
      expect(saved()[0]).toMatchObject({ content: 'corrected answer', status: null });
    });

    it('a corrected answer that starts with "OK" is not mistaken for approval', async () => {
      seed(CODE_REQUEST);
      const model = scriptedCalls([['draft', { done: 'stop' }], ['OK', 'ay, here is the fixed version', { done: 'stop' }]]);
      const events = await run(deps(model.chat, { models: [SMALL, MID] }), { mode: 'deep' });
      expect(of(events, 'done')[0]!.review).toBe('revised');
      expect(text(events)).toBe('OKay, here is the fixed version');
    });

    it('keeps the complete first draft when the review fails midway', async () => {
      seed(CODE_REQUEST);
      const model = scriptedCalls([['good draft', { done: 'stop' }], ['half a correc', { fail: 'connection lost' }]]);
      const events = await run(deps(model.chat, { models: [SMALL, MID] }), { mode: 'deep' });
      expect(text(events)).toBe('good draft');
      expect(of(events, 'done')[0]).toMatchObject({ status: 'complete', review: 'failed' });
      expect(of(events, 'done')[0]!.note).toMatch(/did not finish/);
      expect(saved()[0]).toMatchObject({ content: 'good draft', status: null });
    });

    it('does not review an answer that was cut off at the length limit', async () => {
      seed(CODE_REQUEST);
      const model = scriptedCalls([['long draft…', { done: 'length' }]]);
      const events = await run(deps(model.chat, { models: [SMALL, MID] }), { mode: 'deep' });
      expect(model.calls).toHaveLength(1);
      expect(of(events, 'done')[0]).toMatchObject({ status: 'partial', review: 'skipped' });
    });

    it('does not spend a review, or thinking, on a greeting', async () => {
      seed('Tere!');
      const model = scriptedCalls([['Tere!', { done: 'stop' }]]);
      const events = await run(deps(model.chat, { models: [SMALL, MID] }), { mode: 'deep' });
      expect(model.calls).toHaveLength(1);
      expect(model.calls[0]!.params.options?.think).not.toBe(true);
      expect(of(events, 'done')[0]!.review).toBeUndefined();
    });

    it.each(['auto', 'balanced', 'coding'] as const)('%s mode never runs a review', async (mode) => {
      seed(CODE_REQUEST);
      const model = scriptedCalls([['answer', { done: 'stop' }]]);
      const events = await run(deps(model.chat, { models: [SMALL, MID] }), { mode });
      expect(model.calls).toHaveLength(1);
      expect(of(events, 'done')[0]!.review).toBeUndefined();
    });

    it('passes on reasoning text the model really produced, apart from the answer, and never stores it', async () => {
      seed(CODE_REQUEST);
      const model = scriptedCalls([[{ think: 'Let me consider quicksort.' }, 'answer', { done: 'stop' }], ['OK', { done: 'stop' }]]);
      const events = await run(deps(model.chat, { models: [SMALL, MID] }), { mode: 'deep' });
      expect(of(events, 'thinking')).toEqual([{ type: 'thinking', text: 'Let me consider quicksort.' }]);
      expect(saved()[0]!.content).toBe('answer');
    });

    it('a model that does not think produces no thinking events — none are made up', async () => {
      seed(CODE_REQUEST);
      const plain = local('plain:8b', 'medium_local');
      const model = scriptedCalls([['answer', { done: 'stop' }], ['OK', { done: 'stop' }]]);
      const events = await run(deps(model.chat, { models: [plain] }), { mode: 'deep' });
      expect(of(events, 'thinking')).toHaveLength(0);
      expect(model.calls[0]!.params.options?.think).toBeUndefined();
    });
  });

  it('fast mode turns thinking off on a thinking model', async () => {
    seed(CODE_REQUEST);
    const model = scriptedCalls([['answer', { done: 'stop' }]]);
    await run(deps(model.chat, { models: [MID] }), { mode: 'fast' });
    expect(model.calls[0]!.params.options?.think).toBe(false);
  });

  // Found on Windows with qwen3.5:4b: left to its default, the model reasoned on every ordinary
  // question (54 s for "17 * 23") and a reply could end as reasoning only, saved as an empty message.
  describe('thinking is decided by the app, never left to the model default', () => {
    const REASONING =
      'Compare the long-term costs and risks of renting versus buying a flat in Tallinn for a family that may move abroad in five years, and explain which factors matter most and why.';

    it.each(['auto', 'balanced', 'coding', 'private'] as const)('%s mode sends think: false for an ordinary question', async (mode) => {
      seed('What is the capital of Estonia?');
      const model = scriptedCalls([['Tallinn.', { done: 'stop' }]]);
      await run(deps(model.chat, { models: [MID] }), { mode });
      expect(model.calls[0]!.params.options?.think).toBe(false);
    });

    it('stops reasoning that outgrows its budget and answers directly, without reasoning', async () => {
      seed(REASONING);
      const model = scriptedCalls([[{ think: 'Let me think. '.repeat(1500) }, 'HANG'], ['Renting is safer if you may move.', { done: 'stop' }]]);
      const events = await run(deps(model.chat, { models: [MID] }));
      expect(model.calls).toHaveLength(2);
      expect(model.calls[0]!.params.options?.think).toBe(true);
      expect(model.calls[1]!.params.options?.think).toBe(false);
      expect(of(events, 'status').map((e) => e.message)).toContainEqual(expect.stringMatching(/^The reasoning used its share/));
      expect(text(events)).toBe('Renting is safer if you may move.');
      expect(of(events, 'done')[0]).toMatchObject({ status: 'complete', note: expect.stringMatching(/budget ran out/) });
      expect(saved()[0]).toMatchObject({ content: 'Renting is safer if you may move.', status: null });
    });

    // Found on Windows (qwen3.5:4b, GTX 1650 Ti): within its token share, reasoning ran 119 s before it was
    // cut, so the answer started after 2 minutes. Reasoning is also bounded in time.
    it('stops reasoning that runs longer than its time limit, even within its token share', async () => {
      seed(REASONING);
      let clock = 0;
      const model = scriptedCalls([[...Array.from({ length: 60 }, () => ({ think: 'Hmm. ' })), 'HANG'], ['Renting is safer if you may move.', { done: 'stop' }]]);
      const events = await run(deps(model.chat, { models: [MID], now: () => (clock += 1000) }));
      expect(model.calls).toHaveLength(2);
      expect(model.calls[1]!.params.options?.think).toBe(false);
      expect(text(events)).toBe('Renting is safer if you may move.');
      expect(of(events, 'thinking').length).toBeLessThan(60);
    });

    it('a reply that is reasoning only is not saved as an empty message', async () => {
      seed(REASONING);
      const model = scriptedCalls([[{ think: 'Considering…' }, { done: 'length' }], ['Buying pays off only if you stay.', { done: 'stop' }]]);
      const events = await run(deps(model.chat, { models: [MID] }));
      expect(model.calls).toHaveLength(2);
      expect(text(events)).toBe('Buying pays off only if you stay.');
      expect(saved()).toHaveLength(1);
      expect(saved()[0]!.content).toBe('Buying pays off only if you stay.');
    });
  });

  // Regression: an Estonian question at the end of a long, mostly English
  // conversation must be answered locally, in a window sized by the guard.
  it('answers an Estonian question after 65k tokens of English history inside a 4096-token window', async () => {
    seed('Kirjuta funktsioon, mis sorteerib massiivi', 65_000);
    const model = scriptedCalls([['function sort() {}', { done: 'stop' }]]);
    const prepare: ChatTurnDeps['prepare'] = async () => ({ contextWindow: 4096, notes: [] });
    const events = await run(deps(model.chat, { models: [SMALL, MID], prepare }));
    const routing = of(events, 'meta')[0]!.routing;
    expect(routing).toMatchObject({ model: 'mid:8b', local: true, category: 'programming', language: 'et' });
    const { params } = model.calls[0]!;
    expect(estimateMessagesTokens(params.messages) + params.options!.maxTokens!).toBeLessThanOrEqual(4096);
    expect(params.messages.at(-1)).toEqual({ role: 'user', content: 'Kirjuta funktsioon, mis sorteerib massiivi' });
    expect(events.at(-1)).toMatchObject({ type: 'done', status: 'complete' });
  });
});
