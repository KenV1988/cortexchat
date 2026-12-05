/**
 * Client side of the /api/chat NDJSON stream.
 *
 * Kept free of React so the parsing and the "what state did the turn end
 * in" logic can be unit-tested: every way a stream can end — normally, with
 * a server error, cut off mid-reply, or cancelled — resolves to exactly one
 * outcome, so the UI always has a definite state to return to.
 */

import type { SourceRow } from './knowledgeTypes';
import type { UsedMemory } from './memoryTypes';

export type StreamEvent =
  | {
      type: 'meta';
      routing: {
        model: string;
        provider: string;
        local?: boolean;
        category: string;
        tier: string;
        confidence: number;
        escalated: boolean;
        reasoning: string[];
        mode?: string;
        language?: string;
        explicit?: boolean;
        /** Something the user should know about the model choice. */
        notice?: string;
      };
    }
  | {
      type: 'context';
      notes: string[];
      promptTokens: number;
      contextWindow: number;
      /** Long-term memory that was placed in this prompt. Absent when none was. */
      memory?: { used: UsedMemory[]; recalledMessages: number; project?: string };
      /** Document excerpts placed in this prompt, and how attached pictures reach the model. */
      documents?: { supplied: number; images?: { count: number; seenByModel: boolean } };
    }
  /** The numbered evidence supplied to the reply, after its citation markers were checked. */
  | { type: 'sources'; sources: SourceRow[]; removedMarkers: number[] }
  /** An explicit memory instruction in the message was carried out, or refused (`reason`). */
  | { type: 'memory'; action: string; count: number; reason?: string }
  /** Progress that is not part of the answer (queued, retrying with less memory, checking a draft). */
  | { type: 'status'; message: string }
  /** Reasoning text the model itself produced; shown apart from the answer. */
  | { type: 'thinking'; text: string }
  /** The text so far was a draft: discard it, the final answer follows. */
  | { type: 'revision' }
  | { type: 'delta'; text: string }
  | {
      type: 'done';
      messageId: string;
      status: 'complete' | 'partial';
      note?: string;
      usage?: { promptTokens: number; completionTokens: number };
      performance?: TurnPerformance;
      review?: 'unchanged' | 'revised' | 'skipped' | 'failed';
    }
  | { type: 'error'; message: string; partialMessageId?: string }
  | { type: 'stopped'; partialMessageId?: string };

export interface TurnPerformance {
  ttftMs?: number;
  tokensPerSecond?: number;
  totalMs: number;
  loadMs?: number;
}

export type TurnOutcome =
  | { kind: 'complete'; messageId: string; note?: string; performance?: TurnPerformance; review?: 'unchanged' | 'revised' | 'skipped' | 'failed' }
  | { kind: 'partial'; messageId?: string; note: string }
  | { kind: 'stopped'; messageId?: string }
  | { kind: 'error'; message: string; messageId?: string };

/** What one reply looks like on screen while it streams. */
export interface ReplyView {
  content: string;
  /** The model's own reasoning text, if it produced any. */
  thinking: string;
  /** Latest progress line; cleared once answer text arrives. */
  status?: string;
  /** Notice about the model choice (e.g. the selected model could not be used). */
  notice?: string;
}

export const EMPTY_REPLY: ReplyView = { content: '', thinking: '' };

/** Folds one stream event into the on-screen reply. Pure, so every event kind is unit-tested. */
export function applyEvent(view: ReplyView, event: StreamEvent): ReplyView {
  switch (event.type) {
    case 'meta': {
      // A new routing decision (first try or a retry on another model) starts the reply over.
      const { notice: _old, status: _status, ...rest } = view;
      return { ...rest, content: '', ...(view.status ? { status: view.status } : {}), ...(event.routing.notice ? { notice: event.routing.notice } : _old ? { notice: _old } : {}) };
    }
    case 'status':
      return { ...view, status: event.message };
    case 'thinking':
      return { ...view, thinking: view.thinking + event.text };
    case 'revision':
      return { ...view, content: '' };
    case 'delta': {
      if (!event.text) return view;
      const { status: _status, ...rest } = view;
      return { ...rest, content: view.content + event.text };
    }
    default:
      return view;
  }
}

