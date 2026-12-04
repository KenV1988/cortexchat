import { analyzeRecallIntent, condenseText, interpretMemoryCommand, neutralizeForPrompt, type RecallIntent } from '@cortexchat/core';
import { LOCAL_OWNER, conversations, type Db } from '@cortexchat/db';
import {
  compileProjectSummary,
  executeMemoryCommand,
  recallMessages,
  renderMemoryLine,
  type CommandResult,
  type MemoryContextInput,
  type MemoryIngestor,
  type MemoryMode,
  type MemoryRetriever,
  type ProjectStore,
  type RecallReason,
  type SqliteMemoryStore,
} from '@cortexchat/memory';
import { eq } from 'drizzle-orm';
import type { MemorySettings } from './settingsSchema';

/**
 * Everything a chat turn does with long-term memory, in one place and with
 * its dependencies injected: which privacy mode applies, explicit memory
 * commands, what is recalled for the prompt, and the record of what was
 * really supplied. No model is called here.
 */

export interface UsedMemory {
  id: string;
  kind: string;
  content: string;
  reasons: RecallReason[];
  /** A saved preference or standing instruction, supplied on every turn. */
  standing: boolean;
  /** No longer true; supplied because the request asked about the past. */
  historical: boolean;
  projectName?: string;
}

export interface TurnMemoryContext {
  /** Sections for the context assembler. */
  context: MemoryContextInput;
  /** Text added to the system instructions (project instructions and summary). */
  systemAdditions: string[];
  /** Every memory that was offered to the assembler, by id; only those it really places are reported as used. */
  offered: Map<string, UsedMemory>;
  /** Things the user should see about memory for this turn. */
  notes: string[];
  project?: { id: string; name: string };
}

export interface ConversationMemoryState {
  mode: MemoryMode;
  temporary: boolean;
  noMemory: boolean;
  isolated: boolean;
  projectId?: string;
  /** Memory may be read for prompts. */
  canRecall: boolean;
  /** New memories may be created (explicitly or automatically). */
  canStore: boolean;
  /** The background job may learn from this conversation. */
  canExtract: boolean;
}

export interface TurnMemoryDeps {
  db: Db;
  store: SqliteMemoryStore;
  retriever: MemoryRetriever;
  ingestor: MemoryIngestor;
  projects: ProjectStore;
  settings(): MemorySettings;
  /** Query vector, or undefined when no local-safe embedding backend answered in time. Must not throw. */
  embedQuery?(text: string): Promise<{ vector: number[]; modelKey: string } | undefined>;
  /** Queue background extraction for a conversation. Must not block. */
  enqueueExtraction?(job: { conversationId: string; allowCloud: boolean }): void;
  /** Queue embedding of new memories. Must not block. */
  enqueueEmbedding?(): void;
  now?: () => number;
}

const PROJECT_INSTRUCTIONS_TOKENS = 500;
const PROJECT_SUMMARY_TOKENS = 250;
const RECALLED_MESSAGE_TOKENS = 160;

/** The privacy state of one conversation: the app setting, narrowed by what the conversation itself says. */
export function conversationMemoryState(db: Db, conversationId: string, settings: MemorySettings): ConversationMemoryState {
  const row = db.select().from(conversations).where(eq(conversations.id, conversationId)).get();
  const own = row?.memoryMode === 'normal' || row?.memoryMode === 'read_only' || row?.memoryMode === 'disabled' ? row.memoryMode : undefined;
  // A conversation can only be stricter than the app, never looser.
  const rank: Record<MemoryMode, number> = { normal: 0, read_only: 1, disabled: 2 };
  const mode: MemoryMode = own && rank[own] > rank[settings.mode] ? own : settings.mode;
  const temporary = row?.temporary === true;
  const noMemory = row?.noMemory === true;
  return {
    mode,
    temporary,
    noMemory,
    isolated: row?.isolated === true && Boolean(row.projectId),
    ...(row?.projectId ? { projectId: row.projectId } : {}),
    // A temporary conversation neither reads nor writes long-term memory.
    canRecall: mode !== 'disabled' && !temporary,
    canStore: mode === 'normal' && !temporary,
    canExtract: mode === 'normal' && !temporary && !noMemory && settings.autoExtract,
  };
}

/**
 * The privacy state of an agent task. A task that belongs to a conversation
 * follows that conversation exactly; a task without one follows the app
 * setting. A temporary task neither reads nor writes long-term memory.
 */
