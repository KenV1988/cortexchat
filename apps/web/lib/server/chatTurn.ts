import { randomUUID } from 'node:crypto';
import {
  NoCapableModelError,
  checkCitations,
  checkReplyLanguage,
  classify,
  decideThinking,
  describeLocator,
  estimateMessageTokens,
  estimateTokens,
  providerErrorKind,
  renderExactAnswer,
  replyLanguageCorrection,
  replyLanguageInstruction,
  resolveReplyLanguage,
  type Category,
  type ReplyLanguage,
  type ReplyLanguageCode,
  type ReplyLanguagePreference,
  type EvidenceSource,
  type ChatParams,
  type IntelligenceMode,
  type MemoryItem,
  type Message,
  type ModelInfo,
  type ProviderErrorKind,
  type RouteOptions,
  type RoutingDecision,
  type StreamChunk,
  type StreamTiming,
} from '@cortexchat/core';
import { conversations as conversationsTable, listConversationMessages, messages as messagesTable, type Db } from '@cortexchat/db';
import { assembleContext, type ContextReport, type HistoryMessage } from '@cortexchat/memory';
import { eq } from 'drizzle-orm';
import type { ArtifactTurnHandler } from './artifactRevision';
import type { PictureTurnHandler } from './pictureTurn';
import { EVIDENCE_RULES, NO_EVIDENCE_RULE, type TurnDocumentSource, type TurnDocuments } from './documentTurn';
import type { TurnMemory, TurnMemoryContext, UsedMemory } from './memoryTurn';

/** A source as the client shows it: what was supplied under a marker and whether the reply cited it. */
export interface ReplySource {
  n: number;
  kind: string;
  title: string;
  /** Where in the source: "page 3", "sheet Q1, rows 2–40"… Empty when the source has no such position. */
  where: string;
  snippet: string;
  cited: boolean;
  documentId?: string;
  url?: string;
}

/**
 * One assistant turn, end to end, with every dependency injected so the
 * whole pipeline is testable without Next, a network or a real model:
 * wait for an inference slot -> route -> check memory -> retrieve memory ->
 * assemble a context that fits -> stream -> (Deep Think: one review pass) ->
 * persist (including partial replies) -> hand off background work.
 */

export type ChatStreamEvent =
  | {
      type: 'meta';
      routing: {
        model: string;
        provider: string;
        local: boolean;
        category: string;
        tier: string;
        confidence: number;
        escalated: boolean;
        reasoning: string[];
        mode?: IntelligenceMode;
        language?: 'et' | 'en' | 'unknown';
        /** The language the reply was asked for, decided by the application (core `resolveReplyLanguage`), and why. */
        replyLanguage?: { language: ReplyLanguageCode; reason: ReplyLanguage['reason']; translateTo?: ReplyLanguageCode };
        /** True when the user picked the model by hand. */
        explicit?: boolean;
        /** Something the user should know about this choice (e.g. their model could not be used). */
        notice?: string;
      };
    }
  | {
      type: 'context';
      notes: string[];
      promptTokens: number;
      contextWindow: number;
      /** Long-term memory that is really in this prompt. Absent when none was supplied. */
      memory?: { used: UsedMemory[]; recalledMessages: number; project?: string };
      /** Document excerpts that are really in this prompt (count), and how the attached pictures reach the model. */
      documents?: { supplied: number; images?: { count: number; seenByModel: boolean } };
    }
  /**
   * The evidence supplied to this reply under citation markers, after the
   * reply was checked: `cited` is set from the reply's own text, and
   * `removedMarkers` lists markers the model wrote that match nothing supplied.
   */
  | { type: 'sources'; sources: ReplySource[]; removedMarkers: number[] }
  /** An explicit memory instruction in the user's message was carried out (or refused). */
  | { type: 'memory'; action: string; count: number; reason?: string }
  /** Progress that is not part of the answer: waiting for a slot, retrying with less memory, checking a draft. */
  | { type: 'status'; message: string }
  /** Reasoning text produced by a thinking model. Shown apart from the answer; never invented by the app. */
  | { type: 'thinking'; text: string }
  /** The text shown so far was a draft; discard it. The final answer follows as deltas. */
  | { type: 'revision' }
  | { type: 'delta'; text: string }
  | {
      type: 'done';
      messageId: string;
      /** 'complete', or 'partial' when the reply was cut short (length limit, interrupted stream). */
      status: 'complete' | 'partial';
      note?: string;
      usage?: { promptTokens: number; completionTokens: number };
      /** Measured for this reply. */
      performance?: { ttftMs?: number; tokensPerSecond?: number; totalMs: number; loadMs?: number };
      /** Deep Think only: what the single review pass did. */
      review?: 'unchanged' | 'revised' | 'skipped' | 'failed';
    }
  | {
      type: 'error';
      message: string;
      /** Set when some of the reply had already arrived and was saved. */
      partialMessageId?: string;
    }
  | { type: 'stopped'; partialMessageId?: string };

/** What the resource guard decided for one model call. */
export interface PreparedModelCall {
  contextWindow: number;
  threads?: number;
  keepAliveSeconds?: number;
  notes: string[];
}

export interface CallMeasurementInput {
  tokensPerSecond?: number;
  ttftMs?: number;
  loadMs?: number;
  /** Real prompt tokens divided by our estimate. */
  tokenRatio?: number;
}

