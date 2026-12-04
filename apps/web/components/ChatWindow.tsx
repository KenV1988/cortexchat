'use client';

import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import type { ClientMessage, ConversationMemoryInfo } from '../lib/client/types';
import Link from 'next/link';
import { api, type Mode, type SettingsInfo } from '../lib/client/api';
import { EMPTY_REPLY, applyEvent, runTurn, type ReplyView, type StreamEvent, type TurnOutcome } from '../lib/client/chatStream';
import type { CollectionRow, ResearchInfo } from '../lib/client/knowledgeTypes';
import { Composer, type SendExtras } from './Composer';
import { ConversationMemoryBar } from './memory/ConversationMemoryBar';
import { MessageBubble } from './MessageBubble';

interface Props {
  conversationId?: string;
  initialMessages?: ClientMessage[];
  initialMemory?: ConversationMemoryInfo;
}

const NO_MEMORY_INFO: ConversationMemoryInfo = { projectId: null, memoryMode: null, isolated: false, noMemory: false, temporary: false };

/** What an explicit memory instruction did, in the user's terms. Mirrors what the server really did. */
function memoryNotice(event: { action: string; count: number; reason?: string }): string {
  switch (event.action) {
    case 'remembered':
      return 'Saved to memory.';
    case 'updated':
      return 'Memory updated; the earlier version is kept as history.';
    case 'already_known':
      return 'That was already in memory.';
    case 'forgotten':
      return `Removed ${event.count} memor${event.count === 1 ? 'y' : 'ies'}; the same information will not be learned again.`;
    case 'nothing_to_forget':
      return 'Nothing matching was found in memory, so nothing was removed.';
    case 'conversation_not_remembered':
      return 'This conversation will not be remembered.';
    case 'project_saved':
      return 'This conversation is now part of a project.';
    default:
      return event.reason === 'secret'
        ? 'Not saved: that looks like a password, key or token, and secrets are never stored in memory.'
        : event.reason === 'temporary'
          ? 'Not saved: this is a temporary chat.'
          : event.reason === 'memory_disabled' || event.reason === 'read_only'
            ? 'Not saved: memory is off or read-only.'
            : 'Memory was not changed.';
  }
}

const newId = () => crypto.randomUUID();

