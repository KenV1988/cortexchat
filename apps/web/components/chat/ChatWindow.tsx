'use client';

import { ArrowDown, ChevronDown, ChevronUp, Download, FileText, GitBranch, Search, X } from 'lucide-react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { defaultRangeExtractor, useVirtualizer, type Range as VirtualRange } from '@tanstack/react-virtual';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { api, type Mode, type SettingsInfo } from '../../lib/client/api';
import { EMPTY_REPLY, applyEvent, runTurn, type ReplyView, type StreamEvent, type TurnOutcome } from '../../lib/client/chatStream';
import { findMatches, rangesIn } from '../../lib/client/conversationFind';
import type { ArtifactRow, CollectionRow, ResearchInfo } from '../../lib/client/knowledgeTypes';
import { emitShellEvent, SHELL_EVENTS } from '../../lib/client/shortcuts';
import type { ClientMessage, ConversationMemoryInfo } from '../../lib/client/types';
import type { MessageKey, Translate } from '../../lib/i18n';
import { useI18n } from '../../lib/i18n/client';
import { ConversationMemoryBar } from '../memory/ConversationMemoryBar';
import { LogoMark } from '../shell/Logo';
import { ContextPanel } from '../shell/ShellContext';
import { Button, Checkbox, ConfirmDialog, Dialog, IconButton, Input, Notice, Spinner, useToast } from '../ui';
import { Composer, type SendExtras } from './Composer';
import { MessageRow, type MessageActions } from './MessageRow';

interface Props {
  conversationId?: string;
  initialMessages?: ClientMessage[];
  initialMemory?: ConversationMemoryInfo;
  /** Where this conversation was branched from, when it was. */
  forkedFrom?: { id: string; title: string } | undefined;
}

const NO_MEMORY_INFO: ConversationMemoryInfo = { projectId: null, memoryMode: null, isolated: false, noMemory: false, temporary: false };

/** What the turn is doing right now. Each value is set by a real event of the reply stream, never by a timer. */
type Phase =
  | { kind: 'sending' } // the request left; no event has arrived yet
  | { kind: 'server'; text: string } // a `status` event: queued, switching model, checking the draft
  | { kind: 'prepared'; memories: number; passages: number; model?: string } // `context`/`meta` arrived, no text yet
  | { kind: 'thinking' } // `thinking` events
  | { kind: 'writing' }; // `delta` events

const MEMORY_ACTIONS = new Set(['remembered', 'updated', 'already_known', 'nothing_to_forget', 'conversation_not_remembered', 'project_saved']);

/** What an explicit memory instruction did, in the user's terms. Mirrors what the server really did. */
function memoryNotice(event: { action: string; count: number; reason?: string }, t: Translate): string {
  if (event.action === 'forgotten') return t('chat.memory.forgotten', { count: event.count });
  if (MEMORY_ACTIONS.has(event.action)) return t(`chat.memory.${event.action}` as MessageKey);
  if (event.reason === 'secret') return t('chat.memory.refusedSecret');
  if (event.reason === 'temporary') return t('chat.memory.refusedTemporary');
  if (event.reason === 'memory_disabled' || event.reason === 'read_only') return t('chat.memory.refusedOff');
  return t('chat.memory.unchanged');
}

/** The server's progress lines are English sentences; the ones it is known to send are shown in the interface language. */
function serverStatus(message: string, t: Translate): string {
  if (/^Waiting for another request/i.test(message)) return t('chat.state.queued');
  if (/cannot be loaded right now|could not answer/i.test(message)) return t('chat.state.switchingModel');
  if (/^Checking the draft/i.test(message)) return t('chat.state.reviewing');
  if (/^Rewriting the reply in/i.test(message)) return t('chat.state.rewritingLanguage');
  if (/smaller context|less memory|shorter/i.test(message)) return t('chat.state.retrySmaller');
  if (/^The reasoning used its share/i.test(message)) return t('chat.state.reasoningCut');
  return message;
}

/** Known server notes, shown in the interface language; others as sent. */
function serverNote(note: string | undefined, t: Translate): string | undefined {
  if (note && /^The model reasoned until its budget ran out/i.test(note)) return t('chat.reasoningCutNote');
  if (note && /^Answered by the application from your saved memory/i.test(note)) return t('chat.exactAnswerNote');
  if (note && /^The first reply was in another language/i.test(note)) return t('chat.languageRewrittenNote');
  if (note && /^This reply may not be in the language asked for/i.test(note)) return t('chat.languageUnfixedNote');
  return note;
}

const newId = () => crypto.randomUUID();

/**
 * Up to this many messages every row is in the page (the browser's own
 * find and screen readers see all of them). Above it the list is windowed:
 * only rows near the viewport exist, the rest are kept as data.
 */
const RENDER_ALL = 40;
const OVERSCAN = 6;