export interface ChatTurnDeps {
  db: Db;
  route(messages: Message[], options: RouteOptions): RoutingDecision;
  chat(model: ModelInfo, params: ChatParams): AsyncIterable<StreamChunk>;
  /**
   * Long-term memories relevant to the latest message (simple lookup). Used
   * only when `memory` is not supplied. Must not throw for an unavailable embedding backend.
   */
  retrieveMemories?(query: string): Promise<MemoryItem[]>;
  /** Long-term memory for the turn: commands, recall under the conversation's privacy mode, usage records, extraction hand-off. */
  memory?: Pick<TurnMemory, 'handleCommand' | 'recall' | 'recordUse' | 'afterTurn'>;
  /** Current summary of the conversation and how far it reaches. */
  getSummary(conversationId: string, ordered: Array<{ id: string; createdAt: number }>): { text: string; coversThroughIndex: number };
  /** Queue summarization of everything up to and including this message. Must not block. */
  enqueueSummarization(job: { conversationId: string; throughMessageId: string; allowCloud: boolean }): void;
  systemPrompt: string;
  /** Guidance appended to "no model available" errors. */
  setupGuidance: string;
  /** Abort the model call if no output arrives for this long. */
  stallTimeoutMs: number;
  now?: () => number;
  /**
   * Waits for an inference slot; resolves with the function that releases
   * it. Rejects if `signal` fires while waiting. Absent: no queueing.
   */
  acquireSlot?(signal: AbortSignal | undefined): Promise<() => void>;
  /**
   * Resource check before a model is used: sizes the context window to the
   * memory budget, makes room, or throws when the model cannot be loaded.
   * Absent: the model's registry window is used as is.
   */
  prepare?(model: ModelInfo, neededTokens: number, contextOverride?: number): Promise<PreparedModelCall>;
  /** Real-to-estimated token ratio learned for this model (>= 1). Absent: 1. */
  tokenScale?(model: ModelInfo): number;
  recordSuccess?(model: ModelInfo, measurement: CallMeasurementInput): void;
  /** Records a failed call and returns its kind. */
  recordFailure?(model: ModelInfo, error: unknown): ProviderErrorKind;
  /** Document evidence for the turn. Absent: the conversation has no document features. */
  documents?: Pick<TurnDocumentSource, 'gather' | 'record'>;
  /** True when this model can really be sent a picture (the model accepts images and its adapter sends them). Absent: none can. */
  acceptsImages?(model: ModelInfo): boolean;
  /** Revises a file generated in this conversation when the latest message asks for that (artifactRevision.ts). Absent: never. */
  artifactRevision?: ArtifactTurnHandler;
  /** Makes a picture when the latest message asks for one and a picture generator is set up (pictureTurn.ts). Absent: never. */
  pictures?: PictureTurnHandler;
}

export interface ChatTurnParams {
  conversationId: string;
  signal?: AbortSignal;
  mode?: IntelligenceMode;
  /** Model the user picked for this turn (`provider:id`). */
  explicitModel?: string;
  /** Hosted models are off limits for this turn. */
  localOnly?: boolean;
  /** Knowledge collections the user switched on for this turn. */
  collectionIds?: string[];
  /** The user's reply-language setting. Absent: automatic. */
  replyLanguage?: ReplyLanguagePreference;
  /** Used for the reply only when nothing in the conversation shows a language (automatic mode). Absent: English. */
  fallbackLanguage?: ReplyLanguageCode;
}

/** Shown while a reply in the wrong language is written again (the client translates it). */
const REWRITE_STATUS: Record<ReplyLanguageCode, string> = {
  et: 'Rewriting the reply in Estonian…',
  en: 'Rewriting the reply in English…',
};
/** Notes for a reply that was not in the language asked for (the client translates them). */
export const LANGUAGE_REWRITTEN_NOTE = 'The first reply was in another language and was written again once.';
export const LANGUAGE_UNFIXED_NOTE = 'This reply may not be in the language asked for; one automatic rewrite did not fix it.';

/** Room planned for one picture in the model's window. Real cost depends on the model; this is a deliberate over-estimate for small pictures. */
const IMAGE_TOKENS = 800;
const MEMORY_LIMIT = 5;
/** Upper bound on prompt size even for very large windows: keeps latency predictable. */
const MAX_INPUT_TOKENS = 32_000;
const MIN_REPLY_TOKENS = 512;
/** Reply room asked for in Deep Think mode. */
const DEEP_OUTPUT_TOKENS = 4096;
/** At most this many model attempts per turn (first try, a retry with less context, one other model). */
const MAX_ATTEMPTS = 3;
const MIN_CONTEXT = 2048;
/** How long to wait for a slot before telling the user they are queued. */
const QUEUE_NOTICE_MS = 400;

/** Deep Think reviews its draft once for these kinds of request, where a second look catches real errors. */
const REVIEWED_CATEGORIES: ReadonlySet<Category> = new Set<Category>([
  'complex_reasoning',
  'programming',
  'math',
  'planning',
  'research',
  'document_analysis',
  'multi_agent_task',
]);
const TRIVIAL_CATEGORIES: ReadonlySet<Category> = new Set<Category>(['greeting', 'small_talk']);

const REVIEW_INSTRUCTION =
  'Check your answer above carefully: facts, logic, calculations, code, and whether anything the request asked for is missing. ' +
  'If the answer is correct and complete, reply with exactly: OK\n' +
  'Otherwise reply with the full corrected answer only, in the language of the request, without mentioning this check.';
