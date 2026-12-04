import { describe, expect, it } from 'vitest';
import { EMPTY_REPLY, applyEvent, runTurn, type StreamEvent } from '../chatStream';

const enc = new TextEncoder();
const line = (e: StreamEvent) => JSON.stringify(e) + '\n';
const META = line({ type: 'meta', routing: { model: 'm', provider: 'ollama', local: true, category: 'greeting', tier: 'tiny_local', confidence: 1, escalated: false, reasoning: [] } });

/** A fetch whose response body emits the given pieces, then closes — or errors if `failWith` is set. */
function fakeFetch(pieces: string[], options: { status?: number; failWith?: Error } = {}): typeof fetch {
  return (async () => {
    let i = 0;
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (i < pieces.length) controller.enqueue(enc.encode(pieces[i++]!));
        else if (options.failWith) controller.error(options.failWith);
        else controller.close();
      },
    });
    return new Response(body, { status: options.status ?? 200, headers: { 'X-Conversation-Id': 'conv-1' } });
  }) as typeof fetch;
}

async function run(fetchImpl: typeof fetch, signal: AbortSignal = new AbortController().signal) {
  const events: StreamEvent[] = [];
  let conversationId: string | undefined;
  const outcome = await runTurn({ body: { message: 'hi' }, signal, fetchImpl, onEvent: (e) => events.push(e), onConversationId: (id) => (conversationId = id) });
  const text = events.map((e) => (e.type === 'delta' ? e.text : '')).join('');
  return { outcome, text, conversationId };
}

// Every way a turn can end must resolve to exactly one outcome, so the UI
// can always leave its "streaming" state.
describe('runTurn', () => {
  it('completes normally, even when events are split across network chunks', async () => {
    const stream = META + line({ type: 'delta', text: 'Tere, ' }) + line({ type: 'delta', text: 'õhtust!' }) + line({ type: 'done', messageId: 'a1', status: 'complete' });
    const pieces = [stream.slice(0, 7), stream.slice(7, 150), stream.slice(150)];
    const { outcome, text, conversationId } = await run(fakeFetch(pieces));
    expect(outcome).toEqual({ kind: 'complete', messageId: 'a1' });
    expect(text).toBe('Tere, õhtust!');
    expect(conversationId).toBe('conv-1');
  });

  it('reports a server-side error event, keeping the partial reply id', async () => {
    const { outcome, text } = await run(fakeFetch([META, line({ type: 'delta', text: 'half' }), line({ type: 'error', message: 'model crashed', partialMessageId: 'p1' })]));
    expect(outcome).toEqual({ kind: 'error', message: 'model crashed', messageId: 'p1' });
    expect(text).toBe('half');
  });

  it('reports a truncated reply as partial', async () => {
    const { outcome } = await run(fakeFetch([line({ type: 'delta', text: 'x' }), line({ type: 'done', messageId: 'a1', status: 'partial', note: 'length limit' })]));
    expect(outcome).toEqual({ kind: 'partial', messageId: 'a1', note: 'length limit' });
  });

  it('treats a stream that closes without a terminal event as partial (text seen) or error (nothing seen)', async () => {
    expect((await run(fakeFetch([META, line({ type: 'delta', text: 'cut o' })]))).outcome).toMatchObject({ kind: 'partial' });
    expect((await run(fakeFetch([META]))).outcome).toMatchObject({ kind: 'error' });
  });

  it('treats a connection lost mid-stream as partial, and before any text as an error', async () => {
    const lost = new TypeError('network error');
    expect((await run(fakeFetch([line({ type: 'delta', text: 'abc' })], { failWith: lost }))).outcome).toMatchObject({ kind: 'partial' });
    expect((await run(fakeFetch([], { failWith: lost }))).outcome).toMatchObject({ kind: 'error' });
  });

  it('reports the server’s message for a non-2xx response', async () => {
    const { outcome } = await run(fakeFetch([JSON.stringify({ error: 'Invalid request: message: Required' })], { status: 400 }));
    expect(outcome).toEqual({ kind: 'error', message: 'Request failed (400): Invalid request: message: Required' });
  });

  it('never throws when the server is unreachable', async () => {
    const down = (async () => {
      throw new TypeError('Failed to fetch');
    }) as typeof fetch;
    expect((await run(down)).outcome).toMatchObject({ kind: 'error', message: expect.stringContaining('Could not reach cortexchat') });
  });

  it('resolves to "stopped" when the user cancels — whether the server confirms it or the request just aborts', async () => {
    expect((await run(fakeFetch([line({ type: 'delta', text: 'abc' }), line({ type: 'stopped', partialMessageId: 'p9' })]))).outcome).toEqual({ kind: 'stopped', messageId: 'p9' });

    const controller = new AbortController();
    const aborting = (async (_url: RequestInfo | URL, init?: RequestInit) => {
      controller.abort();
      init?.signal?.throwIfAborted();
      throw new Error('unreachable');
    }) as typeof fetch;
    expect((await run(aborting, controller.signal)).outcome).toEqual({ kind: 'stopped' });
  });

  it('ignores malformed lines instead of failing the turn', async () => {
    const { outcome, text } = await run(fakeFetch(['not json\n', line({ type: 'delta', text: 'ok' }), line({ type: 'done', messageId: 'a', status: 'complete' })]));
    expect(outcome.kind).toBe('complete');
    expect(text).toBe('ok');
  });
});

