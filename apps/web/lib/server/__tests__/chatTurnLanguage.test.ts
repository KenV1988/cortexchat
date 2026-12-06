import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Router, loadModelRegistry, type ChatParams, type ModelInfo, type StreamChunk } from '@cortexchat/core';
import { conversations, createDb, messages } from '@cortexchat/db';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { LANGUAGE_REWRITTEN_NOTE, LANGUAGE_UNFIXED_NOTE, runChatTurn, type ChatStreamEvent, type ChatTurnDeps, type ChatTurnParams } from '../chatTurn';
import { withEffectiveContext } from '../providers';
import { applySettingsPatch, DEFAULT_SETTINGS, parseSettings } from '../settingsSchema';

const REGISTRY = path.resolve(__dirname, '../../../../../config/models.yaml');
const MIGRATIONS = path.resolve(__dirname, '../../../../../packages/db/drizzle');

const DUTCH = 'Hallo! Het lijkt erop dat je een typfout hebt gemaakt. Bedoelde je misschien iets anders? Laat het me weten, dan help ik je graag verder.';
const ESTONIAN = 'Tere! Kuidas ma saan sind täna aidata? Anna teada, millest sa rääkida tahad, ja ma püüan aidata nii hästi kui oskan.';
const ENGLISH = 'Hello! How can I help you today? Let me know what you would like to talk about and I will do my best to help.';

/** A model that answers each call with the next reply in the list (the last one repeats). Records what it was sent. */
function replies(...texts: string[]) {
  const calls: ChatParams[] = [];
  async function* chat(_model: ModelInfo, params: ChatParams): AsyncIterable<StreamChunk> {
    calls.push(params);
    const text = texts[Math.min(calls.length - 1, texts.length - 1)]!;
    for (const part of text.match(/.{1,20}/gs) ?? []) yield { delta: part, done: false };
    yield { delta: '', done: true, finishReason: 'stop', usage: { promptTokens: 10, completionTokens: 5 } };
  }
  return { calls, chat };
}

