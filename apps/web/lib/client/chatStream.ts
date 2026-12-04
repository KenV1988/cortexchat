/**
 * Client side of the /api/chat NDJSON stream.
 *
 * Kept free of React so the parsing and the "what state did the turn end
 * in" logic can be unit-tested: every way a stream can end — normally, with
 * a server error, cut off mid-reply, or cancelled — resolves to exactly one
 * outcome, so the UI always has a definite state to return to.
 */

export type StreamEvent =
  | { type: 'meta'; routing: { model: string; provider: string; local?: boolean; category: string; tier: string; confidence: number; escalated: boolean; reasoning: string[] } }
  | { type: 'context'; notes: string[]; promptTokens: number; contextWindow: number }
  | { type: 'delta'; text: string }
  | { type: 'done'; messageId: string; status: 'complete' | 'partial'; note?: string; usage?: { promptTokens: number; completionTokens: number } }
  | { type: 'error'; message: string; partialMessageId?: string }
  | { type: 'stopped'; partialMessageId?: string };

export type TurnOutcome =
  | { kind: 'complete'; messageId: string; note?: string }
  | { kind: 'partial'; messageId?: string; note: string }
  | { kind: 'stopped'; messageId?: string }
  | { kind: 'error'; message: string; messageId?: string };

/** Parses NDJSON from a byte stream, yielding one event per complete line. Malformed lines are skipped, not fatal. */
export async function* readEvents(body: ReadableStream<Uint8Array>): AsyncGenerator<StreamEvent> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  const parse = (line: string): StreamEvent | undefined => {
    if (!line.trim()) return undefined;
    try {
      return JSON.parse(line) as StreamEvent;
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
    const res = await doFetch('/api/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(options.body),
      signal: options.signal,
    });

    const conversationId = res.headers.get('X-Conversation-Id');
    if (conversationId) options.onConversationId?.(conversationId);

    if (!res.ok || !res.body) return { kind: 'error', message: await errorFromResponse(res) };

    for await (const event of readEvents(res.body)) {
      switch (event.type) {
        case 'delta':
          receivedText = receivedText || event.text.length > 0;
          options.onEvent(event);
          break;
        case 'meta':
        case 'context':
          options.onEvent(event);
          break;
        case 'done':
          return event.status === 'complete'
            ? { kind: 'complete', messageId: event.messageId, ...(event.note ? { note: event.note } : {}) }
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