describe('Phase 2 stream events', () => {
  it('forwards status, thinking and revision events and reports the review and measurements', async () => {
    const events: StreamEvent[] = [];
    const stream =
      META +
      line({ type: 'status', message: 'Checking the draft for errors…' }) +
      line({ type: 'thinking', text: 'hmm' }) +
      line({ type: 'delta', text: 'draft' }) +
      line({ type: 'revision' }) +
      line({ type: 'delta', text: 'final' }) +
      line({ type: 'done', messageId: 'a1', status: 'complete', review: 'revised', performance: { totalMs: 1200, tokensPerSecond: 21.5 } });
    const outcome = await runTurn({ body: {}, signal: new AbortController().signal, fetchImpl: fakeFetch([stream]), onEvent: (e) => events.push(e) });
    expect(events.map((e) => e.type)).toEqual(['meta', 'status', 'thinking', 'delta', 'revision', 'delta']);
    expect(outcome).toEqual({ kind: 'complete', messageId: 'a1', review: 'revised', performance: { totalMs: 1200, tokensPerSecond: 21.5 } });
  });

  it('a stream cut right after a revision, before any final text, is an error, not a silent empty reply', async () => {
    const stream = META + line({ type: 'delta', text: 'draft' }) + line({ type: 'revision' });
    const { outcome } = await run(fakeFetch([stream]));
    expect(outcome.kind).toBe('error');
  });
});

describe('applyEvent', () => {
  const meta = (notice?: string): StreamEvent => ({ type: 'meta', routing: { model: 'm', provider: 'ollama', category: 'greeting', tier: 'tiny_local', confidence: 1, escalated: false, reasoning: [], ...(notice ? { notice } : {}) } });
  const fold = (events: StreamEvent[]) => events.reduce(applyEvent, EMPTY_REPLY);

  it('shows the corrected answer instead of the draft after a revision', () => {
    expect(fold([meta(), { type: 'delta', text: 'draft' }, { type: 'revision' }, { type: 'delta', text: 'final' }]).content).toBe('final');
  });

  it('keeps reasoning text apart from the answer', () => {
    const view = fold([meta(), { type: 'thinking', text: 'a' }, { type: 'thinking', text: 'b' }, { type: 'delta', text: 'answer' }]);
    expect(view).toMatchObject({ content: 'answer', thinking: 'ab' });
  });

  it('shows a progress line until answer text arrives', () => {
    const waiting = fold([{ type: 'status', message: 'Waiting for another request to finish…' }, meta()]);
    expect(waiting.status).toMatch(/Waiting/);
    expect(applyEvent(waiting, { type: 'delta', text: 'Hi' }).status).toBeUndefined();
  });

  it('keeps the notice about an unusable selected model, and starts over when another model takes the turn', () => {
    const view = fold([meta('mid:8b is not installed; using small:1b instead.'), { type: 'status', message: 'retrying' }, meta(), { type: 'delta', text: 'x' }]);
    expect(view.notice).toMatch(/not installed/);
    expect(view.content).toBe('x');
  });
});
