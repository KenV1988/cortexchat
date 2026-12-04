import { randomUUID } from 'node:crypto';
import {
  NoCapableModelError,
  estimateMessageTokens,
  estimateTokens,
  type ChatParams,
  type MemoryItem,
  type Message,
  type ModelInfo,
  type RouteOptions,
  type RoutingDecision,
  type StreamChunk,
} from '@cortexchat/core';
import { conversations as conversationsTable, listConversationMessages, messages as messagesTable, type Db } from '@cortexchat/db';
import { assembleContext, type ContextReport, type HistoryMessage } from '@cortexchat/memory';
import { eq } from 'drizzle-orm';

/**
 * One assistant turn, end to end, with every dependency injected so the
 * whole pipeline is testable without Next, a network or a real model:
 * route -> retrieve memory -> assemble a context that fits -> stream ->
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
      };
    }
  | { type: 'context'; notes: string[]; promptTokens: number; contextWindow: number }
  | { type: 'delta'; text: string }
  | {
      type: 'done';
      messageId: string;
      /** 'complete', or 'partial' when the reply was cut short (length limit, interrupted stream). */
      status: 'complete' | 'partial';
      note?: string;
      usage?: { promptTokens: number; completionTokens: number };
    }
  | {
      type: 'error';
      message: string;
      /** Set when some of the reply had already arrived and was saved. */
      partialMessageId?: string;
    }
  | { type: 'stopped'; partialMessageId?: string };

export interface ChatTurnDeps {
  db: Db;
  route(messages: Message[], options: RouteOptions): RoutingDecision;
  chat(model: ModelInfo, params: ChatParams): AsyncIterable<StreamChunk>;
  /** Long-term memories relevant to the latest message. Must not throw for an unavailable embedding backend. */
  retrieveMemories(query: string): Promise<MemoryItem[]>;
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
}

const MEMORY_LIMIT = 5;
/** Upper bound on prompt size even for very large windows: keeps latency predictable. */
const MAX_INPUT_TOKENS = 32_000;
const MIN_REPLY_TOKENS = 512;

class TurnAbort extends Error {}