describe('reply language (regression: "tere" was answered in Dutch)', () => {
  let dir: string;
  let ctx: ReturnType<typeof createDb>;

  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'cortexchat-lang-'));
    ctx = createDb(path.join(dir, 't.sqlite'));
    migrate(ctx.db, { migrationsFolder: MIGRATIONS });
  });
  afterEach(() => {
    ctx.sqlite.close();
    if (existsSync(dir)) rmSync(dir, { recursive: true, force: true });
  });

  function conversation(...userAndAssistant: string[]) {
    ctx.db.insert(conversations).values({ id: 'c1', title: 't', createdAt: 1, updatedAt: 1 }).run();
    userAndAssistant.forEach((content, i) =>
      ctx.db.insert(messages).values({ id: `m${i}`, conversationId: 'c1', role: i % 2 === 0 ? 'user' : 'assistant', content, createdAt: 10 + i }).run(),
    );
  }

  function deps(chat: ChatTurnDeps['chat']): ChatTurnDeps {
    const models = withEffectiveContext(loadModelRegistry(REGISTRY), 4096);
    const router = new Router(models, { isAvailable: (m) => m.provider === 'ollama' });
    return {
      db: ctx.db,
      route: (msgs, options) => router.route(msgs, options),
      chat,
      retrieveMemories: async () => [],
      getSummary: () => ({ text: '', coversThroughIndex: -1 }),
      enqueueSummarization: () => {},
      systemPrompt: 'You are cortexchat. Reply in the language the user writes in.',
      setupGuidance: '',
      stallTimeoutMs: 5_000,
    };
  }

  async function turn(chat: ChatTurnDeps['chat'], params: Partial<ChatTurnParams> = {}) {
    const events: ChatStreamEvent[] = [];
    for await (const event of runChatTurn(deps(chat), { conversationId: 'c1', ...params })) events.push(event);
    return events;
  }
  const systemOf = (params: ChatParams) => params.messages.filter((m) => m.role === 'system').map((m) => m.content).join('\n');
  const saved = () => ctx.db.select().from(messages).all().filter((m) => m.role === 'assistant' && !m.id.startsWith('m'));
  const done = (events: ChatStreamEvent[]) => events.find((e) => e.type === 'done') as Extract<ChatStreamEvent, { type: 'done' }>;
  const meta = (events: ChatStreamEvent[]) => events.find((e) => e.type === 'meta') as Extract<ChatStreamEvent, { type: 'meta' }>;

  it('"tere" with an English interface: the model is told to reply in Estonian, and that it is a greeting', async () => {
    conversation('tere');
    const model = replies(ESTONIAN);
    const events = await turn(model.chat, { fallbackLanguage: 'en' });
    expect(model.calls).toHaveLength(1);
    expect(systemOf(model.calls[0]!)).toMatch(/Reply language: Estonian/);
    expect(systemOf(model.calls[0]!)).toMatch(/greeting/);
    expect(meta(events).routing.replyLanguage).toEqual({ language: 'et', reason: 'detected' });
    // A greeting needs no reasoning.
    expect(model.calls[0]!.options?.think).not.toBe(true);
    expect(done(events).note).toBeUndefined();
  });

  it('a reply in the wrong language is written again once, and the rewrite is what is stored', async () => {
    conversation('tere');
    const model = replies(DUTCH, ESTONIAN);
    const events = await turn(model.chat);
    expect(model.calls).toHaveLength(2);
    const correction = model.calls[1]!.messages.at(-1)!;
    expect(correction.role).toBe('user');
    expect(correction.content).toMatch(/eesti keeles/);
    expect(events.some((e) => e.type === 'revision')).toBe(true);
    expect(done(events).note).toBe(LANGUAGE_REWRITTEN_NOTE);
    expect(saved()[0]!.content).toBe(ESTONIAN);
  });

  it('the rewrite is bounded: one try, then the first reply stands, marked', async () => {
    conversation('tere');
    const model = replies(DUTCH, ENGLISH, ESTONIAN);
    const events = await turn(model.chat);
    expect(model.calls).toHaveLength(2);
    expect(done(events).note).toBe(LANGUAGE_UNFIXED_NOTE);
    expect(saved()[0]!.content).toBe(DUTCH);
  });

  it('a correct reply, a short reply and a code reply are never rewritten', async () => {
    for (const reply of [ESTONIAN, 'Tere! 👋', '```bash\npnpm --filter @cortexchat/web dev\nnpm install --save-dev typescript eslint prettier vitest\n```']) {
      ctx.sqlite.exec('DELETE FROM messages; DELETE FROM conversations;');
      conversation('tere');
      const model = replies(reply);
      await turn(model.chat);
      expect(model.calls).toHaveLength(1);
    }
  });

  it('a short message keeps an Estonian conversation in Estonian', async () => {
    conversation('Ma tahan seadistada oma kodulehe serverit Windowsis.', ESTONIAN, 'ok');
    const model = replies(ESTONIAN);
    const events = await turn(model.chat, { fallbackLanguage: 'en' });
    expect(meta(events).routing.replyLanguage).toEqual({ language: 'et', reason: 'conversation' });
    expect(systemOf(model.calls[0]!)).toMatch(/Reply language: Estonian/);
  });

  it('an explicit request wins over the setting; a translation is not rewritten', async () => {
    conversation('Please answer in English: mis on Eesti pealinn?');
    const model = replies(ENGLISH);
    const events = await turn(model.chat, { replyLanguage: 'et' });
    expect(meta(events).routing.replyLanguage).toEqual({ language: 'en', reason: 'explicit' });

    ctx.sqlite.exec('DELETE FROM messages; DELETE FROM conversations;');
    conversation('Tõlgi see lause inglise keelde: ma lähen homme poodi.');
    const translator = replies('I am going to the shop tomorrow, and I will buy some bread and milk there for the whole family.');
    const translated = await turn(translator.chat);
    expect(meta(translated).routing.replyLanguage).toEqual({ language: 'et', reason: 'detected', translateTo: 'en' });
    expect(translator.calls).toHaveLength(1);
    expect(systemOf(translator.calls[0]!)).toMatch(/translation into English/);
  });

  it('the setting decides an English question when it is Estonian', async () => {
    conversation('What is the capital of Finland?');
    const model = replies('Soome pealinn on Helsingi, mis asub Soome lõunarannikul ja on riigi suurim linn.');
    const events = await turn(model.chat, { replyLanguage: 'et' });
    expect(meta(events).routing.replyLanguage).toEqual({ language: 'et', reason: 'preference' });
    expect(model.calls).toHaveLength(1);
  });

  it('the setting is stored with the other settings and survives a reload; the default is automatic', () => {
    expect(DEFAULT_SETTINGS.replyLanguage).toBe('auto');
    const changed = applySettingsPatch(DEFAULT_SETTINGS, { replyLanguage: 'et' });
    expect(parseSettings(JSON.parse(JSON.stringify(changed))).replyLanguage).toBe('et');
    expect(parseSettings({ ...changed, replyLanguage: 'fi' })).toEqual(DEFAULT_SETTINGS); // an invalid value is not accepted
  });
});
