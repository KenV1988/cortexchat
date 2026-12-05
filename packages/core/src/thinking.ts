import type { Category, IntelligenceMode } from './types.js';

/**
 * Whether a thinking-capable model reasons before it answers, decided by the
 * application for every request — never left to the model's default.
 *
 * Reasoning is expensive on ordinary hardware: on a 4 GB laptop GPU a 4B
 * model spent 600+ reasoning tokens (54 s) on "17 * 23" and answered the same
 * question correctly in 1 s without it. It is therefore off unless the mode
 * and the request call for it, and when it is on it gets only a share of the
 * reply budget (`budgetShare`), so the answer always has room.
 *
 * Pure and deterministic: mode plus the classifier's verdict on the latest
 * user message, no model call.
 */
export interface ThinkingRequest {
  mode?: IntelligenceMode;
  category: Category;
  /** Classifier confidence for the category (0..1). */
  confidence: number;
  /** Estimated tokens of the latest user message. */
  estimatedTokens: number;
}

export interface ThinkingDecision {
  think: boolean;
  /** Share of the reply budget reasoning may use before the app stops it and asks for the answer directly. */
  budgetShare: number;
  /**
   * Longest time reasoning may run before any answer text, whatever its token share. On a 4 GB laptop GPU a
   * 4B model reasons at about 9 tokens/s, so a token share alone let reasoning run for 2 minutes before it
   * was cut; faster hardware reasons further in the same time.
   */
  maxReasoningMs: number;
  reason: string;
}

const TRIVIAL: ReadonlySet<Category> = new Set<Category>(['greeting', 'small_talk']);
/** Tasks where working it out step by step can matter, once they are substantial. */
const STEPWISE: ReadonlySet<Category> = new Set<Category>(['math', 'programming', 'planning']);
/** The classifier's explicit "explain / compare / argue" signal (its length-only fallback is 0.55). */
const EXPLICIT_REASONING = 0.65;
/** A request at least this long (in tokens) is a substantial task, not a quick question or a small edit. */
export const SUBSTANTIAL_TASK_TOKENS = 150;
const REASONING_QUESTION_TOKENS = 40;
const BALANCED_REASONING_TOKENS = 80;

/** Reasoning time limits: ordinary reasoning, and Deep Think (asked for explicitly; measured on a GTX 1650 Ti, a correct Deep answer needed 156 s of reasoning). */
export const REASONING_TIME_MS = 45_000;
export const DEEP_REASONING_TIME_MS = 240_000;

const off = (reason: string): ThinkingDecision => ({ think: false, budgetShare: 0, maxReasoningMs: 0, reason });
const on = (reason: string, budgetShare = 0.5, maxReasoningMs = REASONING_TIME_MS): ThinkingDecision => ({ think: true, budgetShare, maxReasoningMs, reason });

export function decideThinking(req: ThinkingRequest): ThinkingDecision {
  const { category, confidence, estimatedTokens: tokens } = req;
  const mode = req.mode ?? 'auto';
  if (TRIVIAL.has(category)) return off('greeting or small talk');
  if (mode === 'fast') return off('Fast mode');
  if (mode === 'deep') return on('Deep Think', 0.75, DEEP_REASONING_TIME_MS);

  const explicitReasoning = category === 'complex_reasoning' && confidence >= EXPLICIT_REASONING;
  if (category === 'multi_agent_task') return on('multi-step task');

  if (mode === 'balanced') {
    return explicitReasoning && tokens >= BALANCED_REASONING_TOKENS ? on('substantial reasoning request') : off('ordinary request (Balanced)');
  }
  if (mode === 'coding') {
    if (explicitReasoning && tokens >= REASONING_QUESTION_TOKENS) return on('reasoning about code');
    return STEPWISE.has(category) && tokens >= SUBSTANTIAL_TASK_TOKENS ? on('substantial coding task') : off('simple code question or small edit');
  }
  // auto and private
  if (explicitReasoning && tokens >= REASONING_QUESTION_TOKENS) return on('explicit reasoning request');
  if (STEPWISE.has(category) && tokens >= SUBSTANTIAL_TASK_TOKENS) return on(`substantial ${category} task`);
  return off('ordinary request');
}
