import type { ChatParams, ModelFeature, StreamChunk, ToolCall } from '@cortexchat/core';
import { grade, type GradeResult } from './graders.js';
import type { EvalCategory, EvalTask } from './tasks.js';

/** The one thing the runner needs from a model: a streaming chat call. */
export type ChatFn = (params: ChatParams) => AsyncIterable<StreamChunk>;

export interface TaskResult {
  id: string;
  category: EvalCategory;
  language: 'en' | 'et';
  /** `skipped`: the model lacks a feature the task needs. `error`: the call failed. */
  status: 'graded' | 'manual' | 'skipped' | 'error';
  passed: boolean | null;
  detail: string;
  /** The reply finished normally (not cut off, not failed). */
  completed: boolean;
  reply: string;
  ttftMs?: number;
  totalMs?: number;
  loadMs?: number;
  tokensPerSecond?: number;
  promptTokens?: number;
  outputTokens?: number;
  /** Share of the context window the prompt used, from the runtime's own token count. */
  contextUtilization?: number;
  /** Score from an independent judge model, 1-5. Only for manual tasks, only when a judge was supplied. */
  judgeScore?: number;
}

export interface RunOptions {
  model: string;
  tasks: EvalTask[];
  chat: ChatFn;
  /** Features the model has; tasks requiring others are skipped. */
  features: ModelFeature[];
  contextWindow: number;
  /** Per-task time limit. */
  timeoutMs?: number;
  now?: () => number;
  onResult?: (result: TaskResult) => void;
  /** An optional second model that scores manual tasks. Must not be the model under test. */
  judge?: { model: string; chat: ChatFn };
}

/**
 * A model must not be the only judge of its own answers: it shares its own
 * blind spots. Compared after dropping the `:latest` tag and case.
 */
export function assertIndependentJudge(model: string, judgeModel: string): void {
  const norm = (m: string) => m.trim().toLowerCase().replace(/:latest$/, '');
  if (norm(model) === norm(judgeModel)) {
    throw new Error(`The judge model must be a different model from the one being evaluated (${model}).`);
  }
}

const JUDGE_PROMPT = (task: EvalTask, rubric: string, reply: string) =>
  `You are grading another model's answer. Be strict.\n\nTask given to the model:\n${task.messages.map((m) => `${m.role}: ${m.content}`).join('\n')}\n\n` +
  `Grading rubric: ${rubric}\n\nAnswer to grade:\n${reply}\n\n` +
  'Reply with a single digit from 1 (fails the rubric) to 5 (fully meets it) and nothing else.';

async function collect(chat: ChatFn, params: ChatParams, now: () => number) {
  const started = now();
  let text = '';
  let ttftMs: number | undefined;
  let final: StreamChunk | undefined;
  const toolCalls: ToolCall[] = [];
  for await (const chunk of chat(params)) {
    if ((chunk.delta || chunk.toolCalls?.length) && ttftMs === undefined) ttftMs = now() - started;
    text += chunk.delta;
    if (chunk.toolCalls) toolCalls.push(...chunk.toolCalls);
    if (chunk.done) {
      final = chunk;
      break;
    }
  }
  return { text, toolCalls, final, ttftMs, totalMs: now() - started };
}

export async function runEvaluation(options: RunOptions): Promise<TaskResult[]> {
  const now = options.now ?? Date.now;
  if (options.judge) assertIndependentJudge(options.model, options.judge.model);
  const results: TaskResult[] = [];
  const thinks = options.features.includes('thinking');

  // One task at a time: a benchmark must not be the thing that overloads the computer.
  for (const task of options.tasks) {
    const base = { id: task.id, category: task.category, language: task.language };
    let result: TaskResult;
    if (task.requires && !options.features.includes(task.requires)) {
      result = { ...base, status: 'skipped', passed: null, detail: `the model does not report "${task.requires}" support`, completed: false, reply: '' };
    } else {
      try {
        const out = await collect(
          options.chat,
          {
            model: options.model,
            messages: task.messages,
            options: {
              temperature: 0,
              contextWindow: options.contextWindow,
              maxTokens: task.maxTokens ?? 200,
              signal: AbortSignal.timeout(options.timeoutMs ?? 5 * 60_000),
              ...(task.format ? { format: task.format } : {}),
              ...(task.tools ? { tools: task.tools } : {}),
              // Measured on the answer itself; thinking would change both speed and length.
              ...(thinks ? { think: false } : {}),
            },
          },
          now,
        );
        const completed = Boolean(out.final) && out.final?.finishReason !== 'length' && out.final?.finishReason !== 'error';
        const verdict: GradeResult = grade(task.grader, out.text, out.toolCalls);
        const usage = out.final?.usage;
        const evalMs = out.final?.timing?.evalMs ?? (out.ttftMs !== undefined ? out.totalMs - out.ttftMs : undefined);
        result = {
          ...base,
          status: verdict.passed === null ? 'manual' : 'graded',
          passed: verdict.passed,
          detail: verdict.detail,
          completed,
          reply: out.text.slice(0, 4000),
          ...(out.ttftMs !== undefined ? { ttftMs: out.ttftMs } : {}),
          totalMs: out.totalMs,
          ...(out.final?.timing?.loadMs !== undefined ? { loadMs: out.final.timing.loadMs } : {}),
          ...(usage && usage.completionTokens > 0 && evalMs && evalMs > 0 ? { tokensPerSecond: Math.round((usage.completionTokens / (evalMs / 1000)) * 10) / 10 } : {}),
          ...(usage ? { promptTokens: usage.promptTokens, outputTokens: usage.completionTokens, contextUtilization: Math.round((usage.promptTokens / options.contextWindow) * 1000) / 1000 } : {}),
        };

        if (result.status === 'manual' && options.judge && task.grader.kind === 'manual' && completed) {
          try {
            const judged = await collect(
              options.judge.chat,
              { model: options.judge.model, messages: [{ role: 'user', content: JUDGE_PROMPT(task, task.grader.rubric, out.text) }], options: { temperature: 0, maxTokens: 16, signal: AbortSignal.timeout(options.timeoutMs ?? 5 * 60_000) } },
              now,
            );
            const digit = /[1-5]/.exec(judged.text)?.[0];
            if (digit) result.judgeScore = Number(digit);
          } catch {
            // a failed judge call leaves the task ungraded; it never becomes a pass
          }
        }
      } catch (error) {
        result = { ...base, status: 'error', passed: false, detail: error instanceof Error ? error.message.slice(0, 300) : 'the call failed', completed: false, reply: '' };
      }
    }
    results.push(result);
    options.onResult?.(result);
  }
  return results;
}
