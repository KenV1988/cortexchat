import type { Db } from '@cortexchat/db';
import { conversations, memoryItems, messages } from '@cortexchat/db';
import { significantStems, stemMatches, tokenizeWords, type MemoryCommand, type MemoryRecord } from '@cortexchat/core';
import { and, desc, eq, lt, sql } from 'drizzle-orm';
import type { IngestPolicy, MemoryIngestor, RejectionReason } from './ingest.js';
import type { ProjectStore } from './projects.js';
import type { SqliteMemoryStore } from './sqliteMemoryStore.js';

/** How memory behaves for a conversation. */
export type MemoryMode = 'normal' | 'read_only' | 'disabled';

export interface CommandContext {
  conversationId: string;
  /** The message that carries the command. */
  messageId: string;
  projectId?: string;
  mode: MemoryMode;
  temporary: boolean;
  policy: IngestPolicy;
}

export type CommandAction = 'remembered' | 'updated' | 'already_known' | 'forgotten' | 'nothing_to_forget' | 'conversation_not_remembered' | 'project_saved' | 'refused';

export interface CommandResult {
  action: CommandAction;
  /** Memories created, changed or (ids only) removed. */
  memoryIds: string[];
  count: number;
  /** Why it was refused (memory is off, a secret, …). */
  reason?: RejectionReason | 'memory_disabled' | 'read_only' | 'temporary';
  /** A factual statement of what happened, given to the model so its reply is truthful. */
  note: string;
}

const REASON_TEXT: Record<RejectionReason, string> = {
  empty: 'there was nothing to store',
  too_long: 'the text is too long for one memory',
  secret: 'it contains what looks like a password, key or token, and secrets are never stored in memory',
  suppressed: 'the user earlier asked for this to be forgotten',
  sensitive: 'the settings say sensitive personal details are not stored',
  instruction_like: 'it reads as an instruction about the assistant\'s own rules, which memory cannot change',
};

/**
 * Carries out an explicit memory instruction from the user ("Remember
 * that…", "Forget…", "Ära seda vestlust meelde jäta"). Returns what really
 * happened, so the assistant never claims to have saved or deleted
 * something it did not.
 */
