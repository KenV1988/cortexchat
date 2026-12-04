import { condenseText, estimateTokens, planContextBudget, MESSAGE_OVERHEAD_TOKENS, type Message, type ToolDefinition } from '@cortexchat/core';

/**
 * Fits an agent task's transcript into the window the model really runs
 * with, using the same budget planner as the chat context assembler.
 *
 * What is kept: the system text, the objective (the first message) and the
 * most recent unbroken run of the exchange. An assistant message and the
 * tool results that answer it are kept or left out together. Whatever does
 * not fit is replaced by one explicit note that says how much was left out
 * and lists what those steps did — never dropped silently.
 */
export interface FitInput {
  contextWindow: number;
  system: string;
  /** messages[0] is the objective. */
  messages: Message[];
  tools?: ToolDefinition[];
  desiredOutputTokens: number;
  /** One line per finished step, oldest first; used for the note about what was left out. */
  stepSummaries?: string[];
}

export interface FitResult {
  messages: Message[];
  omitted: number;
  promptTokens: number;
  reservedOutput: number;
}

function tokensOf(message: Message): number {
  return estimateTokens(message.content) + (message.toolCalls ? estimateTokens(JSON.stringify(message.toolCalls)) : 0) + MESSAGE_OVERHEAD_TOKENS;
}

export function fitTranscript(input: FitInput): FitResult {
  const [objective, ...rest] = input.messages;
  if (!objective) throw new Error('an agent transcript starts with the objective');
  const toolText = input.tools?.length ? JSON.stringify(input.tools) : '';
  const plan = planContextBudget({
    contextWindow: input.contextWindow,
    desiredOutputTokens: input.desiredOutputTokens,
    fixed: { system: estimateTokens(input.system) + MESSAGE_OVERHEAD_TOKENS, toolDefinitions: toolText ? estimateTokens(toolText) : 0 },
    requested: { latestMessage: tokensOf(objective) },
  });
  let available = plan.inputBudget - plan.system - plan.toolDefinitions;

  // The objective always goes in; shortened only if the window cannot hold it at all.
  let first = objective;
  const half = Math.max(64, Math.floor(available / 2));
  if (tokensOf(first) > half) first = { ...first, content: condenseText(first.content, half - MESSAGE_OVERHEAD_TOKENS).text };
  available -= tokensOf(first);

  // Group an assistant message with the tool results that answer it.
  const groups: Message[][] = [];
  for (const message of rest) {
    if (message.role === 'tool' && groups.length > 0) groups[groups.length - 1]!.push(message);
    else groups.push([message]);
  }

  const NOTE_RESERVE = 220;
  const kept: Message[][] = [];
  let used = 0;
  let index = groups.length - 1;
  for (; index >= 0; index--) {
    const group = groups[index]!;
    const cost = group.reduce((sum, m) => sum + tokensOf(m), 0);
    const reserve = index > 0 ? NOTE_RESERVE : 0;
    if (used + cost + reserve > available) {
      // The newest group must be present: shorten its tool results rather than lose it.
      if (kept.length === 0) {
        const share = Math.max(48, Math.floor((available - reserve) / group.length) - MESSAGE_OVERHEAD_TOKENS);
        const shortened = group.map((m) => (tokensOf(m) > share ? { ...m, content: condenseText(m.content, share).text } : m));
        kept.unshift(shortened);
        used += shortened.reduce((sum, m) => sum + tokensOf(m), 0);
        index--;
      }
      break;
    }
    kept.unshift(group);
    used += cost;
  }
  const omittedGroups = groups.slice(0, index + 1);
  const omitted = omittedGroups.reduce((n, g) => n + g.length, 0);

  const messages: Message[] = [{ role: 'system', content: input.system }, first];
  if (omitted > 0) {
    const summaries = (input.stepSummaries ?? []).slice(-40);
    const lines = summaries.length ? `\nWhat was done so far (from the task log, oldest first):\n${summaries.map((s) => `- ${s}`).join('\n')}` : '';
    const note = condenseText(`[Note from cortexchat: ${omitted} earlier messages of this task are not shown because they do not fit the model's context. Their results are in the task log.${lines}]`, NOTE_RESERVE - MESSAGE_OVERHEAD_TOKENS).text;
    messages.push({ role: 'user', content: note });
  }
  for (const group of kept) messages.push(...group);
  return { messages, omitted, promptTokens: messages.reduce((sum, m) => sum + tokensOf(m), 0) + plan.toolDefinitions, reservedOutput: plan.reservedOutput };
}
