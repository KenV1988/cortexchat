import { randomUUID } from 'node:crypto';
import { condenseText, estimateTokens, type Message } from '@cortexchat/core';
import { conversationSummaries, listConversationMessages, type Db } from '@cortexchat/db';
import { and, asc, desc, eq, inArray, isNull } from 'drizzle-orm';

export interface SummarizerLimits {
  /** Target size of the transcript handed to the model per level-0 summary. Bounded, so it fits even a small local model. */
  chunkTokens: number;
  /** A trailing chunk smaller than this is left for a later run (it is still shown to the model as excerpts meanwhile). */
  minChunkTokens: number;
  /** How many summaries at one level are merged into one summary at the next. */
  fanout: number;
  /** Upper bound on a stored summary; longer model output is cut (visibly) to this. */
  maxSummaryTokens: number;
  /** Model calls per run; a longer backlog continues in the next run so one job never monopolises the machine. */
  maxModelCallsPerRun: number;
}

export const DEFAULT_SUMMARIZER_LIMITS: SummarizerLimits = {
  chunkTokens: 1500,
  minChunkTokens: 400,
  fanout: 6,
  maxSummaryTokens: 260,
  maxModelCallsPerRun: 8,
};

/** Calls a model and returns its full text. `maxTokens` is the reply bound the caller should pass on. */
export type SummarizeFn = (messages: Message[], options: { maxTokens: number }) => Promise<string>;

export interface SummaryRow {
  id: string;
  level: number;
  seq: number;
  content: string;
  firstMessageId: string;
  lastMessageId: string;
  messageCount: number;
}

export interface ActiveSummary {
  /** Active summaries joined oldest-first; empty when nothing is summarized yet. */
  text: string;
  /** Source references: which messages each active summary covers. */
  rows: SummaryRow[];
  /** Id of the last message that is fully covered, if any. */
  coveredThroughMessageId: string | undefined;
  /** created_at of that message — a fallback locator if the message itself was deleted. */
  coveredThroughCreatedAt: number | undefined;
}

export interface SummarizationRun {
  chunksSummarized: number;
  rollups: number;
  /** True when messages up to the requested point are still not summarized and another run is needed. */
  more: boolean;
}

type MessageRow = ReturnType<typeof listConversationMessages>[number];

const CHUNK_INSTRUCTION =
  'You compress conversation history for an AI assistant\'s long-term memory. ' +
  'Summarize the excerpt in at most 120 words. Keep concrete facts, names, numbers, decisions, stated preferences, open questions and action items. Copy addresses, URLs, file paths, version numbers, commands and other identifiers exactly as written. ' +
  'Write in the same language as the excerpt. Output only the summary, with no preamble.';

const ROLLUP_INSTRUCTION =
  'You maintain the long-term memory of one conversation. Below are consecutive summaries of it, oldest first. ' +
  'Merge them into one summary of at most 150 words. Keep concrete facts, names, numbers, decisions, stated preferences, open questions and action items; drop repetition, but never drop or alter an address, URL, path, version number or other identifier. ' +
  'Write in the same language as the summaries. Output only the merged summary, with no preamble.';

function splitIntoParts(text: string, maxTokens: number): string[] {
  const total = estimateTokens(text);
  if (total <= maxTokens) return [text];
  const count = Math.ceil(total / maxTokens);
  const size = Math.ceil(text.length / count);
  const parts: string[] = [];
  for (let i = 0; i < text.length; i += size) parts.push(text.slice(i, i + size));
  return parts;
}

/**
 * Incremental, hierarchical conversation summarization with durable
 * checkpoints.
 *
 * - Every model call sees a bounded input (`chunkTokens`), so summarization
 *   works on the smallest local model no matter how long the conversation is.
 * - Each stored level-0 summary is a checkpoint: a run resumes after the
 *   last one. A crash, a failed model call or a cancelled job loses nothing
 *   and repeats nothing.
 * - When `fanout` summaries exist at a level they are merged into one at the
 *   next level, so the text injected into a prompt stays small while still
 *   covering the entire history.
 * - Each row records the first and last message it covers (source
 *   references); the original messages are never modified or deleted.
 * - A message too large for one chunk is summarized part by part.
 */
export class ConversationSummarizer {
  private readonly limits: SummarizerLimits;

  constructor(
    private readonly db: Db,
    limits: Partial<SummarizerLimits> = {},
  ) {
    this.limits = { ...DEFAULT_SUMMARIZER_LIMITS, ...limits };
  }