export function ChatWindow({ conversationId, initialMessages = [], initialMemory = NO_MEMORY_INFO }: Props) {
  const [memoryInfo, setMemoryInfo] = useState<ConversationMemoryInfo>(initialMemory);
  const [memoryNote, setMemoryNote] = useState<string | undefined>();
  const [messages, setMessages] = useState<ClientMessage[]>(initialMessages);
  const [streaming, setStreaming] = useState(false);
  const [reasoning, setReasoning] = useState<Record<string, string[]>>({});
  const [error, setError] = useState<string | undefined>();
  const [notice, setNotice] = useState<string | undefined>();
  const [config, setConfig] = useState<SettingsInfo | undefined>();
  const [live, setLive] = useState<{ status?: string; thinking: string } | undefined>();
  const [collections, setCollections] = useState<CollectionRow[] | undefined>();
  const [research, setResearch] = useState<{ text: string; collectionIds: string[]; info?: ResearchInfo; deep: boolean; busy: boolean } | undefined>();
  const router = useRouter();
  const convIdRef = useRef(conversationId);
  const scrollRef = useRef<HTMLDivElement>(null);
  const abortRef = useRef<AbortController | null>(null);
  const endedRef = useRef(false);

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

  useEffect(() => {
    let cancelled = false;
    api<{ collections: CollectionRow[] }>('/api/collections')
      .then((c) => !cancelled && setCollections(c.collections))
      .catch(() => undefined); // chat works without the list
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

  async function run(body: { message?: string; regenerate?: boolean; attachments?: string[]; collectionIds?: string[] }) {
    if (abortRef.current) return; // one turn at a time
    const controller = new AbortController();
    abortRef.current = controller;
    const pendingId = newId();
    const startedNewConversation = !convIdRef.current;

    setError(undefined);
    setNotice(undefined);
    setMemoryNote(undefined);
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
        // Only what the server reports as placed in the prompt is shown as supplied.
        const used = event.memory?.used ?? [];
        const images = event.documents?.images;
        update((m) => {
          const { memoryUsed: _old, images: _images, ...rest } = m;
          return { ...rest, ...(used.length > 0 ? { memoryUsed: used } : {}), ...(images ? { images } : {}) };
        });
      } else if (event.type === 'sources') {
        // What the server recorded as supplied, with `cited` set from the reply's own text.
        update((m) => ({ ...m, sources: event.sources, ...(event.removedMarkers.length ? { removedMarkers: event.removedMarkers } : {}) }));
      } else if (event.type === 'memory') {
        setMemoryNote(memoryNotice(event));
      } else if (event.type === 'delta' || event.type === 'revision') {
        update((m) => ({ ...m, content }));
      }
      setLive({ thinking: view.thinking, ...(view.status ? { status: view.status } : {}) });
    };

    let outcome: TurnOutcome;
    try {
      outcome = await runTurn({
        // The mode is saved in settings; the server applies it (and the privacy rules) itself.
        body: {
          conversationId: convIdRef.current,
          ...body,
          // For a conversation that does not exist yet, how it should be created.
          ...(!convIdRef.current && memoryInfo.temporary ? { temporary: true } : {}),
          ...(!convIdRef.current && memoryInfo.projectId ? { projectId: memoryInfo.projectId, ...(memoryInfo.isolated ? { isolated: true } : {}) } : {}),
        },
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
        const serverId = 'messageId' in outcome ? outcome.messageId : undefined;
        return [{ ...rest, ...(status ? { status } : {}), ...(serverId ? { serverId } : {}) }];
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
    if (startedNewConversation && convIdRef.current && outcome.kind !== 'error' && !endedRef.current) {
      router.replace(`/c/${convIdRef.current}`);
    }
  }

  function send(text: string, extras: SendExtras = { attachments: [], collectionIds: [] }) {
    if (streaming) return;
    setMessages((prev) => [...prev, { id: newId(), role: 'user', content: text, ...(extras.attachments.length ? { attachments: extras.attachments } : {}) }]);
    void run({
      message: text,
      ...(extras.attachments.length ? { attachments: extras.attachments.map((a) => a.id) } : {}),
      ...(extras.collectionIds.length ? { collectionIds: extras.collectionIds } : {}),
    });
  }

  /** Opens the confirmation for internet research: what will be sent, where, and the limits of the run. */
  async function prepareResearch(text: string, collectionIds: string[]) {
    setError(undefined);
    setResearch({ text, collectionIds, deep: false, busy: true });
    try {
      const info = await api<ResearchInfo>('/api/research');
      setResearch({ text, collectionIds, info, deep: false, busy: false });
    } catch (e) {
      setResearch(undefined);
      setError(e instanceof Error ? e.message : 'Internet research is not available.');
    }
  }

  async function startResearch() {
    if (!research?.info?.available) return;
    setResearch({ ...research, busy: true });
    try {
      const { task } = await api<{ task: { id: string } }>('/api/agent/tasks', {
        method: 'POST',
        body: {
          objective: research.text,
          kind: research.deep ? 'deep_research' : 'research',
          internet: true,
          ...(research.collectionIds.length ? { collectionIds: research.collectionIds } : {}),
          ...(convIdRef.current ? { conversationId: convIdRef.current } : {}),
          ...(memoryInfo.temporary ? { temporary: true } : {}),
        },
      });
      router.push(`/agents/${task.id}`);
    } catch (e) {
      setResearch(undefined);
      setError(e instanceof Error ? e.message : 'The research task could not be started.');
    }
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

  /** Starts the typed text as an agent task. The request is assessed first (no model involved): a simple question is better answered by a normal reply. */
  async function startAgentTask(text: string) {
    try {
      const verdict = await api<{ suggestAgent: boolean; suggestedProfile: string }>('/api/agent/assess', { method: 'POST', body: { text } });
      if (!verdict.suggestAgent && !confirm('This looks like something a normal reply can answer. Start an agent task anyway?')) return;
      const { task } = await api<{ task: { id: string } }>('/api/agent/tasks', {
        method: 'POST',
        body: { objective: text, profile: verdict.suggestedProfile, ...(convIdRef.current ? { conversationId: convIdRef.current } : {}), ...(memoryInfo.temporary ? { temporary: true } : {}) },
      });
      router.push(`/agents/${task.id}`);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'The agent task could not be started.');
    }
  }

  return (
    <div className="flex h-full flex-col">
      <ConversationMemoryBar
        conversationId={convIdRef.current}
        value={memoryInfo}
        onChange={setMemoryInfo}
        onError={setError}
        disabled={streaming}
        onEnd={() => {
          const id = convIdRef.current;
          if (!id || !confirm('End this temporary chat and delete it now?')) return;
          // A reply still arriving is stopped, and must not navigate back to the deleted chat.
          endedRef.current = true;
          abortRef.current?.abort();
          void api(`/api/conversations/${id}`, { method: 'DELETE' })
            .then(() => router.push('/'))
            .catch((err: unknown) => {
              endedRef.current = false;
              setError(err instanceof Error ? err.message : 'The chat could not be deleted.');
            });
        }}
      />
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
            <MessageBubble key={m.id} message={m} reasoning={reasoning[m.id]} conversationId={convIdRef.current} />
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
            {memoryNote && (
              <p className="text-sm text-[var(--text-muted)]" data-testid="memory-note">
                {memoryNote}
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
      {research && (
        <div className="border-t border-[var(--border)] bg-[var(--bg-subtle)] p-3 text-sm" role="dialog" aria-label="Internet research" data-testid="research-confirm">
          <div className="mx-auto max-w-3xl">
            <p className="font-medium">Research on the internet</p>
            {research.busy && !research.info && <p className="text-[var(--text-muted)]">Checking…</p>}
            {research.info && !research.info.available && (
              <p className="mt-1 text-red-500" data-testid="research-unavailable">
                Internet research cannot be used right now: {research.info.reason}.
                {research.info.reason?.includes('no search service') ? ' Set CORTEXCHAT_SEARXNG_URL (your own SearXNG instance) or BRAVE_SEARCH_API_KEY in the .env file and restart.' : ''}
              </p>
            )}
            {research.info?.available && research.info.provider && (
              <>
                <p className="mt-1 text-[var(--text-muted)]">
                  Search queries made from your question will be sent to <strong className="text-[var(--text)]">{research.info.provider.destination}</strong> ({research.info.provider.name}; {research.info.provider.costNote}), and the pages found will be retrieved from their own sites. Your memory, documents and files are not
                  included in queries; a query that would contain text from them is not sent without your approval.
                </p>
                <p className="mt-1 break-words">
                  Question: <span className="text-[var(--text-muted)]">{research.text.slice(0, 400)}</span>
                </p>
                <label className="mt-2 flex items-center gap-2 text-xs">
                  <input type="checkbox" checked={research.deep} onChange={(e) => setResearch({ ...research, deep: e.target.checked })} data-testid="research-deep" />
                  Deep research: up to {research.info.limits.deep_research.rounds} rounds, {research.info.limits.deep_research.maxSearches} searches and {research.info.limits.deep_research.maxSources} pages (otherwise {research.info.limits.research.maxSearches} searches and{' '}
                  {research.info.limits.research.maxSources} pages). Slower.
                </label>
              </>
            )}
            <div className="mt-2 flex gap-2">
              {research.info?.available && (
                <button type="button" disabled={research.busy} onClick={() => void startResearch()} className="rounded-md bg-[var(--accent)] px-3 py-1 text-xs text-white disabled:opacity-50" data-testid="research-start">
                  Send and start
                </button>
              )}
              <button type="button" onClick={() => setResearch(undefined)} className="rounded-md border border-[var(--border)] px-3 py-1 text-xs" data-testid="research-cancel">
                Cancel
              </button>
            </div>
          </div>
        </div>
      )}
      <Composer
        onSend={send}
        onStop={stop}
        streaming={streaming}
        mode={config?.settings.mode}
        onModeChange={(mode) => void changeMode(mode)}
        localOnly={config?.localOnly}
        localOnlyLocked={config?.localOnlyByEnvironment}
        onAgentTask={(text) => void startAgentTask(text)}
        onResearch={(text, collectionIds) => void prepareResearch(text, collectionIds)}
        collections={collections}
        projectId={memoryInfo.projectId}
        onError={setError}
      />
    </div>
  );
}