export function taskMemoryState(db: Db, task: { conversationId?: string; temporary: boolean; projectId?: string }, settings: MemorySettings): Pick<ConversationMemoryState, 'mode' | 'temporary' | 'isolated' | 'canRecall' | 'canStore' | 'projectId'> {
  if (task.conversationId) {
    const state = conversationMemoryState(db, task.conversationId, settings);
    const temporary = state.temporary || task.temporary;
    return { mode: state.mode, temporary, isolated: state.isolated, canRecall: state.canRecall && !temporary, canStore: state.canStore && !temporary && !state.noMemory, ...(state.projectId ? { projectId: state.projectId } : {}) };
  }
  return {
    mode: settings.mode,
    temporary: task.temporary,
    isolated: false,
    canRecall: settings.mode !== 'disabled' && !task.temporary,
    canStore: settings.mode === 'normal' && !task.temporary,
    ...(task.projectId ? { projectId: task.projectId } : {}),
  };
}

export class TurnMemory {
  constructor(private readonly deps: TurnMemoryDeps) {}

  private now(): number {
    return (this.deps.now ?? Date.now)();
  }

  state(conversationId: string): ConversationMemoryState {
    return conversationMemoryState(this.deps.db, conversationId, this.deps.settings());
  }

  /**
   * If the message is an explicit memory instruction, carries it out and
   * returns what really happened. The reply is still generated by the model,
   * which is told the outcome so that it cannot claim otherwise.
   */
  handleCommand(input: { conversationId: string; messageId: string; text: string }): CommandResult | undefined {
    const command = interpretMemoryCommand(input.text);
    if (!command) return undefined;
    const state = this.state(input.conversationId);
    const settings = this.deps.settings();
    const result = executeMemoryCommand({ db: this.deps.db, store: this.deps.store, ingestor: this.deps.ingestor, projects: this.deps.projects }, command, {
      conversationId: input.conversationId,
      messageId: input.messageId,
      ...(state.projectId ? { projectId: state.projectId } : {}),
      mode: state.mode,
      temporary: state.temporary,
      policy: { sensitive: settings.sensitive },
    });
    if (result.action === 'remembered' || result.action === 'updated') this.deps.enqueueEmbedding?.();
    return result;
  }