  /** The summaries currently standing in for the summarized part of the conversation. */
  activeSummary(conversationId: string): ActiveSummary {
    const rows = this.db
      .select()
      .from(conversationSummaries)
      .where(and(eq(conversationSummaries.conversationId, conversationId), isNull(conversationSummaries.parentId)))
      .orderBy(asc(conversationSummaries.seq))
      .all();

    const last = this.lastCheckpoint(conversationId);
    const fullyCovered = last && (last.partIndex === null || last.partIndex === last.partCount);
    // A message summarized only in part is not "covered": report coverage up
    // to the message before it, so the unfinished one is still shown as an excerpt.
    const coveredRow = fullyCovered ? last : last ? this.lastCompleteCheckpoint(conversationId) : undefined;

    return {
      text: rows.map((r) => r.content).join('\n'),
      rows: rows.map((r) => ({
        id: r.id,
        level: r.level,
        seq: r.seq,
        content: r.content,
        firstMessageId: r.firstMessageId,
        lastMessageId: r.lastMessageId,
        messageCount: r.messageCount,
      })),
      coveredThroughMessageId: coveredRow?.lastMessageId,
      coveredThroughCreatedAt: coveredRow?.lastMessageCreatedAt,
    };
  }

  /**
   * Index (into the conversation's ordered messages) of the last message the
   * summaries fully cover, or -1. Falls back to the timestamp when the
   * referenced message no longer exists.
   */
  coveredThroughIndex(conversationId: string, ordered: Array<{ id: string; createdAt: number }>): number {
    const active = this.activeSummary(conversationId);
    return locate(ordered, active.coveredThroughMessageId, active.coveredThroughCreatedAt);
  }

  /**
   * Summarizes messages that are not summarized yet, up to and including
   * `throughMessageId`, then rolls up levels that have grown past `fanout`.
   * Safe to call repeatedly and after any failure.
   */
  async run(params: { conversationId: string; throughMessageId: string; summarize: SummarizeFn; model?: string }): Promise<SummarizationRun> {
    const { conversationId, summarize } = params;
    const ordered = listConversationMessages(this.db, conversationId).filter((m) => m.role !== 'system');
    const throughIndex = ordered.findIndex((m) => m.id === params.throughMessageId);
    const result: SummarizationRun = { chunksSummarized: 0, rollups: 0, more: false };
    if (throughIndex < 0) return result; // the message is gone (conversation or message deleted): nothing to do

    let calls = 0;
    const budgetLeft = () => calls < this.limits.maxModelCallsPerRun;

    // ---- Level 0: chunk by chunk, each one checkpointed as soon as it is stored ----
    for (;;) {
      const next = this.nextChunk(conversationId, ordered, throughIndex);
      if (!next) break;
      if (!budgetLeft()) {
        result.more = true;
        break;
      }

      const instruction =
        next.partIndex !== undefined
          ? `${CHUNK_INSTRUCTION} The excerpt is part ${next.partIndex} of ${next.partCount} of a single long message from the ${next.messages[0]?.role ?? 'user'}.`
          : CHUNK_INSTRUCTION;
      calls++;
      const content = await this.callModel(summarize, instruction, next.transcript);

      this.db.transaction((tx) => {
        const [maxSeq] = tx
          .select({ seq: conversationSummaries.seq })
          .from(conversationSummaries)
          .where(and(eq(conversationSummaries.conversationId, conversationId), eq(conversationSummaries.level, 0)))
          .orderBy(desc(conversationSummaries.seq))
          .limit(1)
          .all();
        const first = next.messages[0]!;
        const last = next.messages[next.messages.length - 1]!;
        tx.insert(conversationSummaries)
          .values({
            id: randomUUID(),
            conversationId,
            level: 0,
            seq: (maxSeq?.seq ?? -1) + 1,
            content,
            firstMessageId: first.id,
            lastMessageId: last.id,
            lastMessageCreatedAt: last.createdAt,
            messageCount: next.partIndex !== undefined && next.partIndex > 1 ? 0 : next.messages.length,
            partIndex: next.partIndex ?? null,
            partCount: next.partCount ?? null,
            parentId: null,
            model: params.model ?? null,
            createdAt: Date.now(),
          })
          .run();
      });
      result.chunksSummarized++;
    }

    // ---- Roll-ups: keep the number of active summaries per level below `fanout` ----
    for (;;) {
      const group = this.nextRollupGroup(conversationId);
      if (!group) break;
      if (!budgetLeft()) {
        result.more = true;
        break;
      }
      calls++;
      const content = await this.callModel(summarize, ROLLUP_INSTRUCTION, group.map((r, i) => `${i + 1}. ${r.content}`).join('\n'));
      const first = group[0]!;
      const last = group[group.length - 1]!;
      this.db.transaction((tx) => {
        const parentId = randomUUID();
        tx.insert(conversationSummaries)
          .values({
            id: parentId,
            conversationId,
            level: first.level + 1,
            seq: first.seq,
            content,
            firstMessageId: first.firstMessageId,
            lastMessageId: last.lastMessageId,
            lastMessageCreatedAt: last.lastMessageCreatedAt,
            messageCount: group.reduce((sum, r) => sum + r.messageCount, 0),
            partIndex: null,
            partCount: null,
            parentId: null,
            model: params.model ?? null,
            createdAt: Date.now(),
          })
          .run();
        tx.update(conversationSummaries)
          .set({ parentId })
          .where(
            inArray(
              conversationSummaries.id,
              group.map((r) => r.id),
            ),
          )
          .run();
      });
      result.rollups++;
    }

    return result;
  }