export async function* runChatTurn(
  deps: ChatTurnDeps,
  params: { conversationId: string; signal?: AbortSignal },
): AsyncGenerator<ChatStreamEvent> {
  const now = deps.now ?? Date.now;
  const { conversationId } = params;

  const rows = listConversationMessages(deps.db, conversationId).filter((r) => r.role !== 'system');
  const history: HistoryMessage[] = rows.map((r) => ({ id: r.id, role: r.role as Message['role'], content: r.content }));
  const latest = history[history.length - 1];
  if (!latest || latest.role !== 'user') {
    yield { type: 'error', message: 'There is no message to reply to.' };
    return;
  }

  // ---- Route on what this request needs, not on the conversation's lifetime size ----
  const irreducible = estimateTokens(deps.systemPrompt) + estimateMessageTokens(latest) + 64;
  let routing: RoutingDecision;
  try {
    routing = deps.route(history, { minContextWindow: Math.ceil(irreducible / 0.9) + MIN_REPLY_TOKENS });
  } catch (err) {
    if (err instanceof NoCapableModelError) {
      yield { type: 'error', message: `No AI model is available right now. ${deps.setupGuidance}` };
      return;
    }
    throw err;
  }
  const model = routing.model;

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
      reasoning: routing.reasoning,
    },
  };

  // ---- Assemble a context that fits the chosen model ----
  const ownSummaryId = `summary:${conversationId}`;
  const memories = (await deps.retrieveMemories(latest.content)).filter((m) => m.id !== ownSummaryId).slice(0, MEMORY_LIMIT);
  const summary = deps.getSummary(conversationId, rows);

  const context = assembleContext({
    contextWindow: model.contextWindow,
    systemPrompt: deps.systemPrompt,
    history,
    summary,
    memories,
    maxInputTokens: MAX_INPUT_TOKENS,
  });
  const report: ContextReport = context.report;

  yield { type: 'context', notes: report.notes, promptTokens: report.totalTokens, contextWindow: model.contextWindow };

  // ---- Stream the reply ----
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

  let fullText = '';
  let usage: { promptTokens: number; completionTokens: number } | undefined;
  let sawTerminalChunk = false;
  let finishReason: StreamChunk['finishReason'];
  let failure: unknown;

  try {
    armStallTimer();
    const stream = deps.chat(model, {
      model: model.id,
      messages: context.messages,
      options: {
        signal: abort.signal,
        // Local runtimes allocate exactly this window, so the reply must be
        // kept inside the reserve; hosted APIs manage their own limits.
        ...(model.local ? { contextWindow: model.contextWindow, maxTokens: Math.max(report.plan.reservedOutput, MIN_REPLY_TOKENS) } : {}),
      },
    });
    for await (const chunk of stream) {
      if (abort.signal.aborted) break;
      armStallTimer();
      if (chunk.delta) {
        fullText += chunk.delta;
        yield { type: 'delta', text: chunk.delta };
      }
      if (chunk.usage) usage = chunk.usage;
      if (chunk.finishReason) finishReason = chunk.finishReason;
      if (chunk.done) {
        sawTerminalChunk = true;
        break;
      }
    }
  } catch (err) {
    failure = err;
  } finally {
    if (stallTimer) clearTimeout(stallTimer);
    params.signal?.removeEventListener('abort', onClientAbort);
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
        })
        .run();
      tx.update(conversationsTable).set({ updatedAt: at }).where(eq(conversationsTable.id, conversationId)).run();
    });
    return messageId;
  };

  const handOffSummarization = () => {
    // Only when something before the window is not covered by a summary yet.
    if (report.unsummarizedMessages > 0 && report.firstIncludedIndex > 0) {
      const through = history[report.firstIncludedIndex - 1];
      if (through) {
        try {
          deps.enqueueSummarization({ conversationId, throughMessageId: through.id, allowCloud: !model.local });
        } catch (err) {
          // Background work must never break a turn that already succeeded;
          // the next turn queues it again.
          console.warn('[chat] could not queue summarization:', err instanceof Error ? err.message : err);
        }
      }
    }
  };

  if (abortReason === 'client') {
    const partialMessageId = fullText ? persist('partial') : undefined;
    yield { type: 'stopped', ...(partialMessageId ? { partialMessageId } : {}) };
    return;
  }

  if (abortReason === 'stall' || failure) {
    const partialMessageId = fullText ? persist('error') : undefined;
    let message: string;
    if (abortReason === 'stall') {
      message = `${model.id} produced no output for ${Math.round(deps.stallTimeoutMs / 1000)} seconds, so the request was stopped. You can retry.`;
    } else {
      const raw = failure instanceof Error ? failure.message : 'chat request failed';
      message =
        model.local && /fetch failed|ECONNREFUSED|ETIMEDOUT|terminated|socket/i.test(raw)
          ? fullText
            ? `The connection to Ollama was lost while ${model.id} was answering. The part that arrived was kept; you can retry.`
            : `Couldn't reach Ollama to run ${model.id}. Make sure Ollama is running and the model is installed (ollama pull ${model.id}), then retry.`
          : raw.slice(0, 600);
    }
    yield { type: 'error', message, ...(partialMessageId ? { partialMessageId } : {}) };
    return;
  }

  if (!fullText.trim()) {
    yield { type: 'error', message: `${model.id} returned an empty reply. You can retry.` };
    return;
  }

  if (!sawTerminalChunk) {
    // The connection closed without the provider's end-of-reply marker.
    const messageId = persist('partial');
    handOffSummarization();
    yield { type: 'done', messageId, status: 'partial', note: 'The reply stream ended unexpectedly; this answer may be incomplete.', ...(usage ? { usage } : {}) };
    return;
  }

  const truncated = finishReason === 'length';
  const messageId = persist(truncated ? 'partial' : null);
  handOffSummarization();
  yield {
    type: 'done',
    messageId,
    status: truncated ? 'partial' : 'complete',
    ...(truncated ? { note: 'The reply reached the length limit for this model. Ask it to continue if you need the rest.' } : {}),
    ...(usage ? { usage } : {}),
  };
}
