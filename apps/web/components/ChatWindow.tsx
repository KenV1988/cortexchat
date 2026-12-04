'use client';

import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import type { ClientMessage } from '../lib/client/types';
import Link from 'next/link';
import { api, type Mode, type SettingsInfo } from '../lib/client/api';
import { EMPTY_REPLY, applyEvent, runTurn, type ReplyView, type StreamEvent, type TurnOutcome } from '../lib/client/chatStream';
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
  const [config, setConfig] = useState<SettingsInfo | undefined>();
  const [live, setLive] = useState<{ status?: string; thinking: string } | undefined>();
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

  useEffect(() => {
    let cancelled = false;
    api<SettingsInfo>('/api/settings')
      .then((c) => !cancelled && setConfig(c))
      .catch(() => undefined); // the chat works without it; the server applies the saved mode
    return () => {
      cancelled = true;
    };
  }, []);

  async function changeMode(mode: Mode) {
    try {
      setConfig(await api<SettingsInfo>('/api/settings', { method: 'PUT', body: { mode } }));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not change the mode.');
    }
  }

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

    let view: ReplyView = EMPTY_REPLY;
    const onEvent = (event: StreamEvent) => {
      view = applyEvent(view, event);
      const content = view.content;
      if (event.type === 'meta') {
        const r = event.routing;
        update((m) => ({ ...m, content, model: r.model, provider: r.provider, category: r.category, tier: r.tier, escalated: r.escalated }));
        setReasoning((prev) => ({ ...prev, [pendingId]: r.reasoning }));
        if (view.notice) setNotice(view.notice);
      } else if (event.type === 'context') {
        if (event.notes.length > 0) {
          setReasoning((prev) => ({ ...prev, [pendingId]: [...(prev[pendingId] ?? []), ...event.notes] }));
        }
      } else if (event.type === 'delta' || event.type === 'revision') {
        update((m) => ({ ...m, content }));
      }
      setLive({ thinking: view.thinking, ...(view.status ? { status: view.status } : {}) });
    };

    let outcome: TurnOutcome;
    try {
      outcome = await runTurn({
        // The mode is saved in settings; the server applies it (and the privacy rules) itself.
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
      setLive(undefined);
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
    else {
      const facts = [
        outcome.review === 'revised' ? 'The first draft was checked and corrected.' : outcome.review === 'unchanged' ? 'The answer was checked once and kept.' : undefined,
        outcome.note,
        view.notice,
        outcome.performance?.tokensPerSecond ? `${outcome.performance.tokensPerSecond} tokens/s · ${(outcome.performance.totalMs / 1000).toFixed(1)} s` : undefined,
      ].filter(Boolean);
      if (facts.length > 0) setNotice(facts.join(' '));
    }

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
              <p className="mt-2 text-sm">Ask anything. Each message goes to the model on this computer that suits it best.</p>
              {config && !config.settings.setupCompleted && (
                <p className="mt-4 text-sm">
                  <Link href="/setup" className="rounded-md border border-[var(--accent)] px-3 py-1.5 text-[var(--accent)]">
                    Set up for this computer
                  </Link>
                </p>
              )}
            </div>
          )}
          {messages.map((m) => (
            <MessageBubble key={m.id} message={m} reasoning={reasoning[m.id]} />
          ))}
          {live && (live.status || live.thinking) && (
            <div className="text-xs text-[var(--text-muted)]" aria-live="polite">
              {live.status && <p>{live.status}</p>}
              {live.thinking && (
                <details>
                  <summary className="cursor-pointer">The model is thinking…</summary>
                  <p className="mt-1 max-h-40 overflow-y-auto whitespace-pre-wrap">{live.thinking}</p>
                </details>
              )}
            </div>
          )}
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
      <Composer
        onSend={send}
        onStop={stop}
        streaming={streaming}
        mode={config?.settings.mode}
        onModeChange={(mode) => void changeMode(mode)}
        localOnly={config?.localOnly}
        localOnlyLocked={config?.localOnlyByEnvironment}
      />
    </div>
  );
}
