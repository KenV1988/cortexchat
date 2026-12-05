import { eq, inArray, sql } from 'drizzle-orm';
import { conversations, listConversationMessages, messageMemories, messageSources } from '@cortexchat/db';
import { notFound } from 'next/navigation';
import { ChatWindow } from '../../../components/chat/ChatWindow';
import { getDb } from '../../../lib/server/db';
import { getDocumentStore } from '../../../lib/server/knowledge';
import type { ClientMessage } from '../../../lib/client/types';

interface Props {
  params: Promise<{ id: string }>;
}

export default async function ConversationPage({ params }: Props) {
  const { id } = await params;
  const db = getDb();

  const [conversation] = await db.select().from(conversations).where(eq(conversations.id, id));
  // A conversation in the trash is not shown; it can be restored from the conversation list.
  if (!conversation || conversation.deletedAt != null) notFound();

  const rows = listConversationMessages(db, id);
  // How many memories were placed in each reply's prompt (recorded when the reply was generated).
  const replyIds = rows.filter((r) => r.role === 'assistant').map((r) => r.id);
  const used = new Map<string, number>();
  for (let i = 0; i < replyIds.length; i += 400) {
    const counts = db
      .select({ messageId: messageMemories.messageId, n: sql<number>`count(*)` })
      .from(messageMemories)
      .where(inArray(messageMemories.messageId, replyIds.slice(i, i + 400)))
      .groupBy(messageMemories.messageId)
      .all();
    for (const c of counts) used.set(c.messageId, c.n);
  }

  // How many numbered sources each reply was given, and the files sent with each message.
  const sourced = new Map<string, number>();
  for (let i = 0; i < replyIds.length; i += 400) {
    const counts = db
      .select({ messageId: messageSources.messageId, n: sql<number>`count(*)` })
      .from(messageSources)
      .where(inArray(messageSources.messageId, replyIds.slice(i, i + 400)))
      .groupBy(messageSources.messageId)
      .all();
    for (const c of counts) sourced.set(c.messageId, c.n);
  }
  const attached = getDocumentStore().messageAttachments(rows.filter((r) => r.role === 'user').map((r) => r.id));

  const initialMessages: ClientMessage[] = rows.map((r) => ({
    id: r.id,
    role: r.role as ClientMessage['role'],
    content: r.content,
    ...(r.model ? { model: r.model } : {}),
    ...(r.provider ? { provider: r.provider } : {}),
    ...(r.category ? { category: r.category } : {}),
    ...(r.tier ? { tier: r.tier } : {}),
    ...(r.escalated !== null ? { escalated: r.escalated } : {}),
    ...(r.status === 'partial' || r.status === 'error' ? { status: r.status } : {}),
    ...(used.get(r.id) ? { memoryCount: used.get(r.id)! } : {}),
    ...(sourced.get(r.id) ? { sourceCount: sourced.get(r.id)! } : {}),
    ...(attached.get(r.id)?.length ? { attachments: attached.get(r.id)!.map((d) => ({ id: d.id, filename: d.filename, kind: d.kind, status: d.status, sizeBytes: d.sizeBytes })) } : {}),
  }));

  let forkedFrom: { id: string; title: string } | undefined;
  if (conversation.forkedFromConversationId) {
    const [origin] = await db.select({ id: conversations.id, title: conversations.title, deletedAt: conversations.deletedAt }).from(conversations).where(eq(conversations.id, conversation.forkedFromConversationId));
    if (origin && origin.deletedAt == null) forkedFrom = { id: origin.id, title: origin.title };
  }

  const memoryMode = conversation.memoryMode === 'normal' || conversation.memoryMode === 'read_only' || conversation.memoryMode === 'disabled' ? conversation.memoryMode : null;
  return (
    <ChatWindow
      key={id}
      conversationId={id}
      initialMessages={initialMessages}
      {...(forkedFrom ? { forkedFrom } : {})}
      initialMemory={{ projectId: conversation.projectId ?? null, memoryMode, isolated: conversation.isolated === true, noMemory: conversation.noMemory === true, temporary: conversation.temporary === true }}
    />
  );
}
