'use client';

import { AlertTriangle, Check, ChevronLeft, ChevronRight, Copy, Eye, EyeOff, GitBranch, MoreHorizontal, Pencil, RefreshCw } from 'lucide-react';
import { memo, useEffect, useRef, useState } from 'react';
import { useT } from '../../lib/i18n/client';
import type { ClientMessage } from '../../lib/client/types';
import { MessageAttachments } from '../knowledge/AttachmentChips';
import { SaveReply } from '../knowledge/SaveReply';
import { SourcesPanel } from '../knowledge/SourcesPanel';
import { MemoryUsed } from '../memory/MemoryUsed';
import { Button, IconButton, Menu, MenuItem, Spinner, Textarea } from '../ui';
import { Markdown } from './Markdown';
import { RoutingBadge } from './RoutingBadge';

export interface MessageActions {
  edit: (messageId: string, text: string) => void;
  regenerate: (messageId: string) => void;
  switchVersion: (messageId: string, step: -1 | 1) => void;
  branch: (messageId: string) => void;
}

interface Props {
  message: ClientMessage;
  conversationId?: string | undefined;
  /** Position among the stored versions of this message, when there is more than one. */
  version?: { index: number; count: number } | undefined;
  /** True while any reply is being generated: actions that would start another are disabled. */
  /** The newest reply: the one "Write again" applies to. */
  canRegenerate: boolean;
  /** Briefly outlined: the target of a search result or of "find in conversation". */
  flash: boolean;
  actions: MessageActions;
}

/** Counted by the performance test: how often a row's body runs. */
export const renderCounter = { rows: 0 };
/**
 * While a reply is being written, the list wrapper carries data-busy and these
 * controls are dimmed by CSS, so starting and ending a turn re-renders no
 * row. The actions themselves also refuse while a turn runs.
 */
const BUSY = 'group-data-[busy=true]/list:pointer-events-none group-data-[busy=true]/list:opacity-40';
// Development only: lets a browser check count row renders (memoization measurement).
if (process.env.NODE_ENV !== 'production' && typeof window !== 'undefined') (window as unknown as { __ccRowRenders?: typeof renderCounter }).__ccRowRenders = renderCounter;

function CopyButton({ text }: { text: string }) {
  const t = useT();
  const [copied, setCopied] = useState(false);
  return (
    <IconButton
      label={copied ? t('common.copied') : t('chat.copyMessage')}
      size="sm"
      data-testid="copy-message"
      onClick={() => {
        void navigator.clipboard.writeText(text).then(() => {
          setCopied(true);
          setTimeout(() => setCopied(false), 1500);
        });
      }}
    >
      {copied ? <Check size={14} aria-hidden /> : <Copy size={14} aria-hidden />}
    </IconButton>
  );
}

function VersionSwitch({ id, version, actions }: { id: string; version: { index: number; count: number }; actions: MessageActions }) {
  const t = useT();
  return (
    <span className="text-fg-muted flex items-center text-xs" data-testid="version-switch">
      <IconButton label={t('chat.versionPrev')} size="sm" className={BUSY} disabled={version.index <= 1} onClick={() => actions.switchVersion(id, -1)}>
        <ChevronLeft size={14} aria-hidden />
      </IconButton>
      <span aria-label={t('chat.versionOf', { index: version.index, count: version.count })} className="tabular-nums">
        {version.index} / {version.count}
      </span>
      <IconButton label={t('chat.versionNext')} size="sm" className={BUSY} disabled={version.index >= version.count} onClick={() => actions.switchVersion(id, 1)}>
        <ChevronRight size={14} aria-hidden />
      </IconButton>
    </span>
  );
}