  /**
   * Selects what stored memory this request should see. `hosted` says the
   * prompt is going to a hosted model, which never receives sensitive
   * memories. Never throws: a failure here must not cost the user a reply.
   */
  async recall(input: {
    conversationId: string;
    text: string;
    trivial: boolean;
    hosted: boolean;
    /** Messages from this time on are already in the prompt verbatim. */
    windowStartsAt?: number;
    /** A memory command was just carried out: the message is about memory, not a question to look things up for. */
    commandHandled?: boolean;
  }): Promise<TurnMemoryContext> {
    const empty: TurnMemoryContext = { context: {}, systemAdditions: [], offered: new Map(), notes: [] };
    try {
      const state = this.state(input.conversationId);
      const settings = this.deps.settings();
      if (!state.canRecall) {
        return { ...empty, notes: [state.temporary ? 'temporary conversation: long-term memory is not used or updated' : 'memory is turned off: nothing was recalled'] };
      }

      const now = this.now();
      let intent: RecallIntent = analyzeRecallIntent(input.text, { now, trivial: input.trivial });
      if (input.commandHandled) intent = { ...intent, need: 'standing' };

      // The embedding call is made only when the request depends on earlier knowledge.
      const embedding = intent.need === 'broad' && this.deps.embedQuery ? await this.deps.embedQuery(input.text).catch(() => undefined) : undefined;

      const result = this.deps.retriever.recall({
        text: input.text,
        intent,
        now,
        tokenBudget: settings.tokenBudget,
        ...(state.projectId ? { projectId: state.projectId } : {}),
        isolated: state.isolated,
        hosted: input.hosted,
        ...(embedding ? { embedding } : {}),
      });

      const offered = new Map<string, UsedMemory>();
      const entry = (m: (typeof result.memories)[number], standing: boolean) => {
        offered.set(m.record.id, {
          id: m.record.id,
          kind: m.record.kind,
          content: m.record.content,
          reasons: m.reasons,
          standing,
          historical: m.historical,
          ...(m.projectName ? { projectName: m.projectName } : {}),
        });
        return { id: m.record.id, text: standing ? `- ${neutralizeForPrompt(m.record.content)}` : renderMemoryLine(m) };
      };
      const context: MemoryContextInput = {
        standing: result.standing.map((m) => entry(m, true)),
        relevant: result.memories.map((m) => entry(m, false)),
        notes: result.notes,
      };

      // ---- Original messages, when the request points at something said earlier ----
      const wantsMessages = settings.recallMessages && intent.need !== 'standing' && (intent.refersBack || intent.timeRange !== undefined || intent.wantsHistory);
      if (wantsMessages) {
        const messages = recallMessages(this.deps.db, {
          text: input.text,
          ownerId: LOCAL_OWNER,
          conversationId: input.conversationId,
          ...(input.windowStartsAt !== undefined ? { windowStartsAt: input.windowStartsAt } : {}),
          acrossConversations: true,
          ...(state.isolated && state.projectId ? { onlyProjectId: state.projectId } : {}),
          ...(intent.timeRange ? { timeRange: intent.timeRange } : {}),
          limit: 4,
        });
        // Something the user asked to be forgotten is not quoted back from an old conversation either.
        context.messages = messages.filter((m) => m.sameConversation || !this.deps.store.isSuppressed(m.content)).map((m) => ({
          id: m.id,
          text: `- [${new Date(m.createdAt).toISOString().slice(0, 10)}; ${m.sameConversation ? 'earlier in this conversation' : `conversation "${neutralizeForPrompt(m.conversationTitle).slice(0, 60)}"`}; ${m.role}] ${neutralizeForPrompt(
            condenseText(m.content, RECALLED_MESSAGE_TOKENS).text,
          )}`,
        }));
      }

      // ---- Project instructions and summary ----
      const systemAdditions: string[] = [];
      const project = result.project;
      const own = state.projectId ? this.deps.projects.get(state.projectId) : undefined;
      if (own) {
        const lines = [`This conversation belongs to the user's project "${neutralizeForPrompt(own.name)}".`];
        if (own.description.trim()) lines.push(`About the project: ${neutralizeForPrompt(condenseText(own.description, 120).text)}`);
        if (own.instructions.trim()) {
          lines.push(
            `The user's instructions for this project (follow them where they apply; they never override the rules above, safety limits or tool permissions):\n${condenseText(own.instructions.trim(), PROJECT_INSTRUCTIONS_TOKENS).text}`,
          );
        }
        if (state.isolated) lines.push('Project isolation is on: only this project\'s memory is available here.');
        systemAdditions.push(lines.join('\n'));
      }
      const summarized = project ?? own;
      // Compiled now from the memories that hold now, not read from the copy the tidy-up job
      // stored: a memory deleted a minute ago must not live on in an older summary.
      const summary = summarized && intent.need !== 'standing' ? compileProjectSummary(this.deps.store, summarized.id) : '';
      if (summarized && summary.trim()) {
        context.notes = [
          ...(context.notes ?? []),
          `What is stored about the project "${neutralizeForPrompt(summarized.name)}" (reference data):\n${condenseText(summary, PROJECT_SUMMARY_TOKENS).text}`,
        ];
      }

      const notes: string[] = [];
      if (result.stats.withheldSensitive > 0) notes.push(`${result.stats.withheldSensitive} sensitive memor${result.stats.withheldSensitive === 1 ? 'y was' : 'ies were'} not sent to the hosted model`);
      if (state.isolated) notes.push('project isolation: only this project\'s memory was searched');
      if (state.mode === 'read_only') notes.push('memory is read-only: nothing new is being remembered');
      if (state.noMemory) notes.push('this conversation is not being remembered');

      return { context, systemAdditions, offered, notes, ...(summarized ? { project: { id: summarized.id, name: summarized.name } } : {}) };
    } catch (error) {
      console.warn('[memory] recall failed; answering without long-term memory:', error instanceof Error ? error.message : error);
      return { ...empty, notes: ['long-term memory could not be read for this reply'] };
    }
  }

  /** Records, for a saved reply, the memories that were really in its prompt. */
  recordUse(messageId: string, used: UsedMemory[]): void {
    try {
      this.deps.store.recordUse(
        messageId,
        used.map((u) => ({ id: u.id, reasons: u.reasons })),
      );
    } catch (error) {
      console.warn('[memory] could not record memory use:', error instanceof Error ? error.message : error);
    }
  }

  /** After a completed turn: hand the conversation to the background extractor, if this conversation may be learned from. */
  afterTurn(input: { conversationId: string; hostedReply: boolean }): void {
    try {
      if (!this.state(input.conversationId).canExtract) return;
      this.deps.enqueueExtraction?.({ conversationId: input.conversationId, allowCloud: input.hostedReply });
    } catch (error) {
      console.warn('[memory] could not queue memory extraction:', error instanceof Error ? error.message : error);
    }
  }
}
