/**
 * Token-budget planning for one inference call.
 *
 * The context a model receives is assembled from several sources that all
 * compete for the same window. This module decides — purely, with no I/O —
 * how many tokens each source may use, so the assembled prompt is guaranteed
 * to fit the model that was actually chosen, regardless of how long the
 * conversation's lifetime history has become.
 */

export interface ContextBudgetRequest {
  /** Effective context window of the chosen model, in tokens (after any runtime cap such as Ollama's num_ctx). */
  contextWindow: number;
  /** Tokens the caller would like to keep free for the model's reply. Scaled down for small windows. */
  desiredOutputTokens?: number;
  /** Hard cap on input tokens regardless of window size (keeps latency and memory bounded on huge-window models). */
  maxInputTokens?: number;
  /** Fraction of the input budget held back to absorb token-estimation error. */
  safetyMargin?: number;
  /** Tokens that must be present and cannot be trimmed. */
  fixed: {
    /** System instructions. */
    system: number;
    /** Tool/function definitions sent with the request. */
    toolDefinitions?: number;
  };
  /** How many tokens each trimmable source would use if it were unconstrained. */
  requested: {
    /** Summary of conversation history that no longer fits verbatim. */
    summary?: number;
    /** Retrieved long-term memories. */
    memories?: number;
    /** Retrieved document excerpts. */
    documents?: number;
    /** Tool responses that must accompany the recent messages. */
    toolResponses?: number;
    /** The latest user message; history must be able to hold at least this much. */
    latestMessage: number;
  };
}

export interface ContextBudgetPlan {
  contextWindow: number;
  /** Tokens kept free for the reply. */
  reservedOutput: number;
  /** Total tokens the assembled prompt may use (already net of the safety margin). */
  inputBudget: number;
  system: number;
  toolDefinitions: number;
  summary: number;
  memories: number;
  documents: number;
  toolResponses: number;
  /** Tokens available for recent conversation messages, including the latest one. */
  history: number;
  /** True when even the fixed parts plus the latest message cannot fit; the latest message must be condensed. */
  latestMessageMustBeCondensed: boolean;
}

const DEFAULTS = {
  desiredOutputTokens: 2000,
  maxOutputShare: 0.25,
  safetyMargin: 0.1,
  // Upper bounds, as a share of what is left after the fixed parts.
  summaryShare: 0.2,
  memoriesShare: 0.15,
  documentsShare: 0.35,
  toolResponsesShare: 0.25,
  // History is what makes a conversation feel continuous; it never gets
  // less than this share while there is history to show.
  minHistoryShare: 0.4,
} as const;

export function planContextBudget(request: ContextBudgetRequest): ContextBudgetPlan {
  const contextWindow = Math.max(Math.floor(request.contextWindow), 0);
  const safetyMargin = request.safetyMargin ?? DEFAULTS.safetyMargin;

  const reservedOutput = Math.max(
    Math.min(request.desiredOutputTokens ?? DEFAULTS.desiredOutputTokens, Math.floor(contextWindow * DEFAULTS.maxOutputShare)),
    0,
  );

  let inputBudget = Math.floor((contextWindow - reservedOutput) * (1 - safetyMargin));
  if (request.maxInputTokens !== undefined) inputBudget = Math.min(inputBudget, Math.floor(request.maxInputTokens));
  inputBudget = Math.max(inputBudget, 0);

  const system = Math.min(request.fixed.system, inputBudget);
  const toolDefinitions = Math.min(request.fixed.toolDefinitions ?? 0, inputBudget - system);
  const flexible = Math.max(inputBudget - system - toolDefinitions, 0);

  const cap = (requested: number | undefined, share: number) =>
    Math.max(Math.min(Math.floor(requested ?? 0), Math.floor(flexible * share)), 0);

  let summary = cap(request.requested.summary, DEFAULTS.summaryShare);
  let memories = cap(request.requested.memories, DEFAULTS.memoriesShare);
  let documents = cap(request.requested.documents, DEFAULTS.documentsShare);
  let toolResponses = cap(request.requested.toolResponses, DEFAULTS.toolResponsesShare);

  // History needs room for at least the latest message (or its guaranteed
  // minimum share, whichever is larger, but never more than everything).
  const latest = Math.max(Math.floor(request.requested.latestMessage), 0);
  const historyFloor = Math.min(flexible, Math.max(latest, Math.floor(flexible * DEFAULTS.minHistoryShare)));

  let history = flexible - summary - memories - documents - toolResponses;
  if (history < historyFloor) {
    // Give tokens back to history, taking from the least essential source
    // first: documents, then memories, then tool responses, then summary.
    let deficit = historyFloor - history;
    const take = (current: number): number => {
      const taken = Math.min(current, deficit);
      deficit -= taken;
      return current - taken;
    };
    documents = take(documents);
    memories = take(memories);
    toolResponses = take(toolResponses);
    summary = take(summary);
    history = flexible - summary - memories - documents - toolResponses;
  }

  return {
    contextWindow,
    reservedOutput,
    inputBudget,
    system,
    toolDefinitions,
    summary,
    memories,
    documents,
    toolResponses,
    history,
    latestMessageMustBeCondensed: latest > history,
  };
}
