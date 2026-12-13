import { randomUUID } from 'node:crypto';
import { detectLanguage, detectPictureRequest, NoCapableModelError, type Message, type PictureRequest } from '@cortexchat/core';
import { conversations as conversationsTable, messages as messagesTable } from '@cortexchat/db';
import { assembleContext, type HistoryMessage } from '@cortexchat/memory';
import { eq } from 'drizzle-orm';
import type { ChatStreamEvent, ChatTurnDeps, PreparedModelCall } from './chatTurn';

/*
 * A picture asked for in chat ("create an image of…", "joonista…").
 *
 * The request is recognised by word patterns (core `detectPictureRequest`),
 * never by a model. When a picture generator is set up, the application
 * queues the picture as a background job linked to the conversation and
 * writes the reply itself: what is being drawn and where it will appear.
 * The chat model is not asked to answer, so it cannot claim it made (or
 * cannot make) a picture.
 *
 * The local picture model (Stable Diffusion) understands English, so an
 * Estonian description is first translated by a local chat model, through
 * the context assembler and the resource guard like any model call. If that
 * fails, the description is used as written and the reply says so.
 */

export const PICTURE_CATEGORY = 'picture';
/** Marks the picture's link in a reply so the conversation can show the picture under it. */
export const PICTURE_LINK = (id: string) => `/files?id=${id}&picture=1`;

export interface PictureTurnInput {
  deps: ChatTurnDeps;
  conversationId: string;
  history: HistoryMessage[];
  signal?: AbortSignal;
}

export interface PictureTurnServices {
  /** undefined: no picture generator is set up (the chat model answers as before). */
  availability(): Promise<{ available: boolean; reason?: string } | undefined>;
  temporary(conversationId: string): boolean;
  projectId(conversationId: string): string | undefined;
  /** Queues the picture; returns its id. */
  enqueue(job: { prompt: string; width: number; height: number; seed: number; conversationId: string; projectId?: string }): string;
  now?: () => number;
}

export type PictureTurnHandler = (input: PictureTurnInput) => AsyncGenerator<ChatStreamEvent, boolean>;

type Lang = 'et' | 'en';

const TEXT = {
  en: {
    making: (d: string) => `Making a picture of: *${d}*\n\nIt is drawn on this computer by the picture generator; it usually takes from half a minute to a few minutes, and it appears below when it is ready.`,
    translated: (e: string) => `The picture model understands English, so it was given: “${e}”.`,
    untranslated: 'The picture model understands English best; the description could not be translated, so it was given as written.',
    temporary: 'Pictures are not made in a temporary conversation, because a picture is kept as a file. Start an ordinary conversation, or use Files → Create a picture.',
    unavailable: (r: string) => `The picture generator is set up but cannot run right now: ${r}`,
    open: 'Open in Files',
    translating: 'Translating the description for the picture model…',
  },
  et: {
    making: (d: string) => `Teen pildi: *${d}*\n\nSelle joonistab selles arvutis pildigeneraator; tavaliselt võtab see poolest minutist mõne minutini ja pilt ilmub siia alla, kui see on valmis.`,
    translated: (e: string) => `Pildimudel saab aru inglise keelest, seepärast anti talle: „${e}“.`,
    untranslated: 'Pildimudel saab kõige paremini aru inglise keelest; kirjeldust ei õnnestunud tõlkida, seepärast anti see nii, nagu kirjutasid.',
    temporary: 'Ajutises vestluses pilte ei tehta, sest pilt jääb alles failina. Alusta tavalist vestlust või kasuta Failid → Loo pilt.',
    unavailable: (r: string) => `Pildigeneraator on seadistatud, kuid ei saa praegu töötada: ${r}`,
    open: 'Ava failides',
    translating: 'Tõlgin kirjelduse pildimudeli jaoks…',
  },
} as const;

/**
 * Tried on the owner's PC with qwen3.5:4b, qwen2.5-coder:7b and gemma4:12b:
 * given the description alone ("punasest puumajast lumises metsas"), all
 * three lost the house; given the whole request with this instruction and
 * these examples, qwen3.5:4b translated five test requests correctly.
 * A spot check, not a measurement; the reply always shows the English text.
 */
const TRANSLATE_SYSTEM = [
  'The user message, in Estonian, asks for a picture. Translate what the picture should show into English for an image generator.',
  'Translate word for word in meaning: keep every thing the message names, add nothing it does not say (no weather, mood, colours or details of your own).',
  'Answer with one line: only the English scene, no quotes, no explanation.',
  'Examples:',
  'tee pilt koerast rannas -> a dog on a beach',
  'joonista lendav siga linna kohal -> a flying pig above a city',
  'loo pilt, kus laps sõidab jalgrattaga -> a child riding a bicycle',
].join('\n');