function MessageRowInner({ message, conversationId, version, canRegenerate, flash, actions }: Props) {
  renderCounter.rows += 1;
  const t = useT();
  const isUser = message.role === 'user';
  const stored = Boolean(conversationId) && !message.pending && !message.local;
  const id = message.serverId ?? message.id;
  const [editing, setEditing] = useState(false);
  const editor = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    if (editing) editor.current?.focus();
  }, [editing]);

  const cite = (n: number) => window.dispatchEvent(new CustomEvent('cortex:open-source', { detail: { messageId: id, n } }));

  return (
    // content-visibility lets the browser skip layout and paint for rows far from the viewport.
    <article
      id={`m-${id}`}
      data-testid="message"
      data-role={message.role}
      aria-label={isUser ? t('chat.you') : t('chat.assistant')}
      className={`group/msg scroll-mt-4 rounded-lg [contain-intrinsic-size:auto_6rem] [content-visibility:auto] ${flash ? 'outline-accent outline-2 outline-offset-4' : ''}`}
    >
      {isUser ? (
        <div className="flex flex-col items-end">
          {editing ? (
            <div className="border-line-strong bg-surface w-full rounded-xl border p-2">
              <Textarea ref={editor} defaultValue={message.content} aria-label={t('chat.editLabel')} className="max-h-72 min-h-24 border-0 focus-visible:outline-none" data-testid="edit-input" />
              <div className="mt-2 flex flex-wrap items-center justify-between gap-2 px-1">
                <p className="text-fg-muted text-xs">{t('chat.editHint')}</p>
                <div className="flex gap-2">
                  <Button size="sm" variant="ghost" onClick={() => setEditing(false)}>
                    {t('common.cancel')}
                  </Button>
                  <Button
                    size="sm"
                    variant="primary"
                    data-testid="edit-save"
                    onClick={() => {
                      const text = editor.current?.value.trim();
                      setEditing(false);
                      if (text && text !== message.content) actions.edit(id, text);
                    }}
                  >
                    {t('chat.editSend')}
                  </Button>
                </div>
              </div>
            </div>
          ) : (
            <div className="bg-surface-2 text-fg max-w-[min(100%,40rem)] rounded-xl px-3.5 py-2 text-[0.9375rem] leading-relaxed break-words whitespace-pre-wrap">{message.content}</div>
          )}
          {message.attachments && <MessageAttachments items={message.attachments} />}
          {!editing && (
            <div className="mt-0.5 flex h-7 items-center gap-0.5 opacity-0 group-focus-within/msg:opacity-100 group-hover/msg:opacity-100 [@media(hover:none)]:opacity-100">
              {version && <VersionSwitch id={id} version={version} actions={actions} />}
              <CopyButton text={message.content} />
              {stored && (
                <IconButton label={t('chat.edit')} size="sm" className={BUSY} onClick={() => setEditing(true)} data-testid="edit-message">
                  <Pencil size={14} aria-hidden />
                </IconButton>
              )}
            </div>
          )}
        </div>
      ) : (
        <div className="min-w-0">
          {message.content ? (
            <Markdown content={message.content} onCite={cite} />
          ) : (
            message.pending && (
              <p className="text-fg-muted flex items-center gap-2 text-sm">
                <Spinner size={14} />
              </p>
            )
          )}
          {message.images && (
            <p className="text-fg-muted mt-1.5 flex items-start gap-1.5 text-xs" data-testid="vision-indicator" data-seen={message.images.seenByModel}>
              {message.images.seenByModel ? <Eye size={13} className="mt-0.5 shrink-0" aria-hidden /> : <EyeOff size={13} className="text-warning mt-0.5 shrink-0" aria-hidden />}
              <span>{message.images.seenByModel ? t('chat.imagesSeen', { count: message.images.count }) : t('chat.imagesNotSeen')}</span>
            </p>
          )}
          {message.status && !message.pending && (
            <p className="text-warning mt-1.5 flex items-center gap-1.5 text-xs" data-testid="reply-incomplete">
              <AlertTriangle size={13} aria-hidden />
              {message.status === 'error' ? t('chat.replyError') : t('chat.replyPartial')}
            </p>
          )}
          {!message.pending && (
            <div className="mt-1 flex min-h-7 flex-wrap items-center gap-x-1 gap-y-0.5">
              {message.model && <RoutingBadge model={message.model} provider={message.provider ?? 'unknown'} category={message.category} tier={message.tier} escalated={message.escalated} reasoning={message.reasoning} />}
              <span className="flex items-center gap-0.5 opacity-0 group-focus-within/msg:opacity-100 group-hover/msg:opacity-100 [@media(hover:none)]:opacity-100">
                {version && <VersionSwitch id={id} version={version} actions={actions} />}
                {message.content && <CopyButton text={message.content} />}
                {stored && canRegenerate && (
                  <IconButton label={t('chat.regenerate')} title={t('chat.regenerateHint')} size="sm" className={BUSY} onClick={() => actions.regenerate(id)} data-testid="regenerate">
                    <RefreshCw size={14} aria-hidden />
                  </IconButton>
                )}
                {stored && (
                  <Menu
                    trigger={
                      <IconButton label={t('common.more')} size="sm" data-testid="message-more">
                        <MoreHorizontal size={14} aria-hidden />
                      </IconButton>
                    }
                  >
                    <MenuItem icon={<GitBranch size={14} aria-hidden />} onSelect={() => actions.branch(id)} data-testid="branch-here">
                      {t('chat.branch')}
                    </MenuItem>
                  </Menu>
                )}
              </span>
            </div>
          )}
          {!message.pending && <SourcesPanel sources={message.sources} count={message.sourceCount} messageId={id} removedMarkers={message.removedMarkers} />}
          {!message.pending && message.content && <SaveReply content={message.content} conversationId={conversationId} />}
          {!message.pending && <MemoryUsed used={message.memoryUsed} count={message.memoryCount} messageId={id} />}
        </div>
      )}
    </article>
  );
}

/**
 * One message. Memoized on its props: while a reply streams only the row
 * that is being written renders again; every other row keeps its output.
 */
export const MessageRow = memo(MessageRowInner);
