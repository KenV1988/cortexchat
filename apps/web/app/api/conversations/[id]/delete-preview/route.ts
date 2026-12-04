import { eq } from 'drizzle-orm';
import { conversations, listAllConversationMessages, listConversationMessages } from '@cortexchat/db';
import { getAgentStore } from '../../../../../lib/server/agents';
import { summaryCount } from '../../../../../lib/server/conversations';
import { getDb } from '../../../../../lib/server/db';
import { PublicError, route } from '../../../../../lib/server/http';
import { CONVERSATION_UNDO_MS, memoriesOfConversation } from '../../../../../lib/server/jobs';
import { getArtifactStore, getDocumentStore } from '../../../../../lib/server/knowledge';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * What deleting this conversation removes, counted from what is stored.
 * Memories are reported separately because they are separate records:
 * they stay unless the delete request asks for them (`memories=1`), and
 * even then only those with no other source are deleted.
 */
export const GET = route('api/conversations/[id]/delete-preview', async (_req: Request, context: { params: Promise<{ id: string }> }): Promise<Response> => {
  const { id } = await context.params;
  const db = getDb();
  const [conversation] = await db.select().from(conversations).where(eq(conversations.id, id));
  if (!conversation) throw new PublicError('not found', 404);
  const shown = listConversationMessages(db, id).length;
  const memories = memoriesOfConversation(id);
  return Response.json({
    title: conversation.title,
    temporary: conversation.temporary,
    /** Seconds the delete can be undone; 0 for a temporary conversation, which is removed at once. */
    undoSeconds: conversation.temporary ? 0 : Math.round(CONVERSATION_UNDO_MS / 1000),
    removed: {
      messages: shown,
      earlierVersions: listAllConversationMessages(db, id).length - shown,
      summaries: summaryCount(db, id),
      attachments: getDocumentStore().listDocuments({ conversationId: id, includeSuperseded: true }).length,
      generatedFiles: getArtifactStore().list({ conversationId: id, limit: 1000 }).length,
      agentTasks: getAgentStore().listTasks({ conversationId: id, limit: 500 }).length,
    },
    memories: {
      /** Kept by default; deleted with the conversation only when asked (`memories=1`). */
      onlyFromThisConversation: memories.onlyHere.length,
      /** Also backed by another conversation or source: always kept. */
      alsoFromElsewhere: memories.alsoElsewhere.length,
      keptByDefault: true,
    },
  });
});
