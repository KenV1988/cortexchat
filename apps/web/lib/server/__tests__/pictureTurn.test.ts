import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Router, loadModelRegistry, type ChatParams, type ModelInfo, type StreamChunk } from '@cortexchat/core';
import { conversations, createDb, messages } from '@cortexchat/db';
import { eq } from 'drizzle-orm';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runChatTurn, type ChatStreamEvent, type ChatTurnDeps } from '../chatTurn';
import { createPictureTurnHandler, PICTURE_CATEGORY, type PictureTurnServices } from '../pictureTurn';
import { withEffectiveContext } from '../providers';

// A picture asked for in chat: real SQLite, a SCRIPTED chat model (no model
// runs) and a recorded job queue. Tests the application's handling — that
// the request is recognised, queued with the right description, answered by
// the application and never by the chat model — not any picture.

const REGISTRY = path.resolve(__dirname, '../../../../../config/models.yaml');
const MIGRATIONS = path.resolve(__dirname, '../../../../../packages/db/drizzle');

function scripted(answers: string[]) {
  const calls: Array<{ model: ModelInfo; params: ChatParams }> = [];
  async function* chat(model: ModelInfo, params: ChatParams): AsyncIterable<StreamChunk> {
    calls.push({ model, params });
    yield { delta: answers[Math.min(calls.length - 1, answers.length - 1)] ?? '', done: false };
    yield { delta: '', done: true, finishReason: 'stop' };
  }
  return { calls, chat };
}

