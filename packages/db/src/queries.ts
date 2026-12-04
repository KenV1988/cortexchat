import { and, asc, eq, sql } from 'drizzle-orm';
import type { Db } from './client.js';
import { conversationSummaries, messages } from './schema.js';

export type MessageRow = typeof messages.$inferSelect;

/**
 * The messages a conversation currently shows — its active path — in the
 * order they were written. `created_at` has millisecond resolution, so two
 * messages can share a timestamp; SQLite's rowid (insertion order) breaks
 * the tie deterministically.
 *
 * Earlier versions (an edited message, a reply that was regenerated) are
 * stored but not returned here, so prompts, summaries and extraction never
 * see them. Use `listAllConversationMessages` to read them.
 */
export function listConversationMessages(db: Db, conversationId: string): MessageRow[] {
  return db
    .select()
    .from(messages)
    .where(and(eq(messages.conversationId, conversationId), eq(messages.active, true)))
    .orderBy(asc(messages.createdAt), sql`rowid`)
    .all();
}

/** Every stored message of a conversation, including versions that are not on the active path. */
export function listAllConversationMessages(db: Db, conversationId: string): MessageRow[] {
  return db.select().from(messages).where(eq(messages.conversationId, conversationId)).orderBy(asc(messages.createdAt), sql`rowid`).all();
}

/** The id of the latest message on the active path: the parent of whatever is written next. */
export function lastActiveMessageId(db: Db, conversationId: string): string | null {
  const rows = listConversationMessages(db, conversationId);
  return rows[rows.length - 1]?.id ?? null;
}

/** Versions of one position in the conversation: the messages that follow the same parent and have the same role. */
export function listMessageVersions(db: Db, message: Pick<MessageRow, 'conversationId' | 'parentId' | 'role'>): MessageRow[] {
  return listAllConversationMessages(db, message.conversationId).filter((m) => (m.parentId ?? null) === (message.parentId ?? null) && m.role === message.role);
}

/**
 * Summaries describe the active path. When the path changes at or before
 * what they cover, they no longer describe the conversation and are
 * removed; the summarizer writes them again from the stored messages.
 */
function dropStaleSummaries(db: Db, conversationId: string, changedFromCreatedAt: number): void {
  const covered = db
    .select({ at: sql<number | null>`max(${conversationSummaries.lastMessageCreatedAt})` })
    .from(conversationSummaries)
    .where(eq(conversationSummaries.conversationId, conversationId))
    .get();
  if (covered?.at != null && covered.at >= changedFromCreatedAt) {
    db.delete(conversationSummaries).where(eq(conversationSummaries.conversationId, conversationId)).run();
  }
}

/**
 * Takes a message and everything after it off the active path. Nothing is
 * deleted: the messages stay stored as an earlier version. Returns how
 * many messages left the path.
 */
export function deactivateFromMessage(db: Db, conversationId: string, messageId: string): number {
  return db.transaction((tx) => {
    const path = listConversationMessages(tx as unknown as Db, conversationId);
    const index = path.findIndex((m) => m.id === messageId);
    if (index < 0) return 0;
    const leaving = path.slice(index);
    for (const m of leaving) tx.update(messages).set({ active: false }).where(eq(messages.id, m.id)).run();
    dropStaleSummaries(tx as unknown as Db, conversationId, leaving[0]!.createdAt);
    return leaving.length;
  });
}

/**
 * Makes a stored version the shown one: the active path becomes its
 * ancestors, the message itself and its most recent continuation. Returns
 * false when the message does not belong to the conversation.
 */
export function activateMessageVersion(db: Db, conversationId: string, messageId: string): boolean {
  return db.transaction((tx) => {
    const all = listAllConversationMessages(tx as unknown as Db, conversationId);
    const byId = new Map(all.map((m) => [m.id, m]));
    const target = byId.get(messageId);
    if (!target) return false;
    const keep = new Set<string>();
    for (let m: MessageRow | undefined = target, guard = 0; m && guard < all.length + 1; m = m.parentId ? byId.get(m.parentId) : undefined, guard++) keep.add(m.id);
    // Continue below the target with the most recently written reply at each step.
    for (let current = target, guard = 0; guard < all.length; guard++) {
      const children = all.filter((m) => m.parentId === current.id);
      const next = children[children.length - 1];
      if (!next) break;
      keep.add(next.id);
      current = next;
    }
    let earliestChange: number | undefined;
    for (const m of all) {
      const active = keep.has(m.id);
      if (m.active !== active) {
        tx.update(messages).set({ active }).where(eq(messages.id, m.id)).run();
        earliestChange = Math.min(earliestChange ?? m.createdAt, m.createdAt);
      }
    }
    if (earliestChange !== undefined) dropStaleSummaries(tx as unknown as Db, conversationId, earliestChange);
    return true;
  });
}
