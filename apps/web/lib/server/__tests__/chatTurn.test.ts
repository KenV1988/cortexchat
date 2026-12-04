import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  Router,
  estimateMessagesTokens,
  loadModelRegistry,
  type ChatParams,
  type MemoryItem,
  type ModelInfo,
  type StreamChunk,
} from '@cortexchat/core';
import { conversations, createDb, messages } from '@cortexchat/db';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { runChatTurn, type ChatStreamEvent, type ChatTurnDeps } from '../chatTurn';
import { withEffectiveContext } from '../providers';

const REGISTRY = path.resolve(__dirname, '../../../../../config/models.yaml');
const MIGRATIONS = path.resolve(__dirname, '../../../../../packages/db/drizzle');

type Step = string | { fail: string } | 'HANG' | { done: NonNullable<StreamChunk['finishReason']> };

/** A scripted model. Records what it was sent; honours the abort signal like a real fetch does. */
function scriptedModel(steps: Step[]) {
  const calls: Array<{ model: ModelInfo; params: ChatParams }> = [];
  async function* chat(model: ModelInfo, params: ChatParams): AsyncIterable<StreamChunk> {
    calls.push({ model, params });
    const signal = params.options?.signal;
    for (const step of steps) {
      if (signal?.aborted) throw signal.reason;
      if (step === 'HANG') {
        await new Promise((_, reject) => signal?.addEventListener('abort', () => reject(signal.reason), { once: true }));
      } else if (typeof step === 'string') {
        yield { delta: step, done: false };
      } else if ('fail' in step) {
        throw new Error(step.fail);
      } else {
        yield { delta: '', done: true, finishReason: step.done, usage: { promptTokens: 10, completionTokens: 5 } };
        return;
      }
    }
  }
  return { calls, chat };
}

