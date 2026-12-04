import { eq, inArray, sql } from 'drizzle-orm';
import { conversations, listConversationMessages, messageMemories } from '@cortexchat/db';
import { notFound } from 'next/navigation';
import { ChatWindow } from '../../../components/ChatWindow';
import { getDb } from '../../../lib/server/db';
import type { ClientMessage } from '../../../lib/client/types';

interface Props {
  params: Promise<{ id: string }>;
}

export default async function ConversationPage({ params }: Props) {
  const { id } = await params;
  const db = getDb();

  const [conversation] = await db.select().from(conversations).where(eq(conversations.id, id));
  if (!conversation) notFound();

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
  }));

  const memoryMode = conversation.memoryMode === 'normal' || conversation.memoryMode === 'read_only' || conversation.memoryMode === 'disabled' ? conversation.memoryMode : null;
  return (
    <ChatWindow
      key={id}
      conversationId={id}
      initialMessages={initialMessages}
      initialMemory={{ projectId: conversation.projectId ?? null, memoryMode, isolated: conversation.isolated === true, noMemory: conversation.noMemory === true, temporary: conversation.temporary === true }}
    />
  );
}