/** A first guess of a row's height before the browser measures it; a close guess keeps the scroll bar steady. */
function estimateRow(m: ClientMessage | undefined): number {
  if (!m) return 120;
  const text = m.content ?? '';
  const lines = text.split('\n').length;
  if (m.role === 'user') return 72 + Math.ceil(text.length / 70) * 24 + lines * 4 + (m.attachments?.length ? 40 : 0);
  const fences = Math.floor((text.match(/```/g) ?? []).length / 2);
  return 110 + Math.ceil(text.length / 95) * 26 + lines * 6 + fences * 70;
}

const messageKey = (m: ClientMessage) => m.serverId ?? m.id;

interface ConversationBody {
  conversation: { title: string; forkedFromConversationId?: string | null };
  messages: Array<{ id: string; role: string; content: string; model: string | null; provider: string | null; category: string | null; tier: string | null; escalated: boolean | null; status: string | null }>;
  attachments: Record<string, ClientMessage['attachments']>;
  sourceCounts: Record<string, number>;
  artifacts: ArtifactRow[];
  versions: Record<string, { index: number; count: number }>;
}

export function ChatWindow({ conversationId, initialMessages = [], initialMemory = NO_MEMORY_INFO, forkedFrom }: Props) {
  const { t, fmt } = useI18n();
  const toast = useToast();
  const router = useRouter();
  const params = useSearchParams();
  const [memoryInfo, setMemoryInfo] = useState<ConversationMemoryInfo>(initialMemory);
  const [memoryNote, setMemoryNote] = useState<string | undefined>();
  const [messages, setMessages] = useState<ClientMessage[]>(initialMessages);
  const [versions, setVersions] = useState<Record<string, { index: number; count: number }>>({});
  const [artifacts, setArtifacts] = useState<ArtifactRow[]>([]);
  const [streaming, setStreaming] = useState(false);
  const [phase, setPhase] = useState<Phase | undefined>();
  const [thinking, setThinking] = useState('');
  const [failure, setFailure] = useState<{ message: string; resend?: { text: string; extras: SendExtras } } | undefined>();
  const [problem, setProblem] = useState<string | undefined>();
  const [notice, setNotice] = useState<string | undefined>();
  const [announce, setAnnounce] = useState('');
  const [config, setConfig] = useState<SettingsInfo | undefined>();
  const [collections, setCollections] = useState<CollectionRow[] | undefined>();
  const [research, setResearch] = useState<{ text: string; collectionIds: string[]; info?: ResearchInfo; deep: boolean; busy: boolean } | undefined>();
  const [agentAsk, setAgentAsk] = useState<{ text: string; profile: string } | undefined>();
  const [endAsk, setEndAsk] = useState(false);
  const [atBottom, setAtBottom] = useState(true);
  const [flash, setFlash] = useState<string | undefined>();
  const [find, setFind] = useState<{ query: string; total: number; at: number } | undefined>();
  const [model, setModel] = useState<string | undefined>();
  const convIdRef = useRef(conversationId);
  const scrollRef = useRef<HTMLDivElement>(null);
  const abortRef = useRef<AbortController | null>(null);
  const endedRef = useRef(false);
  const stickRef = useRef(true);
  const messagesRef = useRef(messages);
  messagesRef.current = messages;
  const listRef = useRef<HTMLDivElement>(null);
  /** A row that holds keyboard focus (an open editor, a menu) stays rendered while it is scrolled away. */
  const pinnedRow = useRef<number | undefined>(undefined);
  const [scrollMargin, setScrollMargin] = useState(0);

  // ---- data ---------------------------------------------------------------

  /** Reads the conversation as stored: real ids, which messages have versions, generated files. */
  const sync = useCallback(async () => {
    const id = convIdRef.current;
    if (!id) return;
    try {
      const body = await api<ConversationBody>(`/api/conversations/${id}`);
      setVersions(body.versions ?? {});
      setArtifacts(body.artifacts ?? []);
      setMessages((prev) => {
        // What only the live stream knew (supplied memory, sources, reasons) is kept for the same stored message.
        const live = new Map(prev.map((m) => [m.serverId ?? m.id, m]));
        return body.messages.map((row) => {
          const before = live.get(row.id);
          const unchanged = before && before.id === row.id && before.content === row.content && !before.pending && !before.local && (before.status ?? null) === (row.status === 'partial' || row.status === 'error' ? row.status : null);
          if (unchanged) return before;
          return {
            id: row.id,
            role: row.role as ClientMessage['role'],
            content: row.content,
            ...(row.model ? { model: row.model } : {}),
            ...(row.provider ? { provider: row.provider } : {}),
            ...(row.category ? { category: row.category } : {}),
            ...(row.tier ? { tier: row.tier } : {}),
            ...(row.escalated !== null ? { escalated: row.escalated } : {}),
            ...(row.status === 'partial' || row.status === 'error' ? { status: row.status } : {}),
            ...(body.attachments[row.id]?.length ? { attachments: body.attachments[row.id]! } : {}),
            ...(body.sourceCounts[row.id] ? { sourceCount: body.sourceCounts[row.id]! } : {}),
            ...(before?.memoryUsed ? { memoryUsed: before.memoryUsed } : {}),
            ...(before?.memoryCount ? { memoryCount: before.memoryCount } : {}),
            ...(before?.sources ? { sources: before.sources } : {}),
            ...(before?.removedMarkers ? { removedMarkers: before.removedMarkers } : {}),
            ...(before?.images ? { images: before.images } : {}),
            ...(before?.reasoning ? { reasoning: before.reasoning } : {}),
          } satisfies ClientMessage;
        });
      });
    } catch {
      /* the view keeps what it has; the next turn syncs again */
    }
  }, []);

  useEffect(() => {
    void sync();
  }, [sync]);

  // Leaving the page stops the request; the server keeps whatever had arrived.
  useEffect(() => () => abortRef.current?.abort(), []);

  useEffect(() => {
    let cancelled = false;
    api<SettingsInfo>('/api/settings')
      .then((c) => !cancelled && setConfig(c))
      .catch(() => undefined); // the chat works without it; the server applies the saved mode
    api<{ collections: CollectionRow[] }>('/api/collections')
      .then((c) => !cancelled && setCollections(c.collections))
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, []);

  const changeMode = useCallback(
    async (mode: Mode) => {
      try {
        setConfig(await api<SettingsInfo>('/api/settings', { method: 'PUT', body: { mode } }));
      } catch {
        setProblem(t('chat.problem.mode'));
      }
    },
    [t],
  );

  // ---- scrolling ----------------------------------------------------------

  const onScroll = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    const near = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
    stickRef.current = near;
    setAtBottom(near);
  }, []);

  const toBottom = useCallback((smooth = false) => {
    const el = scrollRef.current;
    if (!el) return;
    stickRef.current = true;
    // From far up a smooth scroll would render every row on the way; jump instead.
    const near = el.scrollHeight - el.scrollTop < el.clientHeight * 4;
    el.scrollTo({ top: el.scrollHeight, behavior: smooth && near ? 'smooth' : 'auto' });
  }, []);

  // ---- the message list (windowed) ----------------------------------------

  const getItemKey = useCallback((index: number) => (messages[index] ? messages[index]!.id : index), [messages]);
  const estimateSize = useCallback((index: number) => estimateRow(messagesRef.current[index]), []);
  const rangeExtractor = useCallback((range: VirtualRange) => {
    if (range.count <= RENDER_ALL) return Array.from({ length: range.count }, (_, i) => i);
    const indexes = defaultRangeExtractor(range);
    const pinned = pinnedRow.current;
    if (pinned !== undefined && pinned < range.count && !indexes.includes(pinned)) return [...indexes, pinned].sort((a, b) => a - b);
    return indexes;
  }, []);
  const virtualizer = useVirtualizer({
    count: messages.length,
    getScrollElement: () => scrollRef.current,
    estimateSize,
    getItemKey,
    rangeExtractor,
    overscan: OVERSCAN,
    scrollMargin,
    // Before the page is measured (and on the server) the window starts at the newest messages.
    initialRect: { width: 800, height: 900 },
    initialOffset: () => Number.MAX_SAFE_INTEGER,
  });
  const virtualItems = virtualizer.getVirtualItems();

  // Where the list starts inside the scrolling area (below the "continued from" line).
  useLayoutEffect(() => {
    const top = listRef.current?.offsetTop ?? 0;
    if (top !== scrollMargin) setScrollMargin(top);
  });

  // New text follows the bottom only while the reader is already there; someone reading earlier text is left alone.
  // Runs after every render: rows measured after a render can change the height again.
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el || !stickRef.current) return;
    if (el.scrollHeight - el.scrollTop - el.clientHeight > 1) el.scrollTop = el.scrollHeight;
  });

  // The same when a size changes without a render of this window: the view becoming visible (it can be
  // laid out while hidden, at height 0), the window being resized, a row's code or picture finishing layout.
  useEffect(() => {
    const el = scrollRef.current;
    const content = listRef.current?.parentElement;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => {
      if (stickRef.current && el.scrollHeight - el.scrollTop - el.clientHeight > 1) el.scrollTop = el.scrollHeight;
    });
    observer.observe(el);
    if (content) observer.observe(content);
    return () => observer.disconnect();
  }, []);

  /** Brings a message into the window (rendering it if needed), then calls `then` with its element. */
  const reveal = useCallback(
    (index: number, then?: (el: HTMLElement) => void) => {
      stickRef.current = false;
      virtualizer.scrollToIndex(index, { align: 'center' });
      let tries = 0;
      const step = () => {
        const message = messagesRef.current[index];
        const el = message ? document.getElementById(`m-${messageKey(message)}`) : null;
        // One more frame after the row appears, so its measured height is in place.
        if (el && tries > 0) return then?.(el);
        tries += 1;
        if (tries < 40) requestAnimationFrame(step);
      };
      requestAnimationFrame(step);
    },
    [virtualizer],
  );

  // A link from search (?m=<message id>) opens at that message, once.
  const target = params.get('m');
  const shownTarget = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (!target || shownTarget.current === target) return;
    const index = messages.findIndex((m) => messageKey(m) === target);
    if (index < 0) return;
    shownTarget.current = target;
    reveal(index, (el) => el.scrollIntoView({ block: 'center' }));
    setFlash(target);
    const timer = setTimeout(() => setFlash(undefined), 2500);
    return () => clearTimeout(timer);
  }, [target, messages, reveal]);

  // ---- one turn -----------------------------------------------------------

  const run = useCallback(
    async (request: { url?: string; body: Record<string, unknown>; resend?: { text: string; extras: SendExtras } }) => {
      if (abortRef.current) return; // one turn at a time
      const controller = new AbortController();
      abortRef.current = controller;
      const pendingId = newId();
      const startedNewConversation = !convIdRef.current;

      setFailure(undefined);
      setProblem(undefined);
      setNotice(undefined);
      setMemoryNote(undefined);
      setThinking('');
      setStreaming(true);
      setPhase({ kind: 'sending' });
      stickRef.current = true;
      setMessages((prev) => [...prev, { id: pendingId, role: 'assistant', content: '', pending: true }]);

      const update = (patch: (m: ClientMessage) => ClientMessage) => setMessages((prev) => prev.map((m) => (m.id === pendingId ? patch(m) : m)));

      let view: ReplyView = EMPTY_REPLY;
      let prepared: { memories: number; passages: number; model?: string } = { memories: 0, passages: 0 };
      const onEvent = (event: StreamEvent) => {
        view = applyEvent(view, event);
        const content = view.content;
        switch (event.type) {
          case 'meta': {
            const r = event.routing;
            prepared = { ...prepared, model: r.model };
            update((m) => ({ ...m, content, model: r.model, provider: r.provider, category: r.category, tier: r.tier, escalated: r.escalated, reasoning: r.reasoning }));
            setPhase({ kind: 'prepared', ...prepared });
            break;
          }
          case 'context': {
            // Only what the server reports as placed in the prompt is shown as supplied.
            const used = event.memory?.used ?? [];
            const images = event.documents?.images;
            prepared = { ...prepared, memories: used.length, passages: event.documents?.supplied ?? 0 };
            update((m) => {
              const { memoryUsed: _old, images: _images, ...rest } = m;
              return { ...rest, ...(event.notes.length ? { reasoning: [...(m.reasoning ?? []), ...event.notes] } : {}), ...(used.length > 0 ? { memoryUsed: used } : {}), ...(images ? { images } : {}) };
            });
            setPhase({ kind: 'prepared', ...prepared });
            break;
          }
          case 'sources':
            // What the server recorded as supplied, with `cited` set from the reply's own text.
            update((m) => ({ ...m, sources: event.sources, ...(event.removedMarkers.length ? { removedMarkers: event.removedMarkers } : {}) }));
            break;
          case 'memory':
            setMemoryNote(memoryNotice(event, t));
            break;
          case 'status':
            setPhase({ kind: 'server', text: event.message });
            break;
          case 'thinking':
            setThinking(view.thinking);
            setPhase((prev) => (prev?.kind === 'thinking' ? prev : { kind: 'thinking' }));
            break;
          case 'revision':
            update((m) => ({ ...m, content }));
            break;
          case 'delta':
            update((m) => ({ ...m, content }));
            setPhase((prev) => (prev?.kind === 'writing' ? prev : { kind: 'writing' }));
            break;
        }
      };

      let outcome: TurnOutcome;
      try {
        outcome = await runTurn({
          ...(request.url ? { url: request.url } : {}),
          body: request.url
            ? request.body
            : {
                conversationId: convIdRef.current,
                ...request.body,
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
        setPhase(undefined);
        setThinking('');
      }

      const status: ClientMessage['status'] = outcome.kind === 'complete' ? undefined : outcome.kind === 'error' ? 'error' : 'partial';

      // Finalize the pending row: keep any text that arrived, drop it if empty.
      setMessages((prev) =>
        prev.flatMap((m) => {
          if (m.id !== pendingId) return [m];
          if (!m.content) return [];
          const { pending: _pending, status: _status, ...rest } = m;
          const serverId = 'messageId' in outcome ? outcome.messageId : undefined;
          return [{ ...rest, ...(status ? { status } : {}), ...(serverId ? { serverId, id: serverId } : {}) }];
        }),
      );

      if (outcome.kind === 'error') {
        setFailure({ message: outcome.message, ...(request.resend && !convIdRef.current ? { resend: request.resend } : {}) });
        setAnnounce(t('chat.announce.failed'));
      } else if (outcome.kind === 'partial') {
        setNotice(t('chat.partialNote'));
        setAnnounce(t('chat.announce.partial'));
      } else if (outcome.kind === 'stopped') {
        setNotice(t('chat.stoppedNote'));
        setAnnounce(t('chat.announce.stopped'));
      } else {
        const facts = [
          outcome.review === 'revised' ? t('chat.reviewRevised') : outcome.review === 'unchanged' ? t('chat.reviewUnchanged') : undefined,
          view.notice,
          serverNote(outcome.note, t),
          outcome.performance?.tokensPerSecond ? t('chat.performance', { rate: fmt.number(outcome.performance.tokensPerSecond, { maximumFractionDigits: 1 }), time: fmt.duration(outcome.performance.totalMs) }) : undefined,
        ].filter(Boolean);
        if (facts.length > 0) setNotice(facts.join(' '));
        setAnnounce(t('chat.announce.done'));
      }

      if (endedRef.current) return;
      emitShellEvent(SHELL_EVENTS.conversationsChanged);
      // After an error stay on this view, so the message and Retry remain visible.
      if (startedNewConversation && convIdRef.current && outcome.kind !== 'error') router.replace(`/c/${convIdRef.current}`);
      else await sync();
    },
    [fmt, memoryInfo.isolated, memoryInfo.projectId, memoryInfo.temporary, router, sync, t],
  );
  const runRef = useRef(run);
  runRef.current = run;

  const send = useCallback(
    (text: string, extras: SendExtras = { attachments: [], collectionIds: [] }) => {
      if (abortRef.current) return;
      setMessages((prev) => [...prev, { id: newId(), role: 'user', content: text, local: true, ...(extras.attachments.length ? { attachments: extras.attachments } : {}) }]);
      void runRef.current({
        body: {
          message: text,
          ...(extras.model ? { model: extras.model } : {}),
          ...(extras.attachments.length ? { attachments: extras.attachments.map((a) => a.id) } : {}),
          ...(extras.collectionIds.length ? { collectionIds: extras.collectionIds } : {}),
        },
        resend: { text, extras },
      });
    },
    [],
  );

  const stop = useCallback(() => abortRef.current?.abort(), []);

  /** Stable for the lifetime of the window, so memoized rows never re-render because of them. */
  const actions = useMemo<MessageActions>(
    () => ({
      edit: (messageId, text) => {
        const id = convIdRef.current;
        if (!id || abortRef.current) return;
        // The earlier wording and everything after it stay stored as an earlier version; the view follows the new one.
        setMessages((prev) => {
          const at = prev.findIndex((m) => (m.serverId ?? m.id) === messageId);
          return at < 0 ? prev : [...prev.slice(0, at), { ...prev[at]!, id: newId(), content: text, local: true }];
        });
        void runRef.current({ url: `/api/conversations/${id}/messages/${messageId}/edit`, body: { content: text } });
      },
      regenerate: (messageId) => {
        const id = convIdRef.current;
        if (!id || abortRef.current) return;
        setMessages((prev) => {
          const at = prev.findIndex((m) => (m.serverId ?? m.id) === messageId);
          if (at < 0) return prev;
          return prev[at]!.role === 'assistant' ? prev.slice(0, at) : prev.slice(0, at + 1);
        });
        void runRef.current({ url: `/api/conversations/${id}/messages/${messageId}/regenerate`, body: {} });
      },
      switchVersion: (messageId, step) => {
        const id = convIdRef.current;
        if (!id || abortRef.current) return;
        void (async () => {
          try {
            const list = await api<{ versions: Array<{ id: string; index: number }> }>(`/api/conversations/${id}/messages/${messageId}/versions`);
            const current = list.versions.find((v) => v.id === messageId);
            const next = list.versions.find((v) => v.index === (current?.index ?? 0) + step);
            if (!next) return;
            await api(`/api/conversations/${id}/messages/${messageId}/versions/${next.id}/activate`, { method: 'POST', body: {} });
            stickRef.current = false;
            await sync();
          } catch {
            setProblem(t('chat.problem.version'));
          }
        })();
      },
      branch: (messageId) => {
        const id = convIdRef.current;
        if (!id) return;
        void api<{ id: string }>(`/api/conversations/${id}/branch`, { method: 'POST', body: { messageId } })
          .then((created) => {
            emitShellEvent(SHELL_EVENTS.conversationsChanged);
            toast({ tone: 'success', message: t('chat.branched') });
            router.push(`/c/${created.id}`);
          })
          .catch(() => setProblem(t('chat.problem.branch')));
      },
    }),
    [router, sync, t, toast],
  );

  const retry = useCallback(() => {
    if (abortRef.current) return;
    if (failure?.resend) {
      // Nothing was stored: send the same message again.
      const { text, extras } = failure.resend;
      setMessages((prev) => prev.filter((m) => !m.local));
      send(text, extras);
      return;
    }
    const last = messagesRef.current[messagesRef.current.length - 1];
    if (last && convIdRef.current && !last.local) actions.regenerate(last.serverId ?? last.id);
  }, [actions, failure, send]);

  // ---- research and agent tasks -------------------------------------------

  /** Opens the confirmation for internet research: what will be sent, where, and the limits of the run. */
  async function prepareResearch(text: string, collectionIds: string[]) {
    setProblem(undefined);
    setResearch({ text, collectionIds, deep: false, busy: true });
    try {
      const info = await api<ResearchInfo>('/api/research');
      setResearch({ text, collectionIds, info, deep: false, busy: false });
    } catch {
      setResearch(undefined);
      setProblem(t('chat.problem.research'));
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
    } catch {
      setResearch(undefined);
      setProblem(t('chat.problem.researchStart'));
    }
  }

  async function createAgentTask(text: string, profile: string) {
    try {
      const { task } = await api<{ task: { id: string } }>('/api/agent/tasks', {
        method: 'POST',
        body: { objective: text, profile, ...(convIdRef.current ? { conversationId: convIdRef.current } : {}), ...(memoryInfo.temporary ? { temporary: true } : {}) },
      });
      router.push(`/agents/${task.id}`);
    } catch {
      setProblem(t('chat.problem.agent'));
    }
  }

  /** Starts the typed text as an agent task. The request is assessed first (no model involved): a simple question is better answered by a normal reply. */
  async function startAgentTask(text: string) {
    try {
      const verdict = await api<{ suggestAgent: boolean; suggestedProfile: string }>('/api/agent/assess', { method: 'POST', body: { text } });
      if (!verdict.suggestAgent) setAgentAsk({ text, profile: verdict.suggestedProfile });
      else await createAgentTask(text, verdict.suggestedProfile);
    } catch {
      setProblem(t('chat.problem.agent'));
    }
  }

  function endTemporary() {
    const id = convIdRef.current;
    setEndAsk(false);
    if (!id) return;
    // A reply still arriving is stopped, and must not navigate back to the deleted chat.
    endedRef.current = true;
    abortRef.current?.abort();
    void api(`/api/conversations/${id}`, { method: 'DELETE' })
      .then(() => {
        emitShellEvent(SHELL_EVENTS.conversationsChanged);
        router.push('/');
      })
      .catch(() => {
        endedRef.current = false;
        setProblem(t('chat.problem.end'));
      });
  }

  // ---- find in conversation -----------------------------------------------

  const openFind = useCallback(() => setFind((prev) => prev ?? { query: '', total: 0, at: 0 }), []);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.shiftKey && event.key.toLowerCase() === 'f') {
        event.preventDefault();
        openFind();
      } else if (event.key === 'Escape' && abortRef.current && !(event.target instanceof HTMLElement && event.target.closest('[role="dialog"],[role="menu"]'))) {
        abortRef.current.abort();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [openFind]);

  const findQuery = find?.query ?? '';
  const findOpen = find !== undefined;
  // Matches are counted in the messages themselves, so text in rows outside the window is found too.
  const matches = useMemo(() => (findOpen ? findMatches(messages, findQuery) : []), [findOpen, findQuery, messages]);
  const matchesRef = useRef(matches);
  matchesRef.current = matches;
  useEffect(() => {
    setFind((prev) => {
      if (!prev) return prev;
      const at = matches.length ? Math.min(prev.at, matches.length - 1) : 0;
      return prev.total === matches.length && prev.at === at ? prev : { ...prev, total: matches.length, at };
    });
  }, [matches]);

  const findAt = find?.at ?? 0;
  const findTotal = find?.total ?? 0;
  // Moving to a match: its message is brought into the window first, then the words themselves are centred.
  useEffect(() => {
    const match = matchesRef.current[findAt];
    if (!match || !findTotal) return;
    reveal(match.index, (el) => {
      const ranges = rangesIn(el, findQuery);
      const range = ranges[Math.min(match.nth, ranges.length - 1)];
      (range?.startContainer.parentElement ?? el).scrollIntoView({ block: 'center' });
    });
  }, [findAt, findTotal, findQuery, reveal]);

  // Marks the matches in the rows that are rendered, with the CSS Custom Highlight API: no message re-renders to show them.
  const renderedKey = virtualItems.map((v) => v.key).join(' ');
  useEffect(() => {
    const registry = typeof CSS !== 'undefined' ? (CSS as unknown as { highlights?: Map<string, unknown> }).highlights : undefined;
    const HighlightCtor = typeof window !== 'undefined' ? (window as unknown as { Highlight?: new (...ranges: Range[]) => unknown }).Highlight : undefined;
    registry?.delete('cc-find');
    registry?.delete('cc-find-current');
    if (!registry || !HighlightCtor || !matches.length) return;
    const withMatches = new Set(matches.map((m) => m.index));
    const all: Range[] = [];
    for (const index of withMatches) {
      const message = messages[index];
      const el = message && renderedKey.includes(String(message.id)) ? document.getElementById(`m-${messageKey(message)}`) : null;
      if (el) all.push(...rangesIn(el, findQuery));
    }
    if (all.length) registry.set('cc-find', new HighlightCtor(...all));
    const current = matches[findAt];
    const currentMessage = current ? messages[current.index] : undefined;
    const currentEl = currentMessage ? document.getElementById(`m-${messageKey(currentMessage)}`) : null;
    if (current && currentEl) {
      const ranges = rangesIn(currentEl, findQuery);
      const range = ranges[Math.min(current.nth, ranges.length - 1)];
      if (range) registry.set('cc-find-current', new HighlightCtor(range));
    }
  }, [matches, findAt, findQuery, renderedKey, messages]);

  const stepFind = (step: number) => setFind((prev) => (prev && prev.total ? { ...prev, at: (prev.at + step + prev.total) % prev.total } : prev));

  // ---- view ---------------------------------------------------------------

  const last = messages[messages.length - 1];
  const lastReply = [...messages].reverse().find((m) => m.role === 'assistant' && !m.pending);
  const lastReplyId = lastReply ? (lastReply.serverId ?? lastReply.id) : undefined;
  const canRetry = !streaming && messages.length > 0 && (failure !== undefined || last?.role === 'user' || last?.status !== undefined);
  const attached = useMemo(() => messages.flatMap((m) => m.attachments ?? []), [messages]);
  const readyArtifacts = artifacts.filter((a) => a.status === 'ready');
  const hasPanel = Boolean(lastReply?.memoryUsed?.length || lastReply?.sources?.length || attached.length || readyArtifacts.length || memoryInfo.projectId);

  const phaseText = !phase
    ? undefined
    : phase.kind === 'sending'
      ? t('chat.state.sending')
      : phase.kind === 'server'
        ? serverStatus(phase.text, t)
        : phase.kind === 'thinking'
          ? t('chat.state.thinking')
          : phase.kind === 'writing'
            ? t('chat.state.writing')
            : [phase.model ? t('chat.state.waitingModel', { model: phase.model }) : t('chat.state.preparing'), phase.memories ? t('chat.state.memories', { count: phase.memories }) : undefined, phase.passages ? t('chat.state.passages', { count: phase.passages }) : undefined]
                .filter(Boolean)
                .join(' · ');

  return (
    <div className="flex h-full min-h-0 flex-col">
      <ConversationMemoryBar conversationId={convIdRef.current} value={memoryInfo} onChange={setMemoryInfo} onError={setProblem} disabled={streaming} onEnd={() => setEndAsk(true)} />

      {find && (
        <div className="border-line bg-surface flex items-center gap-2 border-b px-3 py-1.5" role="search" data-testid="find-bar">
          <Search size={15} className="text-fg-subtle shrink-0" aria-hidden />
          <Input
            autoFocus
            value={find.query}
            onChange={(event) => setFind({ query: event.target.value, total: find.total, at: 0 })}
            onKeyDown={(event) => {
              if (event.key === 'Enter') stepFind(event.shiftKey ? -1 : 1);
              if (event.key === 'Escape') {
                event.stopPropagation();
                setFind(undefined);
              }
            }}
            placeholder={t('chat.find.placeholder')}
            aria-label={t('chat.find.placeholder')}
            className="h-control-sm max-w-xs"
            data-testid="find-input"
          />
          <span className="text-fg-muted text-xs tabular-nums" aria-live="polite" data-testid="find-count">
            {find.query.trim().length < 2 ? '' : find.total ? t('chat.find.count', { at: find.at + 1, total: find.total }) : t('chat.find.none')}
          </span>
          <IconButton label={t('chat.find.previous')} size="sm" disabled={!find.total} onClick={() => stepFind(-1)}>
            <ChevronUp size={15} aria-hidden />
          </IconButton>
          <IconButton label={t('chat.find.next')} size="sm" disabled={!find.total} onClick={() => stepFind(1)}>
            <ChevronDown size={15} aria-hidden />
          </IconButton>
          <IconButton label={t('common.close')} size="sm" onClick={() => setFind(undefined)}>
            <X size={15} aria-hidden />
          </IconButton>
        </div>
      )}

      <div className="relative min-h-0 flex-1">
        <div ref={scrollRef} onScroll={onScroll} className="relative h-full overflow-y-auto [overflow-anchor:none]" data-testid="chat-scroll">
          <div className="mx-auto flex w-full max-w-reading flex-col gap-5 px-4 py-5 sm:px-6">
            {forkedFrom && (
              <p className="text-fg-muted flex items-center gap-1.5 text-xs" data-testid="branch-origin">
                <GitBranch size={13} aria-hidden />
                {t('chat.branchedFrom')}{' '}
                <Link href={`/c/${forkedFrom.id}`} className="text-accent-fg underline underline-offset-2">
                  {forkedFrom.title}
                </Link>
              </p>
            )}
            {messages.length === 0 && (
              <div className="mt-[12vh] flex flex-col items-center text-center">
                <LogoMark size={40} className="text-accent" />
                <h1 className="text-fg mt-4 text-xl font-semibold">{memoryInfo.temporary ? t('chat.emptyTemporaryTitle') : t('chat.emptyTitle')}</h1>
                <p className="text-fg-muted mt-2 max-w-md text-base">{memoryInfo.temporary ? t('chat.emptyTemporaryBody') : t('chat.emptyBody')}</p>
                {config && !config.settings.setupCompleted && (
                  <Link href="/setup" className="border-accent text-accent-fg mt-5 rounded-md border px-3 py-1.5 text-base font-medium">
                    {t('chat.setup')}
                  </Link>
                )}
              </div>
            )}

            {/* Only the rows near the viewport are rendered; each is measured once it is in the page. */}
            <div
              ref={listRef}
              className="group/list relative w-full"
              data-busy={streaming}
              data-testid="message-list"
              data-count={messages.length}
              style={{ height: virtualizer.getTotalSize() }}
              onFocus={(event) => {
                const row = (event.target as HTMLElement).closest<HTMLElement>('[data-index]');
                pinnedRow.current = row ? Number(row.dataset.index) : undefined;
              }}
            >
              {virtualItems.map((item) => {
                const m = messages[item.index];
                if (!m) return null;
                const id = messageKey(m);
                return (
                  <div
                    key={item.key}
                    data-index={item.index}
                    ref={virtualizer.measureElement}
                    className={`absolute inset-x-0 ${item.index < messages.length - 1 ? 'pb-5' : ''}`}
                    // `top`, not a transform: a sticky code-block header inside a transformed row sticks in the wrong place.
                    style={{ top: item.start - scrollMargin }}
                  >
                    <MessageRow message={m} conversationId={convIdRef.current} version={versions[id]} canRegenerate={id === lastReplyId} flash={flash === id} actions={actions} />
                  </div>
                );
              })}
            </div>

            {phaseText && (
              <div className="text-fg-muted text-sm" data-testid="turn-state" data-phase={phase?.kind}>
                <p className="flex items-center gap-2">
                  <Spinner size={13} />
                  {phaseText}
                </p>
                {thinking && (
                  <details className="mt-1">
                    <summary className="cursor-pointer text-xs">{t('chat.state.thinkingText')}</summary>
                    <p className="mt-1 max-h-40 overflow-y-auto text-xs whitespace-pre-wrap">{thinking}</p>
                  </details>
                )}
              </div>
            )}

            {failure && (
              <Notice
                tone="danger"
                title={t('chat.failedTitle')}
                data-testid="chat-error"
                actions={
                  canRetry && (
                    <Button size="sm" onClick={retry} data-testid="retry">
                      {t('common.retry')}
                    </Button>
                  )
                }
              >
                <p>{t('chat.failedBody')}</p>
                <details className="mt-1">
                  <summary className="text-fg-muted cursor-pointer text-xs">{t('common.technicalDetails')}</summary>
                  <p className="text-fg-muted mt-1 font-mono text-xs break-words">{failure.message}</p>
                </details>
              </Notice>
            )}
            {problem && (
              <Notice tone="warning" data-testid="chat-problem">
                {problem}
              </Notice>
            )}
            {memoryNote && (
              <p className="text-fg-muted text-sm" data-testid="memory-note">
                {memoryNote}
              </p>
            )}
            {notice && !failure && (
              <p className="text-fg-muted text-xs" data-testid="turn-note">
                {notice}
              </p>
            )}
            {canRetry && !failure && convIdRef.current && (
              <div>
                <Button size="sm" onClick={retry} data-testid="retry">
                  {t('common.retry')}
                </Button>
              </div>
            )}
          </div>
        </div>
        {!atBottom && (
          <IconButton label={t('chat.scrollLatest')} variant="secondary" onClick={() => toBottom(true)} className="shadow-pop absolute bottom-3 left-1/2 -translate-x-1/2 rounded-full" data-testid="scroll-latest">
            <ArrowDown size={16} aria-hidden />
          </IconButton>
        )}
      </div>

      <div className="sr-only" aria-live="polite" role="status">
        {announce}
      </div>

      <Composer
        conversationId={convIdRef.current}
        temporary={memoryInfo.temporary}
        onSend={send}
        onStop={stop}
        streaming={streaming}
        mode={config?.settings.mode}
        onModeChange={(mode) => void changeMode(mode)}
        model={model}
        onModelChange={setModel}
        localOnly={config?.localOnly}
        localOnlyLocked={config?.localOnlyByEnvironment}
        onAgentTask={(text) => void startAgentTask(text)}
        onResearch={(text, collectionIds) => void prepareResearch(text, collectionIds)}
        onFind={openFind}
        collections={collections}
        projectId={memoryInfo.projectId}
        onError={setProblem}
      />

      <Dialog
        open={research !== undefined}
        onOpenChange={(open) => !open && setResearch(undefined)}
        title={t('chat.research.title')}
        data-testid="research-confirm"
        footer={
          <>
            <Button variant="ghost" onClick={() => setResearch(undefined)} data-testid="research-cancel">
              {t('common.cancel')}
            </Button>
            {research?.info?.available && (
              <Button variant="primary" busy={research.busy} onClick={() => void startResearch()} data-testid="research-start">
                {t('chat.research.start')}
              </Button>
            )}
          </>
        }
      >
        {research?.busy && !research.info && (
          <p className="text-fg-muted flex items-center gap-2 text-sm">
            <Spinner size={14} /> {t('common.loading')}
          </p>
        )}
        {research?.info && !research.info.available && (
          <Notice tone="warning" title={t('chat.research.unavailable')} data-testid="research-unavailable">
            <p>{research.info.reason}</p>
            {research.info.reason?.includes('no search service') && <p className="mt-1">{t('chat.research.noProvider')}</p>}
          </Notice>
        )}
        {research?.info?.available && research.info.provider && (
          <div className="flex flex-col gap-3 text-sm">
            <Notice tone="warning" title={t('chat.research.leaves')}>
              {t('chat.research.destination', { destination: research.info.provider.destination, name: research.info.provider.name })} {research.info.provider.costNote}
            </Notice>
            <p className="text-fg-muted">{t('chat.research.privacy')}</p>
            <p className="break-words">
              <span className="font-medium">{t('chat.research.question')}</span> <span className="text-fg-muted">{research.text.slice(0, 400)}</span>
            </p>
            <label className="flex items-start gap-2">
              <Checkbox checked={research.deep} onChange={(event) => setResearch({ ...research, deep: event.target.checked })} className="mt-0.5" data-testid="research-deep" />
              <span>
                <span className="font-medium">{t('chat.research.deep')}</span>
                <span className="text-fg-muted block text-xs">
                  {t('chat.research.limits', {
                    rounds: research.info.limits.deep_research.rounds,
                    deepSearches: research.info.limits.deep_research.maxSearches,
                    deepSources: research.info.limits.deep_research.maxSources,
                    searches: research.info.limits.research.maxSearches,
                    sources: research.info.limits.research.maxSources,
                  })}
                </span>
              </span>
            </label>
          </div>
        )}
      </Dialog>

      <ConfirmDialog
        open={agentAsk !== undefined}
        onOpenChange={(open) => !open && setAgentAsk(undefined)}
        title={t('chat.agentAsk.title')}
        description={t('chat.agentAsk.body')}
        confirmLabel={t('chat.agentAsk.confirm')}
        onConfirm={() => {
          const ask = agentAsk;
          setAgentAsk(undefined);
          if (ask) void createAgentTask(ask.text, ask.profile);
        }}
      />
      <ConfirmDialog open={endAsk} onOpenChange={setEndAsk} title={t('chat.endTemporary.title')} description={t('chat.endTemporary.body')} confirmLabel={t('chat.endTemporary.confirm')} variant="danger" onConfirm={endTemporary} />

      {hasPanel && (
        <ContextPanel title={t('chat.panel.title')}>
          <div className="flex flex-col gap-5 p-4 text-sm" data-testid="chat-context">
            {memoryInfo.projectId && (
              <section>
                <h3 className="text-fg-subtle mb-1 text-xs font-semibold uppercase">{t('chat.panel.project')}</h3>
                <Link href={`/projects/${memoryInfo.projectId}`} className="text-accent-fg underline underline-offset-2">
                  {t('chat.panel.openProject')}
                </Link>
              </section>
            )}
            {lastReply?.memoryUsed && lastReply.memoryUsed.length > 0 && (
              <section>
                <h3 className="text-fg-subtle mb-1 text-xs font-semibold uppercase">{t('chat.panel.memory', { count: lastReply.memoryUsed.length })}</h3>
                <p className="text-fg-muted mb-1.5 text-xs">{t('chat.panel.memoryHint')}</p>
                <ul className="flex flex-col gap-1.5">
                  {lastReply.memoryUsed.map((m) => (
                    <li key={m.id}>
                      <Link href={`/memory?id=${encodeURIComponent(m.id)}`} className="hover:underline">
                        {m.content.length > 160 ? `${m.content.slice(0, 160)}…` : m.content}
                      </Link>
                    </li>
                  ))}
                </ul>
              </section>
            )}
            {lastReply?.sources && lastReply.sources.length > 0 && (
              <section>
                <h3 className="text-fg-subtle mb-1 text-xs font-semibold uppercase">{t('chat.panel.sources', { count: lastReply.sources.length })}</h3>
                <ul className="flex flex-col gap-1.5">
                  {lastReply.sources.map((s) => (
                    <li key={s.n} className="flex gap-1.5">
                      <span className="text-fg-muted font-mono text-xs">S{s.n}</span>
                      <span className="min-w-0">
                        <span className="break-words">{s.title}</span>
                        <span className="text-fg-muted block text-xs">
                          {s.where ? `${s.where} · ` : ''}
                          {s.cited ? t('chat.panel.cited') : t('chat.panel.notCited')}
                        </span>
                      </span>
                    </li>
                  ))}
                </ul>
              </section>
            )}
            {attached.length > 0 && (
              <section>
                <h3 className="text-fg-subtle mb-1 text-xs font-semibold uppercase">{t('chat.panel.attachments', { count: attached.length })}</h3>
                <ul className="flex flex-col gap-1">
                  {attached.map((a, index) => (
                    <li key={`${a.id}:${index}`} className="flex items-center gap-1.5">
                      <FileText size={13} className="text-fg-subtle shrink-0" aria-hidden />
                      <span className="truncate">{a.filename}</span>
                      <span className="text-fg-muted shrink-0 text-xs">{fmt.bytes(a.sizeBytes)}</span>
                    </li>
                  ))}
                </ul>
              </section>
            )}
            {readyArtifacts.length > 0 && (
              <section data-testid="chat-artifacts">
                <h3 className="text-fg-subtle mb-1 text-xs font-semibold uppercase">{t('chat.panel.files', { count: readyArtifacts.length })}</h3>
                <ul className="flex flex-col gap-1">
                  {readyArtifacts.map((a) => (
                    <li key={a.id} className="flex items-center gap-1.5">
                      <Link href={`/files?id=${encodeURIComponent(a.id)}`} className="min-w-0 flex-1 truncate hover:underline">
                        {a.filename}
                      </Link>
                      <a href={`/api/artifacts/${encodeURIComponent(a.id)}/file`} aria-label={t('chat.panel.download', { name: a.filename })} title={t('common.download')} className="text-fg-muted hover:text-fg shrink-0">
                        <Download size={14} aria-hidden />
                      </a>
                    </li>
                  ))}
                </ul>
              </section>
            )}
          </div>
        </ContextPanel>
      )}
    </div>
  );
}
