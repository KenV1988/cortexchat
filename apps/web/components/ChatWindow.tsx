'use client';

import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import type { ClientMessage } from '../lib/client/types';
import { runTurn, type StreamEvent, type TurnOutcome } from '../lib/client/chatStream';
import { Composer } from './Composer';
import { MessageBubble } from './MessageBubble';

interface Props {
  conversationId?: string;
  initialMessages?: ClientMessage[];
}

const newId = () => crypto.randomUUID();

export function ChatWindow({ conversationId, initialMessages = [] }: Props) {
  const [messages, setMessages] = useState<ClientMessage[]>(initialMessages);
  const [streaming, setStreaming] = useState(false);
  const [reasoning, setReasoning] = useState<Record<string, string[]>>({});
  const [error, setError] = useState<string | undefined>();
  const [notice, setNotice] = useState<string | undefined>();
  const router = useRouter();
  const convIdRef = useRef(conversationId);
  const scrollRef = useRef<HTMLDivElement>(null);
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages]);

  // Leaving the page stops the request; the server keeps whatever had arrived.
  useEffect(() => () => abortRef.current?.abort(), []);

  const last = messages[messages.length - 1];
  const canRetry = !streaming && messages.length > 0 && (last?.role === 'user' || last?.status !== undefined || error !== undefined);

  async function run(body: { message?: string; regenerate?: boolean }) {
    if (abortRef.current) return; // one turn at a time
    const controller = new AbortController();
    abortRef.current = controller;
    const pendingId = newId();
    const startedNewConversation = !convIdRef.current;

    setError(undefined);
    setNotice(undefined);
    setStreaming(true);
    setMessages((prev) => [...prev, { id: pendingId, role: 'assistant', content: '', pending: true }]);

    const update = (patch: (m: ClientMessage) => ClientMessage) =>
      setMessages((prev) => prev.map((m) => (m.id === pendingId ? patch(m) : m)));

    const onEvent = (event: StreamEvent) => {
      if (event.type === 'meta') {
        const r = event.routing;
        update((m) => ({ ...m, model: r.model, provider: r.provider, category: r.category, tier: r.tier, escalated: r.escalated }));
        setReasoning((prev) => ({ ...prev, [pendingId]: r.reasoning }));
      } else if (event.type === 'context') {
        if (event.notes.length > 0) {
          setReasoning((prev) => ({ ...prev, [pendingId]: [...(prev[pendingId] ?? []), ...event.notes] }));
        }
      } else if (event.type === 'delta') {
        update((m) => ({ ...m, content: m.content + event.text }));
      }
    };

    let outcome: TurnOutcome;
    try {
      outcome = await runTurn({
        body: { conversationId: convIdRef.current, ...body },
        signal: controller.signal,
        onEvent,
        onConversationId: (id) => {
          convIdRef.current = id;
        },
      });
    } catch (err) {
      // runTurn does not throw; this only guards against a bug in a callback.
      outcome = { kind: 'error', message: err instanceof Error ? err.message : 'unexpected error' };
    } finally {
      // Runs on every path, so the composer can never stay locked.
      abortRef.current = null;
      setStreaming(false);
    }

    const status: ClientMessage['status'] =
      outcome.kind === 'complete' ? undefined : outcome.kind === 'error' ? 'error' : 'partial';

    // Finalize the pending bubble: keep any text that arrived, drop it if empty.
    setMessages((prev) =>
      prev.flatMap((m) => {
        if (m.id !== pendingId) return [m];
        if (!m.content) return [];
        const { pending: _pending, status: _status, ...rest } = m;
        return [{ ...rest, ...(status ? { status } : {}) }];
      }),
    );

    if (outcome.kind === 'error') setError(outcome.message);
    else if (outcome.kind === 'partial') setNotice(outcome.note);
    else if (outcome.kind === 'stopped') setNotice('Stopped. Whatever had been written so far is kept.');
    else if (outcome.note) setNotice(outcome.note);

    // After an error stay on this view, so the message and Retry remain visible.
    if (startedNewConversation && convIdRef.current && outcome.kind !== 'error') {
      router.replace(`/c/${convIdRef.current}`);
    }
  }

  function send(text: string) {
    if (streaming) return;
    setMessages((prev) => [...prev, { id: newId(), role: 'user', content: text }]);
    void run({ message: text });
  }

  function retry() {
    if (streaming || !convIdRef.current) return;
    // The server replaces the last reply; mirror that here.
    setMessages((prev) => (prev[prev.length - 1]?.role === 'assistant' ? prev.slice(0, -1) : prev));
    void run({ regenerate: true });
  }

  function stop() {
    abortRef.current?.abort();
  }

  return (
    <div className="flex h-full flex-col">
      <div ref={scrollRef} className="flex-1 overflow-y-auto">
        <div className="mx-auto flex max-w-3xl flex-col gap-4 p-4">
          {messages.length === 0 && (
            <div className="mt-24 text-center text-[var(--text-muted)]">
              <h1 className="text-2xl font-semibold text-[var(--text)]">cortexchat</h1>
              <p className="mt-2 text-sm">Ask anything. Small stuff runs on a free local model; hard stuff escalates automatically.</p>
            </div>
          )}
          {messages.map((m) => (
            <MessageBubble key={m.id} message={m} reasoning={reasoning[m.id]} />
          ))}
          <div aria-live="polite">
            {error && (
              <p role="alert" className="text-sm text-red-500">
                {error}
              </p>
            )}
            {notice && !error && <p className="text-sm text-[var(--text-muted)]">{notice}</p>}
            {canRetry && convIdRef.current && (
              <button
                onClick={retry}
                className="mt-2 rounded-md border border-[var(--border)] px-3 py-1 text-sm hover:bg-[var(--bg-subtle)]"
              >
                Retry
              </button>
            )}
          </div>
        </div>
      </div>
      <Composer onSend={send} onStop={stop} streaming={streaming} />
    </div>
  );
}
