import { conversationSummaries, conversations, messages } from '@cortexchat/db';
import { asc, eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { estimateTokens, type Message } from '@cortexchat/core';
import { ConversationSummarizer, type SummarizeFn } from '../conversationSummarizer.js';
import { createTestDb, seedConversation, type TestDb } from './helpers.js';

const LIMITS = { chunkTokens: 1500, minChunkTokens: 400, fanout: 6, maxSummaryTokens: 260, maxModelCallsPerRun: 8 };

/** A fake model: records every call and replies with a short, distinct summary. */
function fakeModel() {
  const calls: Message[][] = [];
  const summarize: SummarizeFn = async (msgs) => {
    calls.push(msgs);
    return `summary #${calls.length}`;
  };
  return { calls, summarize };
}

describe('ConversationSummarizer', () => {
  let ctx: TestDb;
  let summarizer: ConversationSummarizer;

  beforeEach(() => {
    ctx = createTestDb();
    summarizer = new ConversationSummarizer(ctx.db, LIMITS);
  });
  afterEach(() => ctx.close());

  async function runToCompletion(conversationId: string, throughMessageId: string, summarize: SummarizeFn, maxRuns = 200) {
    let runs = 0;
    for (;;) {
      runs++;
      const result = await summarizer.run({ conversationId, throughMessageId, summarize });
      if (!result.more) return runs;
      if (runs >= maxRuns) throw new Error('summarization did not converge');
    }
  }

  // Regression for "summarization overflow": the old summarizer sent the
  // whole trimmed history in one request, which overflowed the summarizing
  // model itself once a conversation got long.
  it.each([16_000, 65_000, 100_000])('summarizes %i tokens of history with every model call bounded', async (tokens) => {
    const rows = seedConversation(ctx.db, 'c1', tokens);
    const model = fakeModel();
    const last = rows[rows.length - 1]!;

    await runToCompletion('c1', last.id, model.summarize);

    // Every request stayed small enough for a 4k-context local model.
    for (const call of model.calls) {
      const size = call.reduce((sum, m) => sum + estimateTokens(m.content), 0);
      expect(size).toBeLessThanOrEqual(LIMITS.chunkTokens + 400);
    }

    // The whole conversation is covered (bar a tail smaller than one minimum chunk)…
    const covered = summarizer.coveredThroughIndex('c1', rows);
    const uncoveredTokens = rows.slice(covered + 1).reduce((sum, r) => sum + estimateTokens(r.content) + 4, 0);
    expect(uncoveredTokens).toBeLessThan(LIMITS.minChunkTokens);

    // …while the text injected into prompts stays small however long the history is.
    const active = summarizer.activeSummary('c1');
    expect(active.rows.length).toBeLessThan(LIMITS.fanout * 4);
    expect(estimateTokens(active.text)).toBeLessThan(LIMITS.fanout * 4 * LIMITS.maxSummaryTokens);

    // Source references: active summaries tile the covered range in order, with no hole and no overlap.
    const indexOf = new Map(rows.map((r, i) => [r.id, i]));
    let expectedFirst = 0;
    let counted = 0;
    for (const row of active.rows) {
      expect(indexOf.get(row.firstMessageId)).toBe(expectedFirst);
      expectedFirst = indexOf.get(row.lastMessageId)! + 1;
      counted += row.messageCount;
    }
    expect(expectedFirst).toBe(covered + 1);
    expect(counted).toBe(covered + 1);

    // The original messages are untouched.
    expect(ctx.db.select().from(messages).where(eq(messages.conversationId, 'c1')).all()).toHaveLength(rows.length);
  });

  it('checkpoints each chunk: a failure mid-run keeps what was done and the next run resumes after it', async () => {
    const rows = seedConversation(ctx.db, 'c1', 8000);
    const last = rows[rows.length - 1]!;
    const calls: Message[][] = [];
    const failingOnThird: SummarizeFn = async (msgs) => {
      calls.push(msgs);
      if (calls.length === 3) throw new Error('model crashed');
      return `summary #${calls.length}`;
    };

    await expect(summarizer.run({ conversationId: 'c1', throughMessageId: last.id, summarize: failingOnThird })).rejects.toThrow('model crashed');

    const afterFailure = ctx.db.select().from(conversationSummaries).orderBy(asc(conversationSummaries.seq)).all();
    expect(afterFailure).toHaveLength(2); // the two successful chunks survived
    const coveredAfterFailure = summarizer.coveredThroughIndex('c1', rows);
    expect(coveredAfterFailure).toBeGreaterThan(0);

    // Retry with a healthy model: it starts exactly at the first uncovered message.
    const healthy = fakeModel();
    await runToCompletion('c1', last.id, healthy.summarize);
    expect(healthy.calls[0]![1]!.content.startsWith(`${rows[coveredAfterFailure + 1]!.role}: [msg-${coveredAfterFailure + 1}]`)).toBe(true);
    // Nothing already summarized was sent again.
    const resent = healthy.calls.some((c) => c[1]!.content.includes('[msg-0] '));
    expect(resent).toBe(false);
    // The first two summaries are still the original ones.
    const level0 = ctx.db.select().from(conversationSummaries).where(eq(conversationSummaries.level, 0)).orderBy(asc(conversationSummaries.seq)).all();
    expect(level0.slice(0, 2).map((r) => r.id)).toEqual(afterFailure.map((r) => r.id));
  });

  it('treats an empty model reply as a failure instead of recording an empty summary', async () => {
    const rows = seedConversation(ctx.db, 'c1', 4000);
    await expect(summarizer.run({ conversationId: 'c1', throughMessageId: rows[rows.length - 1]!.id, summarize: async () => '   ' })).rejects.toThrow(/empty reply/);
    expect(ctx.db.select().from(conversationSummaries).all()).toHaveLength(0);
    expect(summarizer.coveredThroughIndex('c1', rows)).toBe(-1);
  });

  it('limits model calls per run and reports that more work remains', async () => {
    const rows = seedConversation(ctx.db, 'c1', 40_000);
    const model = fakeModel();
    const result = await summarizer.run({ conversationId: 'c1', throughMessageId: rows[rows.length - 1]!.id, summarize: model.summarize });
    expect(model.calls).toHaveLength(LIMITS.maxModelCallsPerRun);
    expect(result.more).toBe(true);
  });

  it('rolls summaries up into higher levels and keeps the children as source references', async () => {
    const rows = seedConversation(ctx.db, 'c1', 20_000);
    await runToCompletion('c1', rows[rows.length - 1]!.id, fakeModel().summarize);

    const all = ctx.db.select().from(conversationSummaries).all();
    const parents = all.filter((r) => r.level > 0);
    expect(parents.length).toBeGreaterThan(0);
    for (const parent of parents) {
      const children = all.filter((r) => r.parentId === parent.id);
      expect(children).toHaveLength(LIMITS.fanout);
      expect(children.reduce((sum, c) => sum + c.messageCount, 0)).toBe(parent.messageCount);
    }
    // Rolled-up children are no longer part of the active summary.
    const activeIds = new Set(summarizer.activeSummary('c1').rows.map((r) => r.id));
    expect(all.filter((r) => r.parentId !== null).every((r) => !activeIds.has(r.id))).toBe(true);
  });

  it('summarizes a message larger than one chunk part by part, in order, without skipping it', async () => {
    ctx.db.insert(conversations).values({ id: 'c1', title: 't', createdAt: 1, updatedAt: 1 }).run();
    const big = Array.from({ length: 400 }, (_, i) => `sentence-${i} ${'word '.repeat(12)}`).join(''); // ~7k tokens
    const rows = [
      { id: 'a', role: 'user' as const, content: 'small opening question ' + 'x'.repeat(2000), createdAt: 1 },
      { id: 'b', role: 'user' as const, content: big, createdAt: 2 },
      { id: 'c', role: 'assistant' as const, content: 'reply after the big paste ' + 'y'.repeat(2000), createdAt: 3 },
    ];
    ctx.db.insert(messages).values(rows.map((r) => ({ ...r, conversationId: 'c1' }))).run();

    const model = fakeModel();
    await runToCompletion('c1', 'c', model.summarize);

    const partCalls = model.calls.filter((c) => /part \d+ of \d+/.test(c[0]!.content));
    expect(partCalls.length).toBeGreaterThanOrEqual(4);
    // Reassembling the parts gives back the whole message — nothing was dropped.
    expect(partCalls.map((c) => c[1]!.content.replace(/^user: /, '')).join('')).toBe(big);
    for (const call of partCalls) expect(estimateTokens(call[1]!.content)).toBeLessThanOrEqual(LIMITS.chunkTokens + 20);
    expect(summarizer.coveredThroughIndex('c1', rows)).toBe(2);
  });

  it('does not report a half-summarized oversized message as covered', async () => {
    ctx.db.insert(conversations).values({ id: 'c1', title: 't', createdAt: 1, updatedAt: 1 }).run();
    const rows = [
      { id: 'a', role: 'user' as const, content: 'q '.repeat(1200), createdAt: 1 },
      { id: 'b', role: 'user' as const, content: 'z'.repeat(30_000), createdAt: 2 },
    ];
    ctx.db.insert(messages).values(rows.map((r) => ({ ...r, conversationId: 'c1' }))).run();

    let n = 0;
    const failsOnThird: SummarizeFn = async () => {
      if (++n === 3) throw new Error('offline');
      return 'ok';
    };
    await expect(summarizer.run({ conversationId: 'c1', throughMessageId: 'b', summarize: failsOnThird })).rejects.toThrow('offline');
    // "a" is covered, "b" has one of its parts done — so coverage stops at "a".
    expect(summarizer.coveredThroughIndex('c1', rows)).toBe(0);
  });

  it('leaves a short tail unsummarized (it stays verbatim or excerpted) and does nothing for unknown messages', async () => {
    const rows = seedConversation(ctx.db, 'c1', 300, 100);
    const model = fakeModel();
    expect(await summarizer.run({ conversationId: 'c1', throughMessageId: rows[rows.length - 1]!.id, summarize: model.summarize })).toEqual({ chunksSummarized: 0, rollups: 0, more: false });
    expect(await summarizer.run({ conversationId: 'c1', throughMessageId: 'deleted', summarize: model.summarize })).toEqual({ chunksSummarized: 0, rollups: 0, more: false });
    expect(model.calls).toHaveLength(0);
  });

  it('removes summaries with their conversation', async () => {
    const rows = seedConversation(ctx.db, 'c1', 4000);
    await runToCompletion('c1', rows[rows.length - 1]!.id, fakeModel().summarize);
    expect(ctx.db.select().from(conversationSummaries).all().length).toBeGreaterThan(0);
    ctx.db.delete(conversations).where(eq(conversations.id, 'c1')).run();
    expect(ctx.db.select().from(conversationSummaries).all()).toHaveLength(0);
  });
});
