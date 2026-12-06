import { analyzeRecallIntent, condenseText, decideExactAnswer, detectExactRequest, interpretMemoryCommand, neutralizeForPrompt, type ExactCandidate, type ExactDecision, type ExactRequest, type RecallIntent } from '@cortexchat/core';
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
  type RecallRequest,
  type RecalledMemory,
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

/** Who a turn is for, when it is not the person at this PC (Phase 8A: a paired device). */
export type TurnMemoryAccess = NonNullable<RecallRequest['access']>;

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
  /**
   * The message asks for one exact stored value. `decision` says whether
   * stored memory answers it (then the application replies with the stored
   * text, not the model), holds conflicting values, or does not hold it.
   */
  exact?: { request: ExactRequest; decision: ExactDecision; used: UsedMemory[] };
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
/** The message is about the user's own saved things ("our", "saved", "meie", "salvestatud"). */
const OWN_DATA_RE = /\b(my|our|saved|stored|we)\b|(?<![\p{L}])(minu|mu|meie|meil|mul|salvest\p{L}*|oma)(?![\p{L}])/iu;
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
    /**
     * Who the turn is for. Absent: the person at this PC. A paired device (Phase 8A) sees only
     * what its grants allow, decided by the same core rule, and no other conversation is quoted.
     */
    access?: RecallRequest['access'];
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
        ...(input.access ? { access: input.access } : {}),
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
          // A paired device is never shown other conversations' messages through recall.
          acrossConversations: input.access?.principal.kind !== 'device',
          ...(state.isolated && state.projectId ? { onlyProjectId: state.projectId } : {}),
          // Conversations of confidential projects are never quoted into another conversation.
          excludeProjectIds: [...this.deps.retriever.accessScope(input.access ? { access: input.access } : {}, state.projectId, now).denied],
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
      // The summary is compiled from the project's memories, so it is memory: a principal that may not
      // read the project's memory (a paired device without the memory grant) gets no summary either.
      const summaryDenied = input.access ? this.deps.retriever.accessScope({ access: input.access }, state.projectId, now).denied : undefined;
      const candidate = project ?? own;
      const summarized = candidate && !summaryDenied?.has(candidate.id) ? candidate : undefined;
      // Compiled now from the memories that hold now, not read from the copy the tidy-up job
      // stored: a memory deleted a minute ago must not live on in an older summary.
      const summary = summarized && intent.need !== 'standing' ? compileProjectSummary(this.deps.store, summarized.id) : '';
      if (summarized && summary.trim()) {
        context.notes = [
          ...(context.notes ?? []),
          `What is stored about the project "${neutralizeForPrompt(summarized.name)}" (reference data):\n${condenseText(summary, PROJECT_SUMMARY_TOKENS).text}`,
        ];
      }

      // ---- A request for one exact stored value: answered from the stored text when memory clearly holds it ----
      const exact = input.commandHandled ? undefined : this.exactValue(input.text, result.memories.concat(result.standing), state, input.access);
      if (exact?.decision.kind === 'none' && (state.projectId || intent.need === 'broad' || OWN_DATA_RE.test(input.text))) {
        systemAdditions.push(
          'The user asked for one specific stored value. No saved memory clearly holds it. Do not guess or make up a value: say that it is not in the saved memory, and use only what the supplied context really says.',
        );
      }

      const notes: string[] = [];
      if (result.stats.withheldSensitive > 0) notes.push(`${result.stats.withheldSensitive} sensitive memor${result.stats.withheldSensitive === 1 ? 'y was' : 'ies were'} not sent to the hosted model`);
      if (state.isolated) notes.push('project isolation: only this project\'s memory was searched');
      if (state.mode === 'read_only') notes.push('memory is read-only: nothing new is being remembered');
      if (state.noMemory) notes.push('this conversation is not being remembered');

      return { context, systemAdditions, offered, notes, ...(summarized ? { project: { id: summarized.id, name: summarized.name } } : {}), ...(exact ? { exact } : {}) };
    } catch (error) {
      console.warn('[memory] recall failed; answering without long-term memory:', error instanceof Error ? error.message : error);
      return { ...empty, notes: ['long-term memory could not be read for this reply'] };
    }
  }

  /**
   * Decides a request for one exact value from memories this conversation may
   * read: what recall found plus, independent of wording and language, the
   * project's and recent memories that hold values — all under the same
   * scope rules as recall. Never the model's job.
   */
  private exactValue(text: string, recalled: RecalledMemory[], state: ConversationMemoryState, access?: RecallRequest['access']): TurnMemoryContext['exact'] {
    const request = detectExactRequest(text);
    if (!request) return undefined;
    const pool = new Map<string, RecalledMemory>();
    for (const m of recalled) if (!m.historical) pool.set(m.record.id, m);
    for (const m of this.deps.retriever.exactCandidates({ text, ...(state.projectId ? { projectId: state.projectId } : {}), isolated: state.isolated, hosted: false, ...(access ? { access } : {}) })) {
      if (!pool.has(m.record.id)) pool.set(m.record.id, m);
    }
    const candidate = (m: RecalledMemory): ExactCandidate => ({
      id: m.record.id,
      content: m.record.content,
      kind: m.record.kind,
      createdAt: m.record.createdAt,
      confirmation: m.record.confirmation,
      provenance: m.record.provenance,
      status: m.record.status,
      ...(m.record.projectId ? { projectId: m.record.projectId } : {}),
      ...(m.projectName ? { projectName: m.projectName } : {}),
      ...(m.record.conflictWith ? { conflictWith: m.record.conflictWith } : {}),
    });
    // Under isolation another project cannot be named into scope; otherwise a named project is what the question is about.
    // A confidential project this conversation may not read is never "named" into scope.
    const denied = this.deps.retriever.accessScope(access ? { access } : {}, state.projectId, this.now()).denied;
    const named = state.isolated ? [] : this.deps.projects.mentionedIn(text).map((m) => m.project.id).filter((id) => !denied.has(id));
    const decision = decideExactAnswer(request, [...pool.values()].map(candidate), { ...(state.projectId ? { projectId: state.projectId } : {}), ...(named.length ? { namedProjectIds: named } : {}) });
    const answered = decision.kind === 'answer' ? [decision.memory] : decision.kind === 'conflict' ? decision.memories.map((m) => m.memory) : [];
    const used: UsedMemory[] = answered.map((c) => {
      const m = pool.get(c.id)!;
      return { id: c.id, kind: c.kind, content: c.content, reasons: m.reasons.length ? m.reasons : ['identifier'], standing: false, historical: false, ...(c.projectName ? { projectName: c.projectName } : {}) };
    });
    return { request, decision, used };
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