/** One short local model call; undefined when no local model can do it or the answer is unusable. */
async function translateToEnglish(deps: ChatTurnDeps, message: string, signal: AbortSignal | undefined): Promise<string | undefined> {
  // The whole request, not the extracted words: Estonian case endings ("punasest puumajast") are read correctly only in it.
  const request: HistoryMessage = { id: 'picture-request', role: 'user', content: message };
  let model;
  try {
    model = deps.route([{ role: 'user', content: message }], { localOnly: true, minContextWindow: 1024 }).model;
  } catch (error) {
    if (error instanceof NoCapableModelError) return undefined;
    throw error;
  }
  let prepared: PreparedModelCall = { contextWindow: model.contextWindow, notes: [] };
  if (deps.prepare) {
    try {
      prepared = await deps.prepare(model, 1024);
    } catch {
      return undefined;
    }
  }
  const context = assembleContext({ contextWindow: Math.min(prepared.contextWindow, 4096), systemPrompt: TRANSLATE_SYSTEM, history: [request], desiredOutputTokens: 160 });
  const abort = new AbortController();
  const onAbort = () => abort.abort();
  signal?.addEventListener('abort', onAbort, { once: true });
  const timer = setTimeout(() => abort.abort(), Math.min(deps.stallTimeoutMs, 120_000));
  let text = '';
  try {
    for await (const chunk of deps.chat(model, {
      model: model.id,
      messages: context.messages as Message[],
      options: {
        signal: abort.signal,
        temperature: 0,
        contextWindow: prepared.contextWindow,
        maxTokens: 160,
        ...(prepared.threads ? { threads: prepared.threads } : {}),
        ...(prepared.keepAliveSeconds !== undefined ? { keepAliveSeconds: prepared.keepAliveSeconds } : {}),
        ...(model.features?.includes('thinking') ? { think: false } : {}),
      },
    })) {
      if (chunk.delta) text += chunk.delta;
      if (chunk.done) break;
    }
  } catch (error) {
    deps.recordFailure?.(model, error);
    return undefined;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
  }
  const line = text
    .replace(/<think>[\s\S]*?<\/think>/g, '')
    .trim()
    .split(/\r?\n/)[0]
    ?.replace(/^["“„']+|["”“']+$/g, '')
    .trim();
  if (!line || line.length > 600 || detectLanguage(line).language === 'et') return undefined;
  deps.recordSuccess?.(model, {});
  return line;
}

export function createPictureTurnHandler(services: PictureTurnServices): PictureTurnHandler {
  const now = services.now ?? Date.now;
  return async function* handle(input) {
    const latest = input.history[input.history.length - 1];
    if (!latest || latest.role !== 'user') return false;
    const request: PictureRequest | undefined = detectPictureRequest(latest.content);
    if (!request) return false;
    const state = await services.availability();
    if (!state) return false;

    const lang: Lang = request.language === 'et' || detectLanguage(latest.content).language === 'et' ? 'et' : 'en';
    const t = TEXT[lang];
    const persist = (content: string): string => {
      const id = randomUUID();
      const at = now();
      input.deps.db.transaction((tx) => {
        tx.insert(messagesTable)
          .values({ id, conversationId: input.conversationId, role: 'assistant', content, model: null, provider: null, category: PICTURE_CATEGORY, tier: null, escalated: false, status: null, createdAt: at, parentId: latest.id })
          .run();
        tx.update(conversationsTable).set({ updatedAt: at }).where(eq(conversationsTable.id, input.conversationId)).run();
      });
      return id;
    };
    const reply = function* (text: string): Generator<ChatStreamEvent> {
      yield { type: 'delta', text };
      yield { type: 'done', messageId: persist(text), status: 'complete' };
    };

    if (services.temporary(input.conversationId)) {
      yield* reply(t.temporary);
      return true;
    }
    if (!state.available) {
      yield* reply(t.unavailable(state.reason ?? ''));
      return true;
    }

    let prompt = request.description;
    let note = '';
    if (detectLanguage(request.description).language === 'et' || request.language === 'et') {
      yield { type: 'status', message: t.translating };
      const english = await translateToEnglish(input.deps, latest.content, input.signal);
      if (input.signal?.aborted) {
        yield { type: 'stopped' };
        return true;
      }
      if (english) {
        prompt = english;
        note = t.translated(english);
      } else {
        note = t.untranslated;
      }
    }

    const projectId = services.projectId(input.conversationId);
    const id = services.enqueue({
      prompt: prompt.slice(0, 2000),
      width: 512,
      height: 512,
      seed: Math.floor(Math.random() * 2 ** 31),
      conversationId: input.conversationId,
      ...(projectId ? { projectId } : {}),
    });
    const text = [t.making(request.description), note, `[${t.open}](${PICTURE_LINK(id)})`].filter(Boolean).join('\n\n');
    yield* reply(text);
    return true;
  };
}
