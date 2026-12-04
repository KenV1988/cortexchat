import { condenseText, estimateMessageTokens, MESSAGE_OVERHEAD_TOKENS, type Message } from '@cortexchat/core';

export interface WindowSelection<T extends Message> {
  /** The most recent messages that fit, oldest first. Always a contiguous run ending at the latest message. */
  included: T[];
  /** Everything older than the window, oldest first. These must be represented by a summary, never dropped. */
  omitted: T[];
  /** Indexes (into the input) of included messages whose content was shortened to fit. */
  condensedIndexes: number[];
  /** Tokens used by `included`. */
  usedTokens: number;
}

/** A message this much smaller than the budget is never worth condensing; below this we stop instead. */
const MIN_CONDENSED_TOKENS = 200;

/**
 * Chooses the recent-message window for a token budget.
 *
 * Walks backwards from the latest message and stops at the first message
 * that cannot be included, so the window is always one unbroken run: the
 * model never sees a conversation with a hole in the middle.
 *
 * An oversized message (more than half the budget on its own) is not
 * skipped. It is shortened (beginning and end kept, with an explicit
 * omission marker) when enough room remains for that to be useful; otherwise
 * the window ends there and that message, like everything before it, is
 * left to the summary, which covers it in full.
 * The latest message is always included, condensed if necessary.
 *
 * The window never starts with a tool result or an assistant turn: a tool
 * result is only valid directly after the assistant message that requested
 * it, and chat templates expect the first turn to be the user's.
 */
export function selectRecentWindow<T extends Message>(messages: T[], maxTokens: number): WindowSelection<T> {
  const included: T[] = [];
  const condensedIndexes: number[] = [];
  let budget = Math.max(maxTokens, 0);
  let firstIncluded = messages.length;

  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i];
    if (!message) continue;
    const isLatest = i === messages.length - 1;
    const cost = estimateMessageTokens(message);

    if (cost <= budget) {
      included.unshift(message);
      budget -= cost;
      firstIncluded = i;
      continue;
    }

    // Only a genuinely oversized message is condensed. An ordinary message
    // that just misses the remaining space ends the window instead, and is
    // covered by the summary along with everything before it.
    const room = budget - MESSAGE_OVERHEAD_TOKENS;
    const oversized = cost > maxTokens / 2;
    if (isLatest || (oversized && room >= MIN_CONDENSED_TOKENS)) {
      const condensed = condenseText(message.content, Math.max(room, 0));
      included.unshift({ ...message, content: condensed.text });
      condensedIndexes.unshift(i);
      budget = 0;
      firstIncluded = i;
    }
    break;
  }

  // Trim the head so the window opens on a user turn.
  while (included.length > 1 && included[0] && included[0].role !== 'user') {
    included.shift();
    if (condensedIndexes[0] === firstIncluded) condensedIndexes.shift();
    firstIncluded++;
  }

  const usedTokens = included.reduce((sum, m) => sum + estimateMessageTokens(m), 0);
  return { included, omitted: messages.slice(0, firstIncluded), condensedIndexes, usedTokens };
}

export interface WorkingMemoryResult {
  /** Messages that fit the token budget and should be sent to the model. */
  included: Message[];
  /** Older messages pushed out of the budget; these must be summarized, not dropped. */
  trimmed: Message[];
}

/**
 * Sliding-window working memory: keeps the most recent contiguous messages
 * that fit `maxTokens`, always preserving leading system messages. Nothing
 * here calls a model — pure, synchronous, and cheap by design so it can run
 * on every single turn without cost.
 */
export function buildWorkingMemory(messages: Message[], maxTokens: number): WorkingMemoryResult {
  const systemMessages = messages.filter((m) => m.role === 'system');
  const rest = messages.filter((m) => m.role !== 'system');

  const budget = maxTokens - systemMessages.reduce((sum, m) => sum + estimateMessageTokens(m), 0);
  const window = selectRecentWindow(rest, budget);

  return { included: [...systemMessages, ...window.included], trimmed: window.omitted };
}