describe('runChatTurn', () => {
  let dir: string;
  let ctx: ReturnType<typeof createDb>;
  let enqueued: Array<{ conversationId: string; throughMessageId: string; allowCloud: boolean }>;

  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'cortexchat-turn-'));
    ctx = createDb(path.join(dir, 't.sqlite'));
    migrate(ctx.db, { migrationsFolder: MIGRATIONS });
    enqueued = [];
  });
  afterEach(() => {
    ctx.sqlite.close();
    if (existsSync(dir)) rmSync(dir, { recursive: true, force: true });
    vi.restoreAllMocks();
  });

  /** Seeds ~`tokens` of alternating history followed by a final user question. */
  function seed(tokens: number, question = 'what is the capital of Estonia?') {
    ctx.db.insert(conversations).values({ id: 'c1', title: 't', createdAt: 1, updatedAt: 1 }).run();
    const rows: Array<{ id: string; conversationId: string; role: 'user' | 'assistant'; content: string; createdAt: number }> = [];
    const count = Math.floor(tokens / 250 / 2) * 2;
    for (let i = 0; i < count; i++) {
      rows.push({ id: `m${i}`, conversationId: 'c1', role: i % 2 === 0 ? 'user' : 'assistant', content: (`[msg-${i}] ` + 'lorem ipsum '.repeat(100)).slice(0, 1000), createdAt: 100 + i });
    }
    rows.push({ id: 'latest', conversationId: 'c1', role: 'user', content: question, createdAt: 100 + count });
    for (let i = 0; i < rows.length; i += 100) ctx.db.insert(messages).values(rows.slice(i, i + 100)).run();
    return rows;
  }

  /** Dependencies wired to the real shipped registry, as an Ollama-only (offline-capable) install with the given RAM-derived cap. */
  function deps(chat: ChatTurnDeps['chat'], overrides: Partial<ChatTurnDeps> & { cap?: number; available?: (m: ModelInfo) => boolean } = {}): ChatTurnDeps {
    const models = withEffectiveContext(loadModelRegistry(REGISTRY), overrides.cap ?? 4096);
    const router = new Router(models, { isAvailable: overrides.available ?? ((m) => m.provider === 'ollama') });
    return {
      db: ctx.db,
      route: (msgs, options) => router.route(msgs, options),
      chat,
      retrieveMemories: async () => [],
      getSummary: () => ({ text: '', coversThroughIndex: -1 }),
      enqueueSummarization: (job) => void enqueued.push(job),
      systemPrompt: 'You are cortexchat.',
      setupGuidance: 'Run the installer to download a local model.',
      stallTimeoutMs: 5_000,
      ...overrides,
    };
  }

  async function collect(gen: AsyncGenerator<ChatStreamEvent>, onEvent?: (e: ChatStreamEvent) => void) {
    const events: ChatStreamEvent[] = [];
    for await (const event of gen) {
      events.push(event);
      onEvent?.(event);
    }
    return events;
  }

  const assistantRows = () => ctx.db.select().from(messages).all().filter((m) => m.role === 'assistant' && !m.id.startsWith('m'));

  // Regression for the "long conversation wall": past ~16k tokens of history
  // every local model was ruled out and the chat died with
  // NoCapableModelError. The turn must be routed and sized on what is
  // actually sent, which is bounded.
  describe.each([4096, 8192])('local models capped at %i tokens', (cap) => {
    it.each([16_000, 65_000, 100_000])('answers a conversation with %i tokens of history', async (tokens) => {
      const rows = seed(tokens);
      const model = scriptedModel(['Tallinn', '.', { done: 'stop' }]);
      const events = await collect(runChatTurn(deps(model.chat, { cap }), { conversationId: 'c1' }));

      expect(events.map((e) => e.type)).toEqual(['meta', 'context', 'delta', 'delta', 'done']);
      const meta = events[0] as Extract<ChatStreamEvent, { type: 'meta' }>;
      expect(meta.routing.local).toBe(true); // no cloud key, no cloud fallback
      // Routed on the question asked, not the size of the past.
      expect(meta.routing.category).not.toBe('long_context');

      // What the model was actually sent fits the window it runs with.
      const { params } = model.calls[0]!;
      expect(params.options?.contextWindow).toBe(Math.min(cap, model.calls[0]!.model.contextWindow));
      const sent = estimateMessagesTokens(params.messages);
      expect(sent + (params.options?.maxTokens ?? 0)).toBeLessThanOrEqual(params.options!.contextWindow!);
      // The question itself is intact and last.
      expect(params.messages[params.messages.length - 1]).toEqual({ role: 'user', content: 'what is the capital of Estonia?' });
      // Older history is acknowledged, not silently dropped.
      expect(params.messages[0]!.content).toMatch(/Earlier messages not yet summarized/);

      const done = events[4] as Extract<ChatStreamEvent, { type: 'done' }>;
      expect(done.status).toBe('complete');
      const saved = assistantRows();
      expect(saved).toHaveLength(1);
      expect(saved[0]).toMatchObject({ id: done.messageId, content: 'Tallinn.', status: null });

      // Summarization of what fell out of the window was queued — not run inline.
      expect(enqueued).toHaveLength(1);
      expect(enqueued[0]!.allowCloud).toBe(false);
      const through = rows.findIndex((r) => r.id === enqueued[0]!.throughMessageId);
      expect(through).toBeGreaterThan(0);
      // Everything after that point was sent verbatim.
      expect(params.messages.slice(1).map((m) => m.content)).toEqual(rows.slice(through + 1).map((r) => r.content));
      // Exactly one model call was made on the response path.
      expect(model.calls).toHaveLength(1);
      // Nothing was deleted from the stored conversation.
      expect(ctx.db.select().from(messages).all()).toHaveLength(rows.length + 1);
    });
  });

  it('uses the stored summary for covered history and only queues work for the uncovered part', async () => {
    const rows = seed(16_000);
    const model = scriptedModel(['ok', { done: 'stop' }]);
    const summary = { text: 'Earlier they talked about lorem ipsum.', coversThroughIndex: rows.length - 2 };
    await collect(runChatTurn(deps(model.chat, { getSummary: () => summary }), { conversationId: 'c1' }));
    expect(model.calls[0]!.params.messages[0]!.content).toContain('Earlier they talked about lorem ipsum.');
    expect(enqueued).toEqual([]);
  });

  it('includes retrieved memories but never the conversation’s own summary memory', async () => {
    seed(1000);
    const memory = (id: string, content: string): MemoryItem => ({ id, kind: 'fact', content, createdAt: 1, lastAccessedAt: 1, score: 0.7 });
    const model = scriptedModel(['ok', { done: 'stop' }]);
    await collect(
      runChatTurn(deps(model.chat, { retrieveMemories: async () => [memory('summary:c1', 'DUPLICATE SUMMARY'), memory('f1', 'user lives in Tartu')] }), { conversationId: 'c1' }),
    );
    const system = model.calls[0]!.params.messages[0]!.content;
    expect(system).toContain('user lives in Tartu');
    expect(system).not.toContain('DUPLICATE SUMMARY');
  });

  // ---- Streaming reliability ----

  it('Stop: cancels the model call and keeps the partial reply', async () => {
    seed(1000);
    const model = scriptedModel(['The capital ', 'is Tal', 'HANG']);
    const controller = new AbortController();
    const events = await collect(runChatTurn(deps(model.chat), { conversationId: 'c1', signal: controller.signal }), (e) => {
      if (e.type === 'delta' && e.text === 'is Tal') controller.abort();
    });

    const last = events[events.length - 1] as Extract<ChatStreamEvent, { type: 'stopped' }>;
    expect(last.type).toBe('stopped');
    expect(model.calls[0]!.params.options?.signal?.aborted).toBe(true);
    const saved = assistantRows();
    expect(saved).toHaveLength(1);
    expect(saved[0]).toMatchObject({ id: last.partialMessageId, content: 'The capital is Tal', status: 'partial' });
  });

  it('Stop before any text arrives saves nothing and still ends cleanly', async () => {
    seed(1000);
    const controller = new AbortController();
    controller.abort();
    const events = await collect(runChatTurn(deps(scriptedModel(['HANG']).chat), { conversationId: 'c1', signal: controller.signal }));
    expect(events[events.length - 1]).toEqual({ type: 'stopped' });
    expect(assistantRows()).toHaveLength(0);
  });

  it('a provider failure mid-reply reports the error and keeps what had arrived', async () => {
    seed(1000);
    const events = await collect(runChatTurn(deps(scriptedModel(['Half an ans', { fail: 'ollama stream error: model runner has unexpectedly stopped' }]).chat), { conversationId: 'c1' }));
    const last = events[events.length - 1] as Extract<ChatStreamEvent, { type: 'error' }>;
    expect(last.type).toBe('error');
    expect(last.message).toMatch(/unexpectedly stopped/);
    expect(assistantRows()[0]).toMatchObject({ id: last.partialMessageId, content: 'Half an ans', status: 'error' });
  });

  it('a provider failure before any output saves no empty message', async () => {
    seed(1000);
    const events = await collect(runChatTurn(deps(scriptedModel([{ fail: 'ollama chat request failed: 500' }]).chat), { conversationId: 'c1' }));
    expect(events[events.length - 1]).toEqual({ type: 'error', message: 'ollama chat request failed: 500' });
    expect(assistantRows()).toHaveLength(0);
  });

  it('explains an unreachable Ollama in plain words', async () => {
    seed(1000);
    const events = await collect(runChatTurn(deps(scriptedModel([{ fail: 'fetch failed' }]).chat), { conversationId: 'c1' }));
    expect((events[events.length - 1] as { message: string }).message).toMatch(/Couldn't reach Ollama/);
  });

  it('a connection lost mid-reply is reported as such and the partial reply is kept', async () => {
    seed(1000);
    const events = await collect(runChatTurn(deps(scriptedModel(['Tallinn is', { fail: 'terminated' }]).chat), { conversationId: 'c1' }));
    const last = events[events.length - 1] as Extract<ChatStreamEvent, { type: 'error' }>;
    expect(last.message).toMatch(/connection to Ollama was lost/);
    expect(assistantRows()[0]).toMatchObject({ id: last.partialMessageId, content: 'Tallinn is', status: 'error' });
  });

  it('a stalled model is aborted after the timeout, and the partial reply is kept', async () => {
    seed(1000);
    const model = scriptedModel(['thinking', 'HANG']);
    const started = Date.now();
    const events = await collect(runChatTurn(deps(model.chat, { stallTimeoutMs: 60 }), { conversationId: 'c1' }));
    expect(Date.now() - started).toBeLessThan(3000);
    const last = events[events.length - 1] as Extract<ChatStreamEvent, { type: 'error' }>;
    expect(last.type).toBe('error');
    expect(last.message).toMatch(/produced no output/);
    expect(model.calls[0]!.params.options?.signal?.aborted).toBe(true);
    expect(assistantRows()[0]).toMatchObject({ content: 'thinking', status: 'error' });
  });

  it('a stream that ends without its terminal chunk is saved as partial and flagged', async () => {
    seed(1000);
    const events = await collect(runChatTurn(deps(scriptedModel(['Cut off mid-sen']).chat), { conversationId: 'c1' }));
    const last = events[events.length - 1] as Extract<ChatStreamEvent, { type: 'done' }>;
    expect(last).toMatchObject({ type: 'done', status: 'partial' });
    expect(last.note).toMatch(/ended unexpectedly/);
    expect(assistantRows()[0]).toMatchObject({ content: 'Cut off mid-sen', status: 'partial' });
  });

  it('a reply that hits the length limit is saved as partial and says so', async () => {
    seed(1000);
    const events = await collect(runChatTurn(deps(scriptedModel(['long text', { done: 'length' }]).chat), { conversationId: 'c1' }));
    expect(events[events.length - 1]).toMatchObject({ type: 'done', status: 'partial', note: expect.stringMatching(/length limit/) });
    expect(assistantRows()[0]).toMatchObject({ status: 'partial' });
  });

  it('an empty reply is an error, not a blank saved message', async () => {
    seed(1000);
    const events = await collect(runChatTurn(deps(scriptedModel(['  ', { done: 'stop' }]).chat), { conversationId: 'c1' }));
    expect(events[events.length - 1]).toMatchObject({ type: 'error', message: expect.stringMatching(/empty reply/) });
    expect(assistantRows()).toHaveLength(0);
  });

  // ---- Offline / no silent cloud fallback ----

  it('with no model available it says so and makes no model call at all', async () => {
    seed(1000);
    const model = scriptedModel(['should never run', { done: 'stop' }]);
    const events = await collect(runChatTurn(deps(model.chat, { available: () => false }), { conversationId: 'c1' }));
    expect(events).toEqual([{ type: 'error', message: 'No AI model is available right now. Run the installer to download a local model.' }]);
    expect(model.calls).toHaveLength(0);
  });

  it('a failure to queue background work does not fail a turn that succeeded', async () => {
    seed(16_000);
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const failing = deps(scriptedModel(['ok', { done: 'stop' }]).chat, {
      enqueueSummarization: () => {
        throw new Error('database is locked');
      },
    });
    const events = await collect(runChatTurn(failing, { conversationId: 'c1' }));
    expect(events[events.length - 1]).toMatchObject({ type: 'done', status: 'complete' });
  });

  it('answers only the shown path: a replaced version is never sent, and the reply is linked to the message it answers', async () => {
    seed(1000);
    // An earlier reply to the question that was replaced, and a discarded older wording of an earlier message.
    ctx.db.insert(messages).values({ id: 'old-reply', conversationId: 'c1', role: 'assistant', content: 'REPLACED-REPLY Riga', createdAt: 9_000, parentId: 'latest', active: false }).run();
    ctx.db.insert(messages).values({ id: 'old-user', conversationId: 'c1', role: 'user', content: 'REPLACED-QUESTION', createdAt: 50, active: false }).run();
    const model = scriptedModel(['Tallinn', { done: 'stop' }]);
    const events = await collect(runChatTurn(deps(model.chat, { cap: 8192 }), { conversationId: 'c1' }));
    expect(events.at(-1)).toMatchObject({ type: 'done', status: 'complete' });
    const sent = model.calls[0]!.params.messages.map((m) => m.content).join('\n');
    expect(sent).not.toContain('REPLACED-REPLY');
    expect(sent).not.toContain('REPLACED-QUESTION');
    const saved = assistantRows().filter((m) => m.active);
    expect(saved).toHaveLength(1);
    expect(saved[0]).toMatchObject({ content: 'Tallinn', parentId: 'latest', active: true });
    // The replaced reply is still stored.
    expect(ctx.db.select().from(messages).all().find((m) => m.id === 'old-reply')?.content).toBe('REPLACED-REPLY Riga');
  });

  it('refuses to answer when the last message is not from the user', async () => {
    ctx.db.insert(conversations).values({ id: 'c1', title: 't', createdAt: 1, updatedAt: 1 }).run();
    ctx.db.insert(messages).values({ id: 'a', conversationId: 'c1', role: 'assistant', content: 'hi', createdAt: 1 }).run();
    const events = await collect(runChatTurn(deps(scriptedModel([]).chat), { conversationId: 'c1' }));
    expect(events).toEqual([{ type: 'error', message: 'There is no message to reply to.' }]);
  });
});
