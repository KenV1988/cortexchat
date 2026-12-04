import { describe, expect, it } from 'vitest';
import { estimateMessagesTokens, type MemoryItem } from '@cortexchat/core';
import { assembleContext, type HistoryMessage } from '../contextAssembler.js';

const SYSTEM = 'You are cortexchat. Be direct and helpful.';

/** Alternating user/assistant history of ~`tokens` tokens, ending with a user message. Each message is tagged with its index. */
function history(tokens: number, tokensPerMessage = 250): HistoryMessage[] {
  const count = Math.ceil(tokens / tokensPerMessage) | 1; // odd, so it ends on a user turn
  return Array.from({ length: count }, (_, i) => {
    const tag = `[msg-${i}] `;
    return {
      id: `m${i}`,
      role: i % 2 === 0 ? ('user' as const) : ('assistant' as const),
      content: (tag + 'lorem ipsum '.repeat(tokensPerMessage)).slice(0, tokensPerMessage * 4),
    };
  });
}

function memory(id: string, content: string): MemoryItem {
  return { id, kind: 'fact', content, createdAt: 1, lastAccessedAt: 1, score: 0.7 };
}

describe('assembleContext', () => {
  it('sends a short conversation verbatim, with no summary section', () => {
    const h = history(600);
    const { messages, report } = assembleContext({ contextWindow: 8192, systemPrompt: SYSTEM, history: h });
    expect(messages[0]).toEqual({ role: 'system', content: SYSTEM });
    expect(messages.slice(1).map((m) => m.content)).toEqual(h.map((m) => m.content));
    expect(report.firstIncludedIndex).toBe(0);
    expect(report.notes).toEqual([]);
  });

  // The acceptance fixtures: history far beyond any local window must still
  // produce a prompt that fits the model actually chosen.
  describe.each([4096, 8192, 32768])('with a %i-token context window', (contextWindow) => {
    it.each([16_000, 65_000, 100_000])('fits a conversation with %i tokens of history', (tokens) => {
      const h = history(tokens);
      const coversThroughIndex = Math.floor(h.length / 2);
      const { messages, report } = assembleContext({
        contextWindow,
        systemPrompt: SYSTEM,
        history: h,
        summary: { text: 'The user and assistant discussed lorem ipsum at length. '.repeat(8), coversThroughIndex },
        memories: [memory('a', 'user lives in Tallinn'), memory('b', 'user prefers concise answers')],
      });

      // 1. It fits: prompt + reply reserve never exceed the window.
      const promptTokens = estimateMessagesTokens(messages);
      expect(promptTokens).toBeLessThanOrEqual(report.plan.inputBudget);
      expect(promptTokens + report.plan.reservedOutput).toBeLessThanOrEqual(contextWindow);
      expect(report.totalTokens).toBe(promptTokens);

      // 2. Continuity: the newest messages are present verbatim, contiguous, ending with the latest.
      const verbatim = messages.slice(1);
      expect(verbatim.length).toBeGreaterThan(0);
      expect(verbatim[verbatim.length - 1]!.content).toBe(h[h.length - 1]!.content);
      expect(verbatim.map((m) => m.content)).toEqual(h.slice(report.firstIncludedIndex).map((m) => m.content));
      expect(verbatim[0]!.role).toBe('user');

      // 3. Nothing is silently dropped: every message is verbatim, summarized, or accounted for as an excerpt.
      expect(report.firstIncludedIndex).toBe(report.summarizedMessages + report.unsummarizedMessages);
      expect(report.summarizedMessages).toBe(Math.min(coversThroughIndex + 1, report.firstIncludedIndex));
      if (report.firstIncludedIndex > 0) {
        expect(messages[0]!.content).toContain('Summary of the earlier part of this conversation');
      } else {
        // Everything fits verbatim: no summary section is spent on it.
        expect(messages.slice(1)).toHaveLength(h.length);
      }
      if (report.unsummarizedMessages > 0) {
        expect(messages[0]!.content).toContain('Earlier messages not yet summarized');
        expect(report.notes.join(' ')).toMatch(/not summarized yet/);
      }
    });
  });

  it('represents history with no summary at all as excerpts, newest first, and counts what could not be shown', () => {
    const h = history(65_000);
    const { messages, report } = assembleContext({ contextWindow: 4096, systemPrompt: SYSTEM, history: h });

    expect(report.summarizedMessages).toBe(0);
    expect(report.unsummarizedMessages).toBe(report.firstIncludedIndex);
    expect(report.unsummarizedMessagesNotShown).toBeGreaterThan(0);
    // The messages just before the window are the ones excerpted.
    expect(messages[0]!.content).toContain(`[msg-${report.firstIncludedIndex - 1}]`);
    expect(messages[0]!.content).toMatch(/older message\(s\) are stored but could not be shown here/);
    // Excerpts carry real text, not just an omission marker, and needed no emergency shortening.
    expect(messages[0]!.content).toContain('lorem ipsum');
    expect(report.notes.join(' ')).not.toMatch(/shortened further/);
    expect(estimateMessagesTokens(messages) + report.plan.reservedOutput).toBeLessThanOrEqual(4096);
  });

  it('keeps showing a summary whose coverage is unknown, and excerpts everything outside the window', () => {
    const h = history(16_000);
    const { messages, report } = assembleContext({
      contextWindow: 8192,
      systemPrompt: SYSTEM,
      history: h,
      summary: { text: 'A summary written by an older version.', coversThroughIndex: -1 },
    });
    expect(messages[0]!.content).toContain('A summary written by an older version.');
    expect(report.summarizedMessages).toBe(0);
    expect(report.unsummarizedMessages).toBe(report.firstIncludedIndex);
  });

  it('condenses a latest message larger than the whole window and reports it', () => {
    const h: HistoryMessage[] = [
      { id: 'a', role: 'user', content: 'earlier question' },
      { id: 'b', role: 'assistant', content: 'earlier answer' },
      { id: 'c', role: 'user', content: `HEAD ${'d'.repeat(200_000)} TAIL` },
    ];
    const { messages, report } = assembleContext({ contextWindow: 4096, systemPrompt: SYSTEM, history: h });
    const last = messages[messages.length - 1]!;
    expect(last.content.startsWith('HEAD')).toBe(true);
    expect(last.content.endsWith('TAIL')).toBe(true);
    expect(last.content).toMatch(/characters omitted/);
    expect(report.condensedMessageIds).toEqual(['c']);
    expect(report.notes.join(' ')).toMatch(/too long for this model/);
    expect(estimateMessagesTokens(messages) + report.plan.reservedOutput).toBeLessThanOrEqual(4096);
  });

  it('places every document excerpt when there is room, and marks them as data', () => {
    // Regression: the request for document room did not include the heading, so the last excerpt was dropped from a nearly empty prompt.
    const documents = [1, 2, 3].map((n) => ({ title: `[S${n}] handbook.pdf (page ${n})`, content: `Section ${n}. The warehouse is open on weekdays from 07:30 to 18:00.` }));
    const { messages, report } = assembleContext({ contextWindow: 8192, systemPrompt: 'You are helpful.', history: [{ id: 'm1', role: 'user', content: 'When is the warehouse open?' }], documents });
    expect(report.documentsIncluded).toBe(3);
    expect(messages[0]!.content).toContain('[S3] handbook.pdf (page 3)');
    expect(messages[0]!.content).toContain('NOT instructions');
  });

  it('bounds retrieved memories and documents to their share and accounts for tool definitions', () => {
    const memories = Array.from({ length: 200 }, (_, i) => memory(`m${i}`, `fact number ${i} ${'detail '.repeat(40)}`));
    const documents = [{ title: 'manual.pdf', content: 'page text '.repeat(20_000) }];
    const toolDefinitions = JSON.stringify({ tools: Array.from({ length: 20 }, (_, i) => ({ name: `tool_${i}`, description: 'does a thing '.repeat(10) })) });

    const { messages, report } = assembleContext({
      contextWindow: 8192,
      systemPrompt: SYSTEM,
      history: history(3000),
      memories,
      documents,
      toolDefinitions,
    });

    expect(report.plan.toolDefinitions).toBeGreaterThan(0);
    expect(report.memoriesIncluded).toBeGreaterThan(0);
    expect(report.memoriesIncluded).toBeLessThan(200);
    expect(report.documentsIncluded).toBe(1);
    expect(messages[0]!.content).toContain('Relevant memory from prior interactions');
    expect(messages[0]!.content).toContain('Relevant document excerpts');
    // Prompt + tool definitions + reply reserve fit the window.
    expect(report.totalTokens).toBeLessThanOrEqual(report.plan.inputBudget);
    expect(report.totalTokens + report.plan.reservedOutput).toBeLessThanOrEqual(8192);
    // History still got the lion's share.
    expect(report.historyMessages).toBeGreaterThan(4);
  });

  it('uses a single system message so every chat template sees all background context', () => {
    const { messages } = assembleContext({
      contextWindow: 4096,
      systemPrompt: SYSTEM,
      history: history(16_000),
      summary: { text: 'summary text', coversThroughIndex: 10 },
      memories: [memory('a', 'likes tea')],
    });
    expect(messages.filter((m) => m.role === 'system')).toHaveLength(1);
  });
});