const REVIEW_OK = /^\s*["'`*]*ok["'`*]*[.!]?\s*$/i;

/** Shown with a reply the application wrote from stored memory (the client translates it). */
export const EXACT_ANSWER_NOTE = 'Answered by the application from your saved memory, word for word; no model was used.';

class TurnAbort extends Error {}

interface StreamOutcome {
  text: string;
  usage?: { promptTokens: number; completionTokens: number };
  sawTerminalChunk: boolean;
  finishReason?: StreamChunk['finishReason'];
  failure?: unknown;
  abortReason?: 'client' | 'stall';
  ttftMs?: number;
  totalMs: number;
  timing?: StreamTiming;
  /** Reasoning reached its share of the reply budget before any answer text, and the call was stopped. */
  reasoningCut?: boolean;
}

/** Characters per token assumed when measuring streamed reasoning against its budget. */
const REASONING_CHARS_PER_TOKEN = 4;

function noModelMessage(error: NoCapableModelError, guidance: string): string {
  const names = error.blocked.join(', ');
  switch (error.reason) {
    case 'resources':
      return (
        `No installed model fits the memory this computer has free right now (${names}). ` +
        'Close other programs, install a smaller model, or lower the memory reserve in Settings → Performance.'
      );
    case 'unhealthy':
      return (
        `${names} failed repeatedly and is paused for a few minutes so it does not keep straining your computer. ` +
        'Settings → Models shows the error and lets you test the model again.'
      );
    case 'privacy':
      return `Private mode is on, so hosted models (${names}) are not used, and no local model is available. ${guidance}`;
    default:
      return `No AI model is available right now. ${guidance}`;
  }
}

export async function* runChatTurn(deps: ChatTurnDeps, params: ChatTurnParams): AsyncGenerator<ChatStreamEvent> {
  // ---- One inference at a time: wait for a slot before anything is loaded ----
  let release: (() => void) | undefined;
  if (deps.acquireSlot) {
    const pending = deps.acquireSlot(params.signal).then(
      (r) => ({ ok: true as const, release: r }),
      (error: unknown) => ({ ok: false as const, error }),
    );
    let timer: ReturnType<typeof setTimeout> | undefined;
    const waited = await Promise.race([
      pending,
      new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), QUEUE_NOTICE_MS);
      }),
    ]);
    if (timer) clearTimeout(timer);
    if (waited === null) yield { type: 'status', message: 'Waiting for another request to finish…' };
    const slot = waited ?? (await pending);
    if (!slot.ok) {
      if (params.signal?.aborted) {
        yield { type: 'stopped' };
        return;
      }
      throw slot.error;
    }
    release = slot.release;
  }
  try {
    yield* runTurn(deps, params);
  } finally {
    release?.();
  }
}