  private async callModel(summarize: SummarizeFn, instruction: string, body: string): Promise<string> {
    const raw = await summarize(
      [
        { role: 'system', content: instruction },
        { role: 'user', content: body },
      ],
      { maxTokens: this.limits.maxSummaryTokens + 80 },
    );
    const text = raw.trim();
    // An empty reply is a failure, not a summary: storing it would mark the
    // chunk as covered while recording nothing about it.
    if (!text) throw new Error('the summarization model returned an empty reply');
    return condenseText(text, this.limits.maxSummaryTokens).text;
  }

  private lastCheckpoint(conversationId: string) {
    const [row] = this.db
      .select()
      .from(conversationSummaries)
      .where(and(eq(conversationSummaries.conversationId, conversationId), eq(conversationSummaries.level, 0)))
      .orderBy(desc(conversationSummaries.seq))
      .limit(1)
      .all();
    return row;
  }

  private lastCompleteCheckpoint(conversationId: string) {
    const rows = this.db
      .select()
      .from(conversationSummaries)
      .where(and(eq(conversationSummaries.conversationId, conversationId), eq(conversationSummaries.level, 0)))
      .orderBy(desc(conversationSummaries.seq))
      .all();
    return rows.find((r) => r.partIndex === null || r.partIndex === r.partCount);
  }

  /** The next bounded piece of not-yet-summarized history, or undefined when nothing (large enough) is pending. */
  private nextChunk(
    conversationId: string,
    ordered: MessageRow[],
    throughIndex: number,
  ): { messages: MessageRow[]; transcript: string; partIndex?: number; partCount?: number } | undefined {
    const checkpoint = this.lastCheckpoint(conversationId);
    let start = 0;

    if (checkpoint) {
      const index = locate(ordered, checkpoint.lastMessageId, checkpoint.lastMessageCreatedAt);
      const unfinished = checkpoint.partIndex !== null && checkpoint.partCount !== null && checkpoint.partIndex < checkpoint.partCount;
      const message = ordered[index];
      if (unfinished && message && message.id === checkpoint.lastMessageId) {
        // Resume an oversized message at its next part.
        const parts = splitIntoParts(message.content, this.limits.chunkTokens);
        const partIndex = checkpoint.partIndex! + 1;
        const part = parts[partIndex - 1];
        if (part !== undefined && parts.length === checkpoint.partCount) {
          return { messages: [message], transcript: `${message.role}: ${part}`, partIndex, partCount: parts.length };
        }
        // The message changed shape since (should not happen): treat it as covered and move on.
      }
      start = index + 1;
    }

    if (start > throughIndex) return undefined;

    const chunk: MessageRow[] = [];
    let tokens = 0;
    for (let i = start; i <= throughIndex; i++) {
      const message = ordered[i]!;
      const cost = estimateTokens(message.content) + 4;

      if (cost > this.limits.chunkTokens) {
        if (chunk.length > 0) break; // flush what precedes it first, to keep chronological order
        const parts = splitIntoParts(message.content, this.limits.chunkTokens);
        return { messages: [message], transcript: `${message.role}: ${parts[0]}`, partIndex: 1, partCount: parts.length };
      }

      if (chunk.length > 0 && tokens + cost > this.limits.chunkTokens) break;
      chunk.push(message);
      tokens += cost;
    }

    if (chunk.length === 0) return undefined;
    const reachedEnd = ordered.indexOf(chunk[chunk.length - 1]!) === throughIndex;
    // A small tail is left to accumulate; until then the context assembler
    // shows those messages to the model as excerpts, so nothing is hidden.
    if (reachedEnd && tokens < this.limits.minChunkTokens) return undefined;

    return { messages: chunk, transcript: chunk.map((m) => `${m.role}: ${m.content}`).join('\n') };
  }

  /** The oldest `fanout` active summaries of the lowest level that has at least `fanout` of them. */
  private nextRollupGroup(conversationId: string) {
    const active = this.db
      .select()
      .from(conversationSummaries)
      .where(and(eq(conversationSummaries.conversationId, conversationId), isNull(conversationSummaries.parentId)))
      .orderBy(asc(conversationSummaries.level), asc(conversationSummaries.seq))
      .all();

    const byLevel = new Map<number, typeof active>();
    for (const row of active) {
      const list = byLevel.get(row.level) ?? [];
      list.push(row);
      byLevel.set(row.level, list);
    }
    for (const [, rows] of [...byLevel.entries()].sort((a, b) => a[0] - b[0])) {
      if (rows.length >= this.limits.fanout) return rows.slice(0, this.limits.fanout);
    }
    return undefined;
  }
}

function locate(ordered: Array<{ id: string; createdAt: number }>, id: string | undefined, createdAt: number | undefined): number {
  if (!id) return -1;
  const byId = ordered.findIndex((m) => m.id === id);
  if (byId >= 0) return byId;
  if (createdAt === undefined) return -1;
  let index = -1;
  for (let i = 0; i < ordered.length; i++) {
    if (ordered[i]!.createdAt <= createdAt) index = i;
  }
  return index;
}
