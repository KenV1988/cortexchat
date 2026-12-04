import ReactMarkdown from 'react-markdown';
import rehypeHighlight from 'rehype-highlight';
import remarkGfm from 'remark-gfm';
import type { ClientMessage } from '../lib/client/types';
import { MessageAttachments } from './knowledge/AttachmentChips';
import { SaveReply } from './knowledge/SaveReply';
import { SourcesPanel } from './knowledge/SourcesPanel';
import { MemoryUsed } from './memory/MemoryUsed';
import { RoutingBadge } from './RoutingBadge';

interface Props {
  message: ClientMessage;
  reasoning?: string[] | undefined;
  conversationId?: string | undefined;
}

export function MessageBubble({ message, reasoning, conversationId }: Props) {
  const isUser = message.role === 'user';

  return (
    <div className={`flex ${isUser ? 'justify-end' : 'justify-start'}`}>
      <div className={`max-w-3xl ${isUser ? 'w-fit' : 'w-full'}`}>
        <div
          className={
            isUser
              ? 'rounded-2xl bg-[var(--accent)] px-4 py-2 text-white'
              : 'prose-chat rounded-2xl px-1 py-1 text-[var(--text)]'
          }
        >
          <ReactMarkdown remarkPlugins={[remarkGfm]} rehypePlugins={[rehypeHighlight]}>
            {message.content || (isUser ? '' : '…')}
          </ReactMarkdown>
        </div>
        {isUser && message.attachments && <MessageAttachments items={message.attachments} />}
        {!isUser && message.images && (
          <p className="mt-1 px-1 text-xs text-[var(--text-muted)]" data-testid="vision-indicator" data-seen={message.images.seenByModel}>
            {message.images.seenByModel
              ? `🖼 ${message.images.count === 1 ? 'The attached picture was' : `${message.images.count} attached pictures were`} sent to a model that accepts images.`
              : `🖼 This model cannot see pictures. Only text recognised in the picture (OCR) was supplied — the reply is not based on what the picture looks like.`}
          </p>
        )}
        {!isUser && message.status && !message.pending && (
          <p className="mt-1 px-1 text-xs text-[var(--text-muted)]">
            {message.status === 'error' ? 'Interrupted by an error — this reply is incomplete.' : 'Incomplete reply.'}
          </p>
        )}
        {!isUser && message.model && (
          <RoutingBadge
            model={message.model}
            provider={message.provider ?? 'unknown'}
            category={message.category}
            tier={message.tier}
            escalated={message.escalated}
            reasoning={reasoning}
          />
        )}
        {!isUser && !message.pending && <SourcesPanel sources={message.sources} count={message.sourceCount} messageId={message.serverId ?? message.id} removedMarkers={message.removedMarkers} />}
        {!isUser && !message.pending && message.content && <SaveReply content={message.content} conversationId={conversationId} />}
        {!isUser && !message.pending && <MemoryUsed used={message.memoryUsed} count={message.memoryCount} messageId={message.serverId ?? message.id} />}
      </div>
    </div>
  );
}