async function* runTurn(deps: ChatTurnDeps, params: ChatTurnParams): AsyncGenerator<ChatStreamEvent> {
  const now = deps.now ?? Date.now;
  const { conversationId } = params;

  const rows = listConversationMessages(deps.db, conversationId).filter((r) => r.role !== 'system');
  const history: HistoryMessage[] = rows.map((r) => ({ id: r.id, role: r.role as Message['role'], content: r.content }));
  const latest = history[history.length - 1];
  if (!latest || latest.role !== 'user') {
    yield { type: 'error', message: 'There is no message to reply to.' };
    return;
  }

  // ---- Reply language: decided by the application from the user's messages and setting, then told to the model ----
  const replyLanguage: ReplyLanguage = resolveReplyLanguage({
    latest: latest.content,
    earlier: history.slice(0, -1).flatMap((m) => (m.role === 'user' ? [m.content] : [])),
    preference: params.replyLanguage ?? 'auto',
    ...(params.fallbackLanguage ? { fallback: params.fallbackLanguage } : {}),
  });

  // ---- A request for a picture: queued as a job, the reply is written by the application ----
  if (deps.pictures) {
    const handled: boolean = yield* deps.pictures({ deps, conversationId, history, ...(params.signal ? { signal: params.signal } : {}) });
    if (handled) return;
  }

  // ---- A request to change a file generated in this conversation: a new version from a revised specification ----
  if (deps.artifactRevision) {
    const handled: boolean = yield* deps.artifactRevision({ deps, conversationId, history, rows, localOnly: params.localOnly === true, ...(params.mode ? { mode: params.mode } : {}), ...(params.explicitModel ? { explicitModel: params.explicitModel } : {}), ...(params.signal ? { signal: params.signal } : {}) });
    if (handled) return;
  }

  // ---- Cancellation and stall detection, shared by every model call of the turn ----
  const abort = new AbortController();
  let abortReason: 'client' | 'stall' | undefined;
  const onClientAbort = () => {
    abortReason ??= 'client';
    abort.abort(new TurnAbort('client'));
  };
  if (params.signal?.aborted) onClientAbort();
  params.signal?.addEventListener('abort', onClientAbort, { once: true });
  let stallTimer: ReturnType<typeof setTimeout> | undefined;
  const armStallTimer = () => {
    if (stallTimer) clearTimeout(stallTimer);
    stallTimer = setTimeout(() => {
      abortReason ??= 'stall';
      abort.abort(new TurnAbort('stall'));
    }, deps.stallTimeoutMs);
  };
  const disarmStallTimer = () => {
    if (stallTimer) clearTimeout(stallTimer);
    stallTimer = undefined;
  };

  /**
   * One model call. `onDelta` decides what the user sees; reasoning text is
   * reported as `thinking` events and never mixed into the answer.
   */
  async function* streamOnce(
    model: ModelInfo,
    messages: Message[],
    options: ChatParams['options'],
    onDelta: (text: string) => ChatStreamEvent[],
    /** Stop the call when reasoning passes this many tokens, or runs this long, while no answer text has arrived. */
    reasoningLimit?: { tokens: number; ms: number },
  ): AsyncGenerator<ChatStreamEvent, StreamOutcome> {
    const startedAt = now();
    const outcome: StreamOutcome = { text: '', sawTerminalChunk: false, totalMs: 0 };
    // Its own controller, so stopping runaway reasoning ends this call, not the turn.
    const call = new AbortController();
    let reasoningChars = 0;
    // Measured from the first reasoning text, so loading the model does not count against it.
    let reasoningStartedAt: number | undefined;
    try {
      armStallTimer();
      const stream = deps.chat(model, { model: model.id, messages, options: { ...options, signal: AbortSignal.any([abort.signal, call.signal]) } });
      for await (const chunk of stream) {
        if (abort.signal.aborted) break;
        armStallTimer();
        if (chunk.thinking) {
          yield { type: 'thinking', text: chunk.thinking };
          reasoningChars += chunk.thinking.length;
          reasoningStartedAt ??= now();
          if (reasoningLimit !== undefined && !outcome.text && (reasoningChars / REASONING_CHARS_PER_TOKEN > reasoningLimit.tokens || now() - reasoningStartedAt > reasoningLimit.ms)) {
            outcome.reasoningCut = true;
            call.abort();
            break;
          }
        }
        if (chunk.delta) {
          if (outcome.ttftMs === undefined) outcome.ttftMs = now() - startedAt;
          outcome.text += chunk.delta;
          for (const event of onDelta(chunk.delta)) yield event;
        }
        if (chunk.usage) outcome.usage = chunk.usage;
        if (chunk.timing) outcome.timing = chunk.timing;
        if (chunk.finishReason) outcome.finishReason = chunk.finishReason;
        if (chunk.done) {
          outcome.sawTerminalChunk = true;
          break;
        }
      }
    } catch (err) {
      if (!outcome.reasoningCut) outcome.failure = err;
    } finally {
      disarmStallTimer();
    }
    outcome.totalMs = now() - startedAt;
    if (abortReason) outcome.abortReason = abortReason;
    return outcome;
  }

  try {
    // ---- Route on what this request needs, not on the conversation's lifetime size ----
    // ---- An explicit memory instruction ("remember…", "forget…") is carried out before anything else ----
    let commandNote = '';
    if (deps.memory) {
      try {
        const outcome = deps.memory.handleCommand({ conversationId, messageId: latest.id, text: latest.content });
        if (outcome) {
          commandNote = outcome.note;
          yield { type: 'memory', action: outcome.action, count: outcome.count, ...(outcome.reason ? { reason: outcome.reason } : {}) };
        }
      } catch (err) {
        console.warn('[chat] memory command failed:', err instanceof Error ? err.message : err);
        commandNote = 'The user asked for a memory operation, but it failed and NOTHING was changed. Say so plainly.';
      }
    }

    // What memory adds to the prompt depends on the request and on whether the
    // model is hosted (a hosted model never receives sensitive memories) — not
    // on which model it is. Looked up at most once per kind.
    // Only a message that really matched a greeting or small-talk pattern skips the
    // search. "small talk" is also the classifier's fallback for any short message it
    // could not place ("How is the newsletter sent?"), and those are real questions.
    const verdict = classify([{ role: 'user', content: latest.content }]);
    const trivial = TRIVIAL_CATEGORIES.has(verdict.category) && verdict.confidence > 0.4;
    const windowStartsAt = rows[Math.max(rows.length - 10, 0)]?.createdAt;
    const recalled = new Map<boolean, TurnMemoryContext>();
    const recallFor = async (hosted: boolean): Promise<TurnMemoryContext | undefined> => {
      if (!deps.memory) return undefined;
      let value = recalled.get(hosted);
      if (!value) {
        value = await deps.memory.recall({
          conversationId,
          text: latest.content,
          trivial,
          hosted,
          ...(windowStartsAt !== undefined ? { windowStartsAt } : {}),
          commandHandled: commandNote !== '',
        });
        recalled.set(hosted, value);
      }
      return value;
    };
    const localMemory = await recallFor(false);

    // ---- Document evidence: attachments and the collections this conversation may read ----
    // Gathered once per kind of model, like memory: a hosted model is not
    // given project collections the user did not pick for this message.
    const gathered = new Map<boolean, TurnDocuments>();
    const documentsFor = async (hosted: boolean): Promise<TurnDocuments | undefined> => {
      if (!deps.documents) return undefined;
      let value = gathered.get(hosted);
      if (!value) {
        try {
          value = await deps.documents.gather({
            conversationId,
            messageId: latest.id,
            text: latest.content,
            hosted,
            trivial,
            ...(params.collectionIds?.length ? { collectionIds: params.collectionIds } : {}),
            signal: abort.signal,
          });
        } catch (err) {
          // A failed search must not cost the user their reply; it is said openly instead.
          console.warn('[chat] document search failed:', err instanceof Error ? err.message : err);
          value = { sources: [], inScope: false, notes: ['The documents of this conversation could not be searched for this reply.'], images: [] };
        }
        gathered.set(hosted, value);
      }
      return value;
    };
    const localDocuments = await documentsFor(false);
    if (abort.signal.aborted) {
      yield { type: 'stopped' };
      return;
    }
    const turnImages = localDocuments?.images ?? [];

    // ---- A request for one exact stored value that memory clearly answers: the application replies with the stored text ----
    // Small local models change codes, numbers and addresses when they retell them, so no model is called here.
    // Attached files or pictures make the question about them; a memory command makes it about memory itself.
    const exact = localMemory?.exact;
    if (exact && exact.decision.kind !== 'none' && !commandNote && !(localDocuments?.sources.length) && turnImages.length === 0) {
      const text = renderExactAnswer(exact.decision, exact.request.language);
      const messageId = randomUUID();
      const at = now();
      deps.db.transaction((tx) => {
        tx.insert(messagesTable)
          .values({ id: messageId, conversationId, role: 'assistant', content: text, model: null, provider: null, category: 'memory_recall', tier: null, escalated: false, status: null, createdAt: at, parentId: latest.id })
          .run();
        tx.update(conversationsTable).set({ updatedAt: at }).where(eq(conversationsTable.id, conversationId)).run();
      });
      deps.memory?.recordUse(messageId, exact.used);
      yield { type: 'context', notes: localMemory?.notes ?? [], promptTokens: 0, contextWindow: 0, memory: { used: exact.used, recalledMessages: 0, ...(localMemory?.project ? { project: localMemory.project.name } : {}) } };
      yield { type: 'delta', text };
      yield { type: 'done', messageId, status: 'complete', note: EXACT_ANSWER_NOTE, performance: { totalMs: Math.max(0, now() - at) } };
      return;
    }

    const baseSystemPrompt = [deps.systemPrompt, ...(localMemory?.systemAdditions ?? []), ...(commandNote ? [commandNote] : []), replyLanguageInstruction(replyLanguage)].join('\n\n');
    /** The system text for one attempt: the base plus what is true about the evidence and pictures this model gets. */
    const systemFor = (documents: TurnDocuments | undefined, seesImages: boolean): string => {
      const parts = [baseSystemPrompt];
      if (documents?.inScope) parts.push(documents.sources.length ? EVIDENCE_RULES : NO_EVIDENCE_RULE);
      if (turnImages.length && !seesImages) {
        parts.push(
          `The user attached ${turnImages.length === 1 ? 'a picture' : `${turnImages.length} pictures`} (${turnImages.map((i) => i.filename).join(', ')}). ` +
            'You CANNOT see pictures. At most, text recognised in them by OCR is supplied as a document excerpt; it may be incomplete or wrong. ' +
            'Say plainly that you cannot see the picture itself; do not describe its appearance, layout, colours or anything that is not in the recognised text.',
        );
      }
      return parts.join('\n\n');
    };
    const systemPrompt = systemFor(localDocuments, false);

    const irreducible = estimateTokens(systemPrompt) + estimateMessageTokens(latest) + 64 + turnImages.length * IMAGE_TOKENS;
    const neededWindow = Math.ceil(irreducible / 0.9) + MIN_REPLY_TOKENS;
    const excluded: string[] = [];
    let contextOverride: number | undefined;
    let recoveringLocally = false;
    let lastFailure = '';
    /** Set while the same model is retried with a smaller window. */
    let pinned: string | undefined;

    // Memory retrieval and the summary do not depend on the model; do them once.
    const ownSummaryId = `summary:${conversationId}`;
    let memories: MemoryItem[] | undefined;
    const summary = deps.getSummary(conversationId, rows);

    for (let attempt = 1; ; attempt++) {
      let routing: RoutingDecision;
      try {
        routing = deps.route(history, {
          minContextWindow: neededWindow,
          ...(params.mode ? { mode: params.mode } : {}),
          ...(pinned ? { explicitModel: pinned } : params.explicitModel && excluded.length === 0 ? { explicitModel: params.explicitModel } : {}),
          // A local model that failed is only ever replaced by another local model:
          // a failure must not become a silent move to a hosted one.
          ...(params.localOnly || recoveringLocally ? { localOnly: true } : {}),
          ...(excluded.length ? { excludeModels: excluded } : {}),
          ...(turnImages.length && deps.acceptsImages ? { requirement: { label: 'image input', test: (m: ModelInfo) => deps.acceptsImages!(m) } } : {}),
        });
      } catch (err) {
        if (err instanceof NoCapableModelError) {
          yield {
            type: 'error',
            message: lastFailure
              ? `${lastFailure} No other local model is available to try instead.`
              : noModelMessage(err, deps.setupGuidance),
          };
          return;
        }
        throw err;
      }
      const model = routing.model;
      const modelKey = `${model.provider}:${model.id}`;

      yield {
        type: 'meta',
        routing: {
          model: model.id,
          provider: model.provider,
          local: model.local,
          category: routing.category,
          tier: routing.tier,
          confidence: routing.confidence,
          escalated: routing.escalated,
          reasoning: pinned ? [...routing.reasoning.filter((r) => !r.startsWith('the user selected')), 'retrying the same model with less memory'] : routing.reasoning,
          ...(routing.mode ? { mode: routing.mode } : {}),
          ...(routing.language ? { language: routing.language } : {}),
          replyLanguage: { language: replyLanguage.language, reason: replyLanguage.reason, ...(replyLanguage.translateTo ? { translateTo: replyLanguage.translateTo } : {}) },
          ...(routing.explicit && !pinned ? { explicit: true } : {}),
          ...(routing.notice ? { notice: routing.notice } : {}),
        },
      };

      // ---- Resource check: may shrink the window, make room, or refuse ----
      let prepared: PreparedModelCall = { contextWindow: contextOverride ?? model.contextWindow, notes: [] };
      if (deps.prepare) {
        try {
          prepared = await deps.prepare(model, neededWindow, contextOverride);
        } catch (err) {
          deps.recordFailure?.(model, err);
          lastFailure = err instanceof Error ? err.message : `${model.id} could not be prepared.`;
          if (attempt < MAX_ATTEMPTS && !abort.signal.aborted) {
            excluded.push(modelKey);
            contextOverride = undefined;
            pinned = undefined;
            recoveringLocally = recoveringLocally || model.local;
            yield { type: 'status', message: `${model.id} cannot be loaded right now; trying another model.` };
            continue;
          }
          yield { type: 'error', message: lastFailure.slice(0, 600) };
          return;
        }
      }

      // ---- Assemble a context that fits the window the model will really get ----
      const turnMemory = await recallFor(!model.local);
      const turnDocuments = await documentsFor(!model.local);
      const seesImages = turnImages.length > 0 && deps.acceptsImages?.(model) === true;
      const evidence: EvidenceSource[] = turnDocuments?.sources ?? [];
      if (!deps.memory) memories ??= ((await deps.retrieveMemories?.(latest.content)) ?? []).filter((m) => m.id !== ownSummaryId).slice(0, MEMORY_LIMIT);
      const scale = Math.min(Math.max(deps.tokenScale?.(model) ?? 1, 1), 1.6);
      const deep = routing.mode === 'deep' && !TRIVIAL_CATEGORIES.has(routing.category);
      const thinking = decideThinking({ ...(routing.mode ? { mode: routing.mode } : {}), category: verdict.category, confidence: verdict.confidence, estimatedTokens: verdict.estimatedTokens });
      const context = assembleContext({
        // Our token estimate runs low for some tokenizers; plan against a
        // correspondingly smaller window so the real prompt still fits.
        contextWindow: Math.floor(prepared.contextWindow / scale) - (seesImages ? turnImages.length * IMAGE_TOKENS : 0),
        systemPrompt: systemFor(turnDocuments, seesImages),
        history,
        ...(evidence.length
          ? {
              documents: evidence.map((source) => ({
                title: `[S${source.n}] ${source.title}${source.locator && describeLocator(source.locator) ? ` (${describeLocator(source.locator)})` : ''}`,
                content: source.snippet,
              })),
            }
          : {}),
        summary,
        ...(memories ? { memories } : {}),
        ...(turnMemory ? { memoryContext: turnMemory.context } : {}),
        maxInputTokens: MAX_INPUT_TOKENS,
        ...(deep ? { desiredOutputTokens: DEEP_OUTPUT_TOKENS } : {}),
      });
      const report: ContextReport = context.report;
      // The assembler places a prefix of the offered evidence; only that prefix can be cited.
      const supplied = evidence.slice(0, report.documentsIncluded);
      const promptMessages: Message[] = seesImages
        ? context.messages.map((m, i) => (i === context.messages.length - 1 && m.role === 'user' ? { ...m, images: turnImages.map((image) => image.base64) } : m))
        : context.messages;
      const imageNotes = turnImages.length
        ? [
            seesImages
              ? `${turnImages.length} attached picture(s) were sent to ${model.id}, which accepts images.`
              : `${model.id} cannot see pictures: only text recognised in the attached picture(s) by OCR was supplied.`,
          ]
        : [];
      const evidenceNotes =
        evidence.length > supplied.length ? [`${evidence.length - supplied.length} of ${evidence.length} document excerpts did not fit this model's context window and were left out.`] : [];

      // Only what the assembler really placed in the prompt counts as used.
      const usedMemories: UsedMemory[] = report.memoryIdsIncluded.flatMap((id) => {
        const memory = turnMemory?.offered.get(id);
        return memory ? [memory] : [];
      });
      yield {
        type: 'context',
        notes: [...prepared.notes, ...report.notes, ...(turnMemory?.notes ?? []), ...(turnDocuments?.notes ?? []), ...evidenceNotes, ...imageNotes],
        promptTokens: report.totalTokens,
        contextWindow: prepared.contextWindow,
        ...(usedMemories.length > 0 || report.recalledMessageIds.length > 0
          ? { memory: { used: usedMemories, recalledMessages: report.recalledMessageIds.length, ...(turnMemory?.project ? { project: turnMemory.project.name } : {}) } }
          : {}),
        ...(supplied.length > 0 || turnImages.length > 0
          ? { documents: { supplied: supplied.length, ...(turnImages.length ? { images: { count: turnImages.length, seenByModel: seesImages } } : {}) } }
          : {}),
      };

      const thinks = model.features?.includes('thinking') === true;
      const callOptions: ChatParams['options'] = {
        // Local runtimes allocate exactly this window, so the reply must be
        // kept inside the reserve; hosted APIs manage their own limits.
        ...(model.local
          ? { contextWindow: prepared.contextWindow, maxTokens: Math.floor(Math.max(report.plan.reservedOutput, MIN_REPLY_TOKENS) * scale) }
          : {}),
        ...(prepared.threads ? { threads: prepared.threads } : {}),
        ...(prepared.keepAliveSeconds !== undefined ? { keepAliveSeconds: prepared.keepAliveSeconds } : {}),
        // Reasoning is decided by the app for every request (decideThinking), never left to the model's default.
        ...(thinks ? { think: thinking.think } : {}),
      };
      const replyBudget = callOptions.maxTokens;
      const reasoningLimit = thinks && thinking.think && replyBudget ? { tokens: Math.floor(replyBudget * thinking.budgetShare), ms: thinking.maxReasoningMs } : undefined;

      // ---- Stream the reply ----
      let draft: StreamOutcome = yield* streamOnce(model, promptMessages, callOptions, (text) => [{ type: 'delta', text }], reasoningLimit);
      // Reasoning that used its budget, or a reply that is reasoning only, is not an answer: ask once more, directly.
      let reasoningNote: string | undefined;
      if (thinks && thinking.think && !draft.abortReason && !draft.failure && !draft.text.trim()) {
        yield { type: 'status', message: 'The reasoning used its share of the reply budget without an answer; answering directly.' };
        draft = yield* streamOnce(model, promptMessages, { ...callOptions, think: false }, (text) => [{ type: 'delta', text }]);
        reasoningNote = 'The model reasoned until its budget ran out, so this answer was given without reasoning.';
      }
      let fullText = draft.text;

      // ---- Recovery: nothing arrived and the failure is one a smaller footprint can fix ----
      if (draft.failure && !draft.abortReason && !fullText) {
        const kind = deps.recordFailure?.(model, draft.failure) ?? providerErrorKind(draft.failure);
        const raw = draft.failure instanceof Error ? draft.failure.message : 'chat request failed';
        const recoverable = model.local && (kind === 'out_of_memory' || kind === 'server' || kind === 'context_overflow' || kind === 'model_not_found');
        if (recoverable && attempt < MAX_ATTEMPTS) {
          lastFailure = `${model.id} could not answer (${kind.replace(/_/g, ' ')}).`;
          recoveringLocally = true;
          const canShrink = kind !== 'model_not_found' && contextOverride === undefined && prepared.contextWindow > MIN_CONTEXT;
          if (canShrink) {
            contextOverride = Math.max(MIN_CONTEXT, Math.floor(prepared.contextWindow / 2));
            yield {
              type: 'status',
              message:
                kind === 'out_of_memory'
                  ? `${model.id} ran out of memory; retrying with a smaller context window (${contextOverride} tokens).`
                  : `${model.id} failed to start; retrying with a smaller context window (${contextOverride} tokens).`,
            };
            // Keep the same model for the retry.
            pinned = modelKey;
          } else {
            excluded.push(modelKey);
            contextOverride = undefined;
            pinned = undefined;
            yield { type: 'status', message: `${model.id} could not answer; trying a smaller model.` };
          }
          continue;
        }
        const message =
          model.local && (kind === 'unreachable' || /fetch failed|ECONNREFUSED|ETIMEDOUT|terminated|socket/i.test(raw))
            ? `Couldn't reach Ollama to run ${model.id}. Make sure Ollama is running and the model is installed (ollama pull ${model.id}), then retry.`
            : kind === 'out_of_memory'
              ? `${model.id} ran out of memory on this computer. Close other programs or choose a smaller model in Settings → Models, then retry.`
              : raw.slice(0, 600);
        yield { type: 'error', message };
        return;
      }

      // ---- Persist whatever arrived. A partial reply is never thrown away. ----
      const persist = (status: 'partial' | 'error' | null): string => {
        const messageId = randomUUID();
        const at = now();
        deps.db.transaction((tx) => {
          tx.insert(messagesTable)
            .values({
              id: messageId,
              conversationId,
              role: 'assistant',
              content: fullText,
              model: model.id,
              provider: model.provider,
              category: routing.category,
              tier: routing.tier,
              escalated: routing.escalated,
              status,
              createdAt: at,
              // The reply follows the message it answers; an earlier reply to it stays stored as another version.
              parentId: latest.id,
            })
            .run();
          tx.update(conversationsTable).set({ updatedAt: at }).where(eq(conversationsTable.id, conversationId)).run();
        });
        if (usedMemories.length > 0) deps.memory?.recordUse(messageId, usedMemories);
        if (supplied.length > 0) {
          try {
            deps.documents?.record(messageId, supplied, citedMarkers);
          } catch (err) {
            console.warn('[chat] could not store the sources of a reply:', err instanceof Error ? err.message : err);
          }
        }
        return messageId;
      };

      /**
       * Checks the reply's citation markers against what was supplied. A
       * marker that matches nothing is removed from the stored text, and the
       * client is told to replace what it showed.
       */
      let citedMarkers: number[] = [];
      function* settleCitations(): Generator<ChatStreamEvent> {
        if (!supplied.length && !/\[S\d{1,3}\]/.test(fullText)) return;
        const check = checkCitations(fullText, supplied.map((source) => source.n));
        citedMarkers = check.cited;
        if (check.invented.length && check.text.trim()) {
          fullText = check.text;
          yield { type: 'revision' };
          yield { type: 'delta', text: fullText };
        }
        yield {
          type: 'sources',
          removedMarkers: check.invented,
          sources: supplied.map((source) => ({
            n: source.n,
            kind: source.kind,
            title: source.title,
            where: source.locator ? describeLocator(source.locator) : '',
            snippet: source.snippet.slice(0, 1200),
            cited: check.cited.includes(source.n),
            ...(source.documentId ? { documentId: source.documentId } : {}),
            ...(source.url ? { url: source.url } : {}),
          })),
        };
      }

      /** A finished turn is handed to the background extractor (which decides whether this conversation may be learned from). */
      const handOffExtraction = () => deps.memory?.afterTurn({ conversationId, hostedReply: !model.local && !params.localOnly });

      const handOffSummarization = () => {
        // Only when something before the window is not covered by a summary yet.
        if (report.unsummarizedMessages > 0 && report.firstIncludedIndex > 0) {
          const through = history[report.firstIncludedIndex - 1];
          if (through) {
            try {
              deps.enqueueSummarization({ conversationId, throughMessageId: through.id, allowCloud: !model.local && !params.localOnly });
            } catch (err) {
              // Background work must never break a turn that already succeeded;
              // the next turn queues it again.
              console.warn('[chat] could not queue summarization:', err instanceof Error ? err.message : err);
            }
          }
        }
      };

      if (draft.abortReason === 'client') {
        if (fullText) yield* settleCitations();
        const partialMessageId = fullText ? persist('partial') : undefined;
        yield { type: 'stopped', ...(partialMessageId ? { partialMessageId } : {}) };
        return;
      }

      if (draft.abortReason === 'stall' || draft.failure) {
        // A stall surfaces as the abort we raised ourselves; record it as the timeout it is.
        if (draft.abortReason === 'stall') {
          deps.recordFailure?.(model, Object.assign(new Error('no output before the stall timeout'), { name: 'TimeoutError' }));
        } else {
          deps.recordFailure?.(model, draft.failure);
        }
        if (fullText) yield* settleCitations();
        const partialMessageId = fullText ? persist('error') : undefined;
        let message: string;
        if (draft.abortReason === 'stall') {
          message = `${model.id} produced no output for ${Math.round(deps.stallTimeoutMs / 1000)} seconds, so the request was stopped. You can retry.`;
        } else {
          const raw = draft.failure instanceof Error ? draft.failure.message : 'chat request failed';
          message =
            model.local && /fetch failed|ECONNREFUSED|ETIMEDOUT|terminated|socket/i.test(raw)
              ? `The connection to Ollama was lost while ${model.id} was answering. The part that arrived was kept; you can retry.`
              : raw.slice(0, 600);
        }
        yield { type: 'error', message, ...(partialMessageId ? { partialMessageId } : {}) };
        return;
      }

      if (!fullText.trim()) {
        yield { type: 'error', message: `${model.id} returned an empty reply. You can retry.` };
        return;
      }

      // ---- Measurements from the real call ----
      const completionTokens = draft.usage?.completionTokens ?? 0;
      const generationMs = draft.timing?.evalMs ?? (draft.ttftMs !== undefined ? draft.totalMs - draft.ttftMs : 0);
      const tokensPerSecond = completionTokens > 0 && generationMs > 0 ? completionTokens / (generationMs / 1000) : undefined;
      const tokenRatio =
        draft.usage && draft.usage.promptTokens > 50 && report.totalTokens > 50 ? draft.usage.promptTokens / report.totalTokens : undefined;
      deps.recordSuccess?.(model, {
        ...(tokensPerSecond !== undefined ? { tokensPerSecond } : {}),
        ...(draft.ttftMs !== undefined ? { ttftMs: draft.ttftMs } : {}),
        ...(draft.timing?.loadMs !== undefined ? { loadMs: draft.timing.loadMs } : {}),
        ...(tokenRatio !== undefined ? { tokenRatio } : {}),
      });
      const performance = {
        ...(draft.ttftMs !== undefined ? { ttftMs: draft.ttftMs } : {}),
        ...(tokensPerSecond !== undefined ? { tokensPerSecond: Math.round(tokensPerSecond * 10) / 10 } : {}),
        totalMs: draft.totalMs,
        ...(draft.timing?.loadMs !== undefined ? { loadMs: draft.timing.loadMs } : {}),
      };

      if (!draft.sawTerminalChunk) {
        // The connection closed without the provider's end-of-reply marker.
        yield* settleCitations();
        const messageId = persist('partial');
        handOffSummarization();
        handOffExtraction();
        yield {
          type: 'done',
          messageId,
          status: 'partial',
          note: 'The reply stream ended unexpectedly; this answer may be incomplete.',
          ...(draft.usage ? { usage: draft.usage } : {}),
          performance,
        };
        return;
      }

      const truncated = draft.finishReason === 'length';

      // ---- Reply language: one bounded rewrite when the reply is obviously in another language ----
      // Only a clear case counts (checkReplyLanguage); code, quotations and short replies are never judged.
      let languageNote: string | undefined;
      if (!truncated && !replyLanguage.translateTo && checkReplyLanguage(fullText, replyLanguage.language) === 'mismatch') {
        const correction = replyLanguageCorrection(replyLanguage.language);
        const room = Math.floor(prepared.contextWindow / scale) - (report.totalTokens + estimateTokens(fullText) + estimateTokens(correction) + 32);
        if (room < MIN_REPLY_TOKENS) {
          languageNote = LANGUAGE_UNFIXED_NOTE;
        } else {
          yield { type: 'status', message: REWRITE_STATUS[replyLanguage.language] };
          let started = false;
          const rewritten: StreamOutcome = yield* streamOnce(
            model,
            [...promptMessages, { role: 'assistant', content: fullText }, { role: 'user', content: correction }],
            { ...callOptions, think: false, ...(model.local ? { maxTokens: Math.floor(room * scale) } : {}) },
            (text) => {
              if (started) return [{ type: 'delta', text }];
              started = true;
              return [{ type: 'revision' }, { type: 'delta', text }];
            },
          );
          const finished = rewritten.sawTerminalChunk && !rewritten.failure && !rewritten.abortReason && rewritten.finishReason !== 'length' && rewritten.text.trim().length > 0;
          if (finished && checkReplyLanguage(rewritten.text, replyLanguage.language) !== 'mismatch') {
            fullText = rewritten.text;
            languageNote = LANGUAGE_REWRITTEN_NOTE;
          } else {
            // Bounded: one rewrite only. The first reply stands, marked.
            languageNote = LANGUAGE_UNFIXED_NOTE;
            if (started) {
              yield { type: 'revision' };
              yield { type: 'delta', text: fullText };
            }
          }
        }
      }

      // ---- Deep Think: one bounded review of the draft by the same model ----
      let review: 'unchanged' | 'revised' | 'skipped' | 'failed' | undefined;
      let reviewNote: string | undefined;
      if (deep && REVIEWED_CATEGORIES.has(routing.category)) {
        const reviewTokens = report.totalTokens + estimateTokens(fullText) + estimateTokens(REVIEW_INSTRUCTION) + 32;
        const room = Math.floor(prepared.contextWindow / scale) - reviewTokens;
        if (truncated || room < MIN_REPLY_TOKENS) {
          review = 'skipped';
          reviewNote = truncated
            ? 'The answer reached the length limit, so it was not reviewed.'
            : 'There was not enough room in the context window to review this answer.';
        } else {
          yield { type: 'status', message: 'Checking the draft for errors…' };
          const reviewMessages: Message[] = [
            ...promptMessages,
            { role: 'assistant', content: fullText },
            { role: 'user', content: REVIEW_INSTRUCTION },
          ];
          // Hold text back until it is clear whether this is "OK" or a corrected answer.
          let held = '';
          let revising = false;
          const checked: StreamOutcome = yield* streamOnce(
            model,
            reviewMessages,
            { ...callOptions, ...(model.local ? { maxTokens: Math.floor(Math.min(room, DEEP_OUTPUT_TOKENS) * scale) } : {}) },
            (text) => {
              if (revising) return [{ type: 'delta', text }];
              held += text;
              if (held.trim().length <= 6 && /^\s*["'`*]*o?k?["'`*]*[.!]?\s*$/i.test(held)) return [];
              revising = true;
              return [{ type: 'revision' }, { type: 'delta', text: held }];
            },
          );
          const finished = checked.sawTerminalChunk && !checked.failure && !checked.abortReason && checked.finishReason !== 'length';
          if (finished && REVIEW_OK.test(checked.text)) {
            review = 'unchanged';
          } else if (finished && checked.text.trim()) {
            review = 'revised';
            fullText = checked.text;
          } else {
            // The check did not finish: the complete first draft stands.
            review = 'failed';
            reviewNote = 'The check of this answer did not finish, so the first draft is shown.';
            if (revising) {
              yield { type: 'revision' };
              yield { type: 'delta', text: fullText };
            }
          }
        }
      }

      yield* settleCitations();
      const messageId = persist(truncated ? 'partial' : null);
      handOffSummarization();
      handOffExtraction();
      const note = truncated ? 'The reply reached the length limit for this model. Ask it to continue if you need the rest.' : (reviewNote ?? languageNote ?? reasoningNote);
      yield {
        type: 'done',
        messageId,
        status: truncated ? 'partial' : 'complete',
        ...(note ? { note } : {}),
        ...(draft.usage ? { usage: draft.usage } : {}),
        performance,
        ...(review ? { review } : {}),
      };
      return;
    }
  } finally {
    disarmStallTimer();
    params.signal?.removeEventListener('abort', onClientAbort);
  }
}
