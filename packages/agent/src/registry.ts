import { z } from 'zod';
import type { ToolDefinition } from '@cortexchat/core';
import { ToolError, type AnyTool, type ToolContext } from './types.js';

/** Largest tool result (in characters) that is handed back to a model. The full result stays in the task log up to its own limit. */
export const MAX_RESULT_CHARS_FOR_MODEL = 6_000;
const ID_RE = /^[a-z][a-z0-9_]{1,63}$/;

export type ValidatedCall = { ok: true; tool: AnyTool; args: unknown } | { ok: false; code: 'unknown_tool' | 'invalid_arguments'; message: string };

export type ExecutionResult =
  | { ok: true; output: unknown; durationMs: number }
  | { ok: false; code: string; message: string; durationMs: number };

/**
 * Every tool an agent can call is registered here with its schemas and
 * limits. The registry validates and runs; whether a call is *allowed* is
 * decided by the permission engine before `execute` is reached.
 */
export class ToolRegistry {
  private readonly tools = new Map<string, AnyTool>();

  register(tool: AnyTool): void {
    if (!ID_RE.test(tool.id)) throw new Error(`invalid tool id "${tool.id}"`);
    if (this.tools.has(tool.id)) throw new Error(`tool "${tool.id}" is already registered`);
    this.tools.set(tool.id, tool);
  }

  unregister(id: string): void {
    this.tools.delete(id);
  }

  get(id: string): AnyTool | undefined {
    return this.tools.get(id);
  }

  list(): AnyTool[] {
    return [...this.tools.values()];
  }

  /** Function definitions for a model, limited to the tools it may use on this platform. */
  definitions(allowed: ReadonlySet<string> | 'all', platform: NodeJS.Platform): ToolDefinition[] {
    return this.list()
      .filter((t) => (allowed === 'all' || allowed.has(t.id)) && (t.platforms as readonly string[]).includes(platform))
      .map((t) => ({ name: t.id, description: t.description.slice(0, 600), parameters: jsonSchemaOf(t) }));
  }

  /** Checks a model's request: the tool must exist and the arguments must match its schema exactly. */
  validate(name: unknown, rawArgs: unknown): ValidatedCall {
    if (typeof name !== 'string' || !this.tools.has(name)) {
      return { ok: false, code: 'unknown_tool', message: `There is no tool named ${JSON.stringify(String(name).slice(0, 80))}.` };
    }
    const tool = this.tools.get(name)!;
    const parsed = tool.input.safeParse(rawArgs ?? {});
    if (!parsed.success) {
      const issues = parsed.error.issues
        .slice(0, 5)
        .map((i) => `${i.path.join('.') || '(arguments)'}: ${i.message}`)
        .join('; ');
      return { ok: false, code: 'invalid_arguments', message: `Invalid arguments for ${name}: ${issues}` };
    }
    return { ok: true, tool, args: parsed.data };
  }

  /** Runs a validated, permitted call with the tool's timeout and the caller's cancellation. Never throws. */
  async execute(tool: AnyTool, args: unknown, ctx: ToolContext): Promise<ExecutionResult> {
    const started = Date.now();
    const timeout = AbortSignal.timeout(tool.timeoutMs);
    const signal = AbortSignal.any([ctx.signal, timeout]);
    try {
      const output = await Promise.race([
        tool.run(args, { ...ctx, signal }),
        new Promise<never>((_, reject) => {
          const onAbort = () => reject(timeout.aborted ? new ToolError(`timed out after ${Math.round(tool.timeoutMs / 1000)} s`, 'timeout') : new ToolError('cancelled', 'cancelled'));
          if (signal.aborted) onAbort();
          else signal.addEventListener('abort', onAbort, { once: true });
        }),
      ]);
      const checked = tool.output.safeParse(output);
      if (!checked.success) return { ok: false, code: 'invalid_output', message: 'the tool returned a result that does not match its schema', durationMs: Date.now() - started };
      return { ok: true, output: checked.data, durationMs: Date.now() - started };
    } catch (error) {
      const code = error instanceof ToolError ? error.code : 'tool_error';
      const message = error instanceof Error ? error.message : String(error);
      return { ok: false, code, message: message.slice(0, 2000), durationMs: Date.now() - started };
    }
  }
}

function jsonSchemaOf(tool: AnyTool): Record<string, unknown> {
  // MCP tools carry the JSON Schema their server declared.
  const declared = (tool as { jsonSchema?: Record<string, unknown> }).jsonSchema;
  if (declared) return declared;
  const schema = z.toJSONSchema(tool.input, { io: 'input', unrepresentable: 'any' }) as Record<string, unknown>;
  delete schema.$schema;
  return schema;
}

/** Serializes a tool result for a model: bounded, with an explicit marker when it was cut. */
export function renderResultForModel(output: unknown, limit = MAX_RESULT_CHARS_FOR_MODEL): string {
  const text = typeof output === 'string' ? output : JSON.stringify(output, null, 1);
  if (text.length <= limit) return text;
  const head = Math.floor(limit * 0.7);
  const tail = limit - head;
  return `${text.slice(0, head)}\n… [${text.length - limit} characters left out] …\n${text.slice(text.length - tail)}`;
}