/** Parses NDJSON from a byte stream, yielding one event per complete line. Malformed lines are skipped, not fatal. */
export async function* readEvents<T = StreamEvent>(body: ReadableStream<Uint8Array>): AsyncGenerator<T> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  const parse = (line: string): T | undefined => {
    if (!line.trim()) return undefined;
    try {
      return JSON.parse(line) as T;
    } catch {
      return undefined;
    }
  };
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop() ?? '';
      for (const line of lines) {
        const event = parse(line);
        if (event) yield event;
      }
    }
    const last = parse(buffer + decoder.decode());
    if (last) yield last;
  } finally {
    reader.releaseLock();
  }
}

export interface RunTurnOptions {
  body: unknown;
  /** Where to send the request. Absent: `/api/chat`. The edit and regenerate routes answer with the same stream. */
  url?: string;
  signal: AbortSignal;
  fetchImpl?: typeof fetch;
  /** Called for every event that carries content for the UI (meta, context, delta). */
  onEvent: (event: StreamEvent) => void;
  /** Called once the response headers arrive, with the conversation id the server assigned. */
  onConversationId?: (id: string) => void;
}

async function errorFromResponse(res: Response): Promise<string> {
  let detail = '';
  try {
    const text = await res.text();
    try {
      detail = (JSON.parse(text) as { error?: string }).error ?? text;
    } catch {
      detail = text;
    }
  } catch {
    // body unreadable; status alone will have to do
  }
  return `Request failed (${res.status})${detail ? `: ${detail.slice(0, 600)}` : ''}`;
}

/**
 * Sends one chat request and consumes its stream. Never throws: network
 * failures, aborted requests and streams that end without a terminal event
 * all come back as a TurnOutcome.
 */
export async function runTurn(options: RunTurnOptions): Promise<TurnOutcome> {
  const doFetch = options.fetchImpl ?? fetch;
  let receivedText = false;
  const aborted = () => options.signal.aborted;

  try {
    const res = await doFetch(options.url ?? '/api/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(options.body),
      signal: options.signal,
    });

    const conversationId = res.headers.get('X-Conversation-Id');
    if (conversationId) options.onConversationId?.(conversationId);

    if (!res.ok || !res.body) return { kind: 'error', message: await errorFromResponse(res) };

    for await (const event of readEvents<StreamEvent>(res.body)) {
      switch (event.type) {
        case 'delta':
          receivedText = receivedText || event.text.length > 0;
          options.onEvent(event);
          break;
        case 'revision':
          // The draft is being replaced; what counts is the text that follows.
          receivedText = false;
          options.onEvent(event);
          break;
        case 'meta':
        case 'memory':
        case 'context':
        case 'sources':
        case 'status':
        case 'thinking':
          options.onEvent(event);
          break;
        case 'done':
          return event.status === 'complete'
            ? {
                kind: 'complete',
                messageId: event.messageId,
                ...(event.note ? { note: event.note } : {}),
                ...(event.performance ? { performance: event.performance } : {}),
                ...(event.review ? { review: event.review } : {}),
              }
            : { kind: 'partial', messageId: event.messageId, note: event.note ?? 'This reply may be incomplete.' };
        case 'stopped':
          return { kind: 'stopped', ...(event.partialMessageId ? { messageId: event.partialMessageId } : {}) };
        case 'error':
          return { kind: 'error', message: event.message, ...(event.partialMessageId ? { messageId: event.partialMessageId } : {}) };
      }
    }

    // The stream closed without telling us how the turn ended.
    if (aborted()) return { kind: 'stopped' };
    return receivedText
      ? { kind: 'partial', note: 'The connection closed before the reply finished.' }
      : { kind: 'error', message: 'The connection closed before any reply arrived. You can retry.' };
  } catch (err) {
    if (aborted()) return { kind: 'stopped' };
    const reason = err instanceof Error ? err.message : 'network error';
    return receivedText
      ? { kind: 'partial', note: `The connection was lost before the reply finished (${reason}).` }
      : { kind: 'error', message: `Could not reach cortexchat (${reason}). Check that it is running, then retry.` };
  }
}