describe('a picture asked for in chat', () => {
  let dir: string;
  let ctx: ReturnType<typeof createDb>;
  let jobs: Array<Parameters<PictureTurnServices['enqueue']>[0]>;
  let clock = 1000;
  const now = () => ++clock;

  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'cortexchat-picture-turn-'));
    ctx = createDb(path.join(dir, 't.sqlite'));
    migrate(ctx.db, { migrationsFolder: MIGRATIONS });
    ctx.db.insert(conversations).values({ id: 'c1', title: 't', createdAt: 1, updatedAt: 1 }).run();
    jobs = [];
  });
  afterEach(() => {
    ctx.sqlite.close();
    if (existsSync(dir)) rmSync(dir, { recursive: true, force: true });
  });

  function deps(chat: ChatTurnDeps['chat'], services: Partial<PictureTurnServices> = {}): ChatTurnDeps {
    const router = new Router(withEffectiveContext(loadModelRegistry(REGISTRY), 16_384), { isAvailable: (m) => m.provider === 'ollama' });
    return {
      db: ctx.db,
      route: (msgs, options) => router.route(msgs, options),
      chat,
      retrieveMemories: async () => [],
      getSummary: () => ({ text: '', coversThroughIndex: -1 }),
      enqueueSummarization: () => undefined,
      systemPrompt: 'You are cortexchat.',
      setupGuidance: 'Install a model.',
      stallTimeoutMs: 5_000,
      pictures: createPictureTurnHandler({
        availability: async () => ({ available: true }),
        temporary: () => false,
        projectId: () => undefined,
        enqueue: (job) => {
          jobs.push(job);
          return '11111111-2222-4333-8444-555555555555';
        },
        now,
        ...services,
      }),
    };
  }
  const say = (content: string) => ctx.db.insert(messages).values({ id: `u${clock}`, conversationId: 'c1', role: 'user', content, createdAt: now() }).run();
  async function collect(gen: AsyncGenerator<ChatStreamEvent>) {
    const events: ChatStreamEvent[] = [];
    for await (const e of gen) events.push(e);
    return events;
  }
  const text = (events: ChatStreamEvent[]) => events.flatMap((e) => (e.type === 'delta' ? [e.text] : [])).join('');

  it('the owner’s request: queues the picture, answers without the chat model, links the picture', async () => {
    say('create me an image of pig flying in the sky above sydney opera house');
    const model = scripted(['I cannot generate images directly.']);
    const events = await collect(runChatTurn(deps(model.chat), { conversationId: 'c1' }));
    expect(model.calls).toHaveLength(0);
    expect(jobs).toEqual([expect.objectContaining({ prompt: 'pig flying in the sky above sydney opera house', width: 512, height: 512, conversationId: 'c1' })]);
    const reply = text(events);
    expect(reply).toContain('Making a picture of: *pig flying in the sky above sydney opera house*');
    expect(reply).toContain('(/files?id=11111111-2222-4333-8444-555555555555&picture=1)');
    expect(reply).not.toMatch(/cannot/i);
    const stored = ctx.db.select().from(messages).where(eq(messages.role, 'assistant')).all();
    expect(stored).toHaveLength(1);
    expect(stored[0]).toMatchObject({ category: PICTURE_CATEGORY, content: reply, model: null });
  });

  it('an Estonian description is translated by a local model through the assembler, and the reply says what was used', async () => {
    say('tee mulle pilt lendavast seast Sydney ooperimaja kohal');
    const model = scripted(['A pig flying above the Sydney Opera House']);
    const events = await collect(runChatTurn(deps(model.chat), { conversationId: 'c1' }));
    expect(model.calls).toHaveLength(1);
    const call = model.calls[0]!;
    expect(call.model.local).toBe(true);
    expect(call.params.messages[0]!.content).toMatch(/^The user message, in Estonian, asks for a picture/);
    // The whole request: the case endings of the extracted words alone were misread by every model tried.
    expect(call.params.messages.at(-1)).toEqual({ role: 'user', content: 'tee mulle pilt lendavast seast Sydney ooperimaja kohal' });
    expect(jobs[0]?.prompt).toBe('A pig flying above the Sydney Opera House');
    const reply = text(events);
    expect(reply).toContain('Teen pildi: *lendavast seast Sydney ooperimaja kohal*');
    expect(reply).toContain('„A pig flying above the Sydney Opera House“');
  });

  it('a translation that comes back in Estonian is not used; the description goes as written and the reply says so', async () => {
    say('joonista kass aknalaual');
    const model = scripted(['kass istub aknalaual ja vaatab välja']);
    const events = await collect(runChatTurn(deps(model.chat), { conversationId: 'c1' }));
    expect(jobs[0]?.prompt).toBe('kass aknalaual');
    expect(text(events)).toContain('kirjeldust ei õnnestunud tõlkida');
  });

  it('with no picture generator set up, the chat model answers as before', async () => {
    say('create an image of a boat');
    const model = scripted(['Here is a prompt you can use.']);
    const events = await collect(runChatTurn(deps(model.chat, { availability: async () => undefined }), { conversationId: 'c1' }));
    expect(jobs).toHaveLength(0);
    expect(text(events)).toBe('Here is a prompt you can use.');
  });

  it('a generator that cannot run is reported with its reason; nothing is queued', async () => {
    say('create an image of a boat');
    const events = await collect(runChatTurn(deps(scripted(['x']).chat, { availability: async () => ({ available: false, reason: 'The model file was not found any more.' }) }), { conversationId: 'c1' }));
    expect(jobs).toHaveLength(0);
    expect(text(events)).toContain('cannot run right now: The model file was not found any more.');
  });

  it('a temporary conversation gets no picture job', async () => {
    say('loo pilt talvisest metsast');
    const events = await collect(runChatTurn(deps(scripted(['x']).chat, { temporary: () => true }), { conversationId: 'c1' }));
    expect(jobs).toHaveLength(0);
    expect(text(events)).toContain('Ajutises vestluses pilte ei tehta');
  });

  it('an ordinary message is not touched', async () => {
    say('What is the capital of Estonia?');
    const model = scripted(['Tallinn.']);
    const events = await collect(runChatTurn(deps(model.chat), { conversationId: 'c1' }));
    expect(jobs).toHaveLength(0);
    expect(text(events)).toBe('Tallinn.');
  });
});