export function executeMemoryCommand(
  deps: { db: Db; store: SqliteMemoryStore; ingestor: MemoryIngestor; projects: ProjectStore },
  command: MemoryCommand,
  context: CommandContext,
): CommandResult {
  const { db, store, ingestor, projects } = deps;
  const refused = (reason: NonNullable<CommandResult['reason']>, why: string): CommandResult => ({
    action: 'refused',
    memoryIds: [],
    count: 0,
    reason,
    note: `The user asked for a memory operation, but NOTHING was saved: ${why}. Tell the user this plainly; do not say it was remembered.`,
  });

  if (command.type === 'remember' || command.type === 'remember_project') {
    if (context.temporary) return refused('temporary', 'this is a temporary conversation, which never creates memories');
    if (context.mode === 'disabled') return refused('memory_disabled', 'memory is turned off');
    if (context.mode === 'read_only') return refused('read_only', 'memory is in read-only mode, so nothing new is stored');
  }

  switch (command.type) {
    case 'remember': {
      // Preferences, standing instructions and facts about the user apply everywhere; the rest belongs to the project.
      const global = command.layer === 'personal' || command.layer === 'procedural';
      const outcome = ingestor.ingest(
        {
          kind: command.kind,
          layer: command.layer,
          content: command.content,
          ...(!global && context.projectId ? { projectId: context.projectId } : {}),
          conversationId: context.conversationId,
          sourceMessageId: context.messageId,
          quote: command.content,
          provenance: 'user_explicit',
          createdBy: 'command',
          update: command.update,
          longevity: 'permanent',
        },
        context.policy,
      );
      if (outcome.status === 'rejected') return refused(outcome.reason, REASON_TEXT[outcome.reason]);
      if (outcome.status === 'duplicate') {
        return { action: 'already_known', memoryIds: [outcome.record.id], count: 1, note: `This was already in memory ("${outcome.record.content}"); it is now marked as confirmed by the user.` };
      }
      const replaced = outcome.superseded.length;
      return {
        action: replaced > 0 ? 'updated' : 'remembered',
        memoryIds: [outcome.record.id],
        count: 1,
        note:
          `Saved to long-term memory at the user's request: "${outcome.record.content}".` +
          (replaced > 0 ? ` It replaces ${replaced} earlier memor${replaced === 1 ? 'y' : 'ies'}, kept as history.` : '') +
          ' Confirm this briefly.',
      };
    }

    case 'forget': {
      let targets: MemoryRecord[] = [];
      let suppressText: string | undefined;
      if (command.target === null) {
        // "Forget this": what the user said just before.
        const previous = db
          .select()
          .from(messages)
          .where(and(eq(messages.conversationId, context.conversationId), eq(messages.active, true), eq(messages.role, 'user'), lt(messages.createdAt, sql`(SELECT created_at FROM messages WHERE id = ${context.messageId})`)))
          .orderBy(desc(messages.createdAt), sql`rowid DESC`)
          .limit(1)
          .get();
        if (previous) {
          suppressText = previous.content;
          const ids = db.select({ id: memoryItems.id }).from(memoryItems).where(and(eq(memoryItems.ownerId, store.ownerId), eq(memoryItems.sourceMessageId, previous.id))).all();
          targets = store.getMany(ids.map((r) => r.id));
        }
      } else {
        suppressText = command.target;
        const stems = significantStems(command.target);
        if (stems.length > 0) {
          const hits = store.ftsSearch(command.target, 50);
          targets = store.getMany(hits.map((h) => h.id)).filter((record) => {
            if (record.kind === 'summary') return false;
            const words = tokenizeWords(`${record.subject ?? ''} ${record.content}`);
            const matched = stems.filter((s) => words.some((w) => stemMatches(s, w))).length;
            // Every significant word of a short request, or most of a longer one, must be in the memory.
            return stems.length <= 2 ? matched === stems.length : matched / stems.length >= 0.7;
          });
        }
      }
      // A conversation reaches only what it may read: a confidential project's memories are not deleted
      // (or counted) from outside that project. Forget them inside the project or in the Memory Center.
      targets = targets.filter((record) => !record.projectId || record.projectId === context.projectId || !projects.get(record.projectId)?.confidential);
      for (const record of targets) store.delete(record.id, { by: 'command' });
      // Keeps the same information from being learned again from conversations that are still stored.
      if (suppressText && suppressText.length <= 2000) store.addSuppression(suppressText, context.conversationId);
      if (targets.length === 0) {
        return {
          action: 'nothing_to_forget',
          memoryIds: [],
          count: 0,
          note: 'The user asked to forget something. No stored memory matched it, so nothing was deleted; it has been noted that this must not be remembered in future. Say so plainly.',
        };
      }
      return {
        action: 'forgotten',
        memoryIds: targets.map((t) => t.id),
        count: targets.length,
        note:
          `Deleted ${targets.length} stored memor${targets.length === 1 ? 'y' : 'ies'} at the user's request, together with their search index entries, and it will not be learned again. ` +
          'The original conversation messages are a separate record and are still stored until the user deletes that conversation. Tell the user both facts briefly. Do not repeat the deleted information.',
      };
    }

    case 'no_memory': {
      db.update(conversations).set({ noMemory: true }).where(eq(conversations.id, context.conversationId)).run();
      // Remove what was already learned automatically from this conversation; what the user saved by hand stays.
      const learned = db
        .select({ id: memoryItems.id })
        .from(memoryItems)
        .where(and(eq(memoryItems.ownerId, store.ownerId), eq(memoryItems.conversationId, context.conversationId), sql`${memoryItems.createdBy} IN ('extraction', 'system')`))
        .all();
      for (const row of learned) store.delete(row.id, { by: 'command' });
      store.logEvent('conversation_no_memory', undefined, undefined, { conversationId: context.conversationId, removed: learned.length });
      return {
        action: 'conversation_not_remembered',
        memoryIds: learned.map((r) => r.id),
        count: learned.length,
        note:
          `The user asked that this conversation not be remembered. Nothing from it will be saved to long-term memory or used in other conversations` +
          (learned.length > 0 ? `, and ${learned.length} memor${learned.length === 1 ? 'y' : 'ies'} already learned from it were deleted` : '') +
          '. The conversation itself stays in the chat list until the user deletes it. Confirm this briefly.',
      };
    }

    case 'remember_project': {
      const conversation = db.select().from(conversations).where(eq(conversations.id, context.conversationId)).get();
      const existing = context.projectId ? projects.get(context.projectId) : undefined;
      const name = command.name ?? existing?.name ?? (conversation && conversation.title !== 'New chat' ? conversation.title : undefined);
      if (!name) {
        return { action: 'refused', memoryIds: [], count: 0, note: 'The user asked to remember this as a project but gave no name and the conversation has no title yet. Ask what the project should be called; nothing was saved.' };
      }
      const found = existing ? undefined : projects.findByName(name);
      if (found?.confidential) {
        // Joining a confidential project gives this conversation its data; that is done on purpose in the interface, not by a chat command.
        return {
          action: 'refused',
          memoryIds: [],
          count: 0,
          note: 'A project with that name exists and is confidential. A conversation is moved into a confidential project only from the interface (the conversation menu), not by a chat command; nothing was changed. Tell the user this briefly, without describing the project.',
        };
      }
      const project = existing
        ? (projects.update(existing.id, { confirmed: true, ...(command.name ? { name: command.name } : {}) }) ?? existing)
        : (found ?? projects.create({ name, confirmed: true }));
      if (!project.confirmed) projects.update(project.id, { confirmed: true });
      db.update(conversations).set({ projectId: project.id }).where(eq(conversations.id, context.conversationId)).run();
      store.logEvent('conversation_project_assigned', undefined, project.id, { conversationId: context.conversationId, by: 'command' });
      return { action: 'project_saved', memoryIds: [], count: 1, note: `This conversation is now part of the project "${project.name}". What is learned here will be kept with that project. Confirm this briefly.` };
    }
  }
}
