import { describe, expect, it } from 'vitest';
import { estimateMessageTokens, type Message } from '@cortexchat/core';
import { buildWorkingMemory, selectRecentWindow } from '../workingMemory.js';

function msg(role: Message['role'], content: string): Message {
  return { role, content };
}

describe('buildWorkingMemory', () => {
  it('keeps everything when it fits the budget', () => {
    const messages = [msg('user', 'hi'), msg('assistant', 'hello')];
    const result = buildWorkingMemory(messages, 1000);
    expect(result.included).toEqual(messages);
    expect(result.trimmed).toEqual([]);
  });

  it('always preserves the system message even under tight budget', () => {
    const messages = [msg('system', 'be terse'), msg('user', 'a'.repeat(400)), msg('assistant', 'b'.repeat(400))];
    const result = buildWorkingMemory(messages, 50);
    expect(result.included[0]?.role).toBe('system');
  });

  it('trims oldest non-system messages first, keeping the most recent', () => {
    const messages = [msg('user', 'a'.repeat(100)), msg('assistant', 'b'.repeat(100)), msg('user', 'recent')];
    // budget only fits the last message plus a little
    const result = buildWorkingMemory(messages, 10);
    expect(result.included.map((m) => m.content)).toContain('recent');
    expect(result.trimmed.length).toBeGreaterThan(0);
  });

  it('preserves message order in both included and trimmed sets', () => {
    const messages = Array.from({ length: 10 }, (_, i) => msg(i % 2 === 0 ? 'user' : 'assistant', `msg-${i} ${'x'.repeat(20)}`));
    const result = buildWorkingMemory(messages, 60);
    expect([...result.trimmed, ...result.included].map((m) => m.content)).toEqual(messages.map((m) => m.content));
  });
});

describe('selectRecentWindow', () => {
  // Regression: an oversized message in the middle used to be skipped while
  // older, smaller messages were still included — the model saw a
  // conversation with an unexplained hole in it.
  it('never leaves a gap: included messages are one contiguous run ending at the latest', () => {
    const messages = [
      msg('user', 'old question'),
      msg('assistant', 'old answer'),
      msg('user', 'B'.repeat(4000)), // ~1000 tokens: too big for what is left
      msg('assistant', 'recent answer'),
      msg('user', 'latest question'),
    ];
    const window = selectRecentWindow(messages, 300);

    const includedIndexes = window.included.map((m) => messages.findIndex((x) => x.role === m.role && (x.content === m.content || m.content.startsWith(x.content.slice(0, 20)))));
    for (let i = 1; i < includedIndexes.length; i++) {
      expect(includedIndexes[i]).toBe(includedIndexes[i - 1]! + 1);
    }
    expect(includedIndexes[includedIndexes.length - 1]).toBe(messages.length - 1);
    // The old messages before the oversized one must NOT have leapfrogged it.
    expect(window.included.map((m) => m.content)).not.toContain('old question');
    expect(window.included.map((m) => m.content)).not.toContain('old answer');
    // And nothing vanished: omitted + included is the whole conversation.
    expect(window.omitted.length + window.included.length).toBe(messages.length);
  });

  it('condenses an oversized message (keeping its start and end) instead of skipping it, when there is room', () => {
    const big = `BEGIN ${'x'.repeat(20_000)} FINISH`;
    const messages = [msg('user', 'first'), msg('assistant', 'second'), msg('user', big), msg('assistant', 'ok'), msg('user', 'latest')];
    const window = selectRecentWindow(messages, 1200);

    const condensed = window.included.find((m) => m.content.startsWith('BEGIN'));
    expect(condensed).toBeDefined();
    expect(condensed!.content).toMatch(/characters omitted/);
    expect(condensed!.content.endsWith('FINISH')).toBe(true);
    expect(window.condensedIndexes).toEqual([2]);
    expect(window.usedTokens).toBeLessThanOrEqual(1200);
    // Everything older is handed to the summarizer, in order.
    expect(window.omitted.map((m) => m.content)).toEqual(['first', 'second']);
  });

  it('always includes the latest message, condensing it if it alone exceeds the budget', () => {
    const window = selectRecentWindow([msg('user', 'earlier'), msg('assistant', 'reply'), msg('user', 'Z'.repeat(40_000))], 500);
    expect(window.included).toHaveLength(1);
    expect(window.included[0]!.role).toBe('user');
    expect(window.included[0]!.content).toMatch(/characters omitted/);
    expect(estimateMessageTokens(window.included[0]!)).toBeLessThanOrEqual(500);
    expect(window.omitted).toHaveLength(2);
  });

  it('does not condense an ordinary message that merely misses the remaining space', () => {
    const messages = [msg('user', 'a'.repeat(1200)), msg('assistant', 'b'.repeat(1200)), msg('user', 'c'.repeat(1200))];
    const window = selectRecentWindow(messages, 700); // fits two (~304 each), not three
    expect(window.condensedIndexes).toEqual([]);
    expect(window.included.every((m) => !m.content.includes('omitted'))).toBe(true);
  });

  it('starts the window on a user turn and keeps tool call/result sequences intact', () => {
    const messages: Message[] = [
      msg('user', 'u1 ' + 'x'.repeat(400)),
      msg('assistant', 'calling a tool'),
      { role: 'tool', content: 'tool result', toolCallId: 't1' },
      msg('assistant', 'answer based on tool'),
      msg('user', 'u2'),
      msg('assistant', 'a2'),
      msg('user', 'latest'),
    ];
    // Budget fits everything from the tool result onwards, but not u1.
    const window = selectRecentWindow(messages, 45);
    expect(window.included[0]?.role).toBe('user');
    // The orphaned tool result and the assistant turn after it were not kept without their request.
    expect(window.included.map((m) => m.content)).toEqual(['u2', 'a2', 'latest']);
    expect(window.omitted.map((m) => m.role)).toEqual(['user', 'assistant', 'tool', 'assistant']);
  });
});
