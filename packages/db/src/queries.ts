import { asc, eq, sql } from 'drizzle-orm';
import type { Db } from './client.js';
import { messages } from './schema.js';

/**
 * A conversation's messages in the order they were written. `created_at` has
 * millisecond resolution, so two messages can share a timestamp; SQLite's
 * rowid (insertion order) breaks the tie deterministically.
 */
export function listConversationMessages(db: Db, conversationId: string): Array<typeof messages.$inferSelect> {
  return db
    .select()
    .from(messages)
    .where(eq(messages.conversationId, conversationId))
    .orderBy(asc(messages.createdAt), sql`rowid`)
    .all();
}
