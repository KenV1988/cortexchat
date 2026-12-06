import type { Db } from '@cortexchat/db';
import { significantStems, extractIdentifiers, identifierTokens, type TimeRange } from '@cortexchat/core';
import { buildFtsQuery } from './sqliteMemoryStore.js';

export interface RecalledMessage {
  id: string;
  conversationId: string;
  conversationTitle: string;
  role: 'user' | 'assistant';
  content: string;
  createdAt: number;
  /** True when it comes from the conversation being answered (an older part no longer in the window). */
  sameConversation: boolean;
}

export interface MessageRecallRequest {
  text: string;
  ownerId: string;
  conversationId: string;
  /** Messages at or after this time in the current conversation are already in the prompt. */
  windowStartsAt?: number;
  /** Search other conversations too. Off for a simple request; on when it refers back to earlier work. */
  acrossConversations: boolean;
  /** When set, only conversations of this project are searched (project isolation). */
  onlyProjectId?: string;
  /** Conversations of these projects are never searched from another conversation (confidential projects, `decideAccess`). */
  excludeProjectIds?: readonly string[];
  timeRange?: TimeRange;
  limit?: number;
}

interface Client {
  prepare(sql: string): { all(...params: unknown[]): unknown[] };
}

/**
 * Finds original messages that match a request, through the full-text
 * index over stored messages. This is how a detail that a summary
 * compressed away — an address, a setting, an exact wording — is still
 * available: the original message is looked up and quoted.
 *
 * Temporary conversations and conversations the user asked not to be
 * remembered are never searched from another conversation.
 */
export function recallMessages(db: Db, request: MessageRecallRequest): RecalledMessage[] {
  const stems = significantStems(request.text);
  const phrases = extractIdentifiers(request.text).map(identifierTokens).filter((p) => p.length > 0);
  const match = buildFtsQuery(stems, phrases);
  if (!match && !request.timeRange) return [];
  const limit = Math.min(request.limit ?? 6, 20);
  const client = (db as unknown as { $client: Client }).$client;

  // Only what the conversations show now: no deleted conversation, no replaced version of a message.
  const where: string[] = ['c.owner_id = ?', 'c.deleted_at IS NULL', 'msg.active = 1'];
  const params: unknown[] = [request.ownerId];
  if (request.acrossConversations) {
    where.push('(msg.conversation_id = ? OR (c.temporary = 0 AND c.no_memory = 0))');
    params.push(request.conversationId);
    if (request.onlyProjectId) {
      where.push('(msg.conversation_id = ? OR c.project_id = ?)');
      params.push(request.conversationId, request.onlyProjectId);
    }
    const excludedProjects = [...new Set(request.excludeProjectIds ?? [])];
    if (excludedProjects.length > 0) {
      where.push(`(msg.conversation_id = ? OR c.project_id IS NULL OR c.project_id NOT IN (${excludedProjects.map(() => '?').join(', ')}))`);
      params.push(request.conversationId, ...excludedProjects);
    }
  } else {
    where.push('msg.conversation_id = ?');
    params.push(request.conversationId);
  }
  if (request.windowStartsAt !== undefined) {
    where.push('NOT (msg.conversation_id = ? AND msg.created_at >= ?)');
    params.push(request.conversationId, request.windowStartsAt);
  }
  if (request.timeRange) {
    where.push('msg.created_at >= ? AND msg.created_at < ?');
    params.push(request.timeRange.from, request.timeRange.to);
  }
  where.push("coalesce(msg.status, '') != 'error'");

  try {
    const rows = match
      ? client
          .prepare(
            `SELECT msg.id, msg.conversation_id AS conversationId, c.title AS conversationTitle, msg.role, msg.content, msg.created_at AS createdAt
               FROM message_fts
               JOIN message_fts_map m ON m.id = message_fts.rowid
               JOIN messages msg ON msg.id = m.message_id
               JOIN conversations c ON c.id = msg.conversation_id
              WHERE message_fts MATCH ? AND ${where.join(' AND ')}
              ORDER BY bm25(message_fts)
              LIMIT ?`,
          )
          .all(match, ...params, limit * 3)
      : client
          .prepare(
            `SELECT msg.id, msg.conversation_id AS conversationId, c.title AS conversationTitle, msg.role, msg.content, msg.created_at AS createdAt
               FROM messages msg JOIN conversations c ON c.id = msg.conversation_id
              WHERE msg.role IN ('user', 'assistant') AND ${where.join(' AND ')}
              ORDER BY msg.created_at DESC
              LIMIT ?`,
          )
          .all(...params, limit * 3);
    const typed = rows as Array<Omit<RecalledMessage, 'sameConversation'>>;
    // What the user wrote is evidence of what was said; prefer it over the assistant's wording.
    const ordered = [...typed.filter((r) => r.role === 'user'), ...typed.filter((r) => r.role !== 'user')];
    return ordered.slice(0, limit).map((r) => ({ ...r, sameConversation: r.conversationId === request.conversationId }));
  } catch {
    return [];
  }
}
