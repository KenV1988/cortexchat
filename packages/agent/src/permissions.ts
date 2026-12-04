import { createHash } from 'node:crypto';
import type { AnyTool, PermissionCategory, ToolContext } from './types.js';

/**
 * The permission engine. It runs at the execution boundary, after the
 * model's request was validated and before anything is executed; no text a
 * model, a file, a tool result or an MCP server produces can change its
 * answer. Only rows the user created (approvals and grants) can.
 */

export interface Grant {
  id: string;
  scope: 'task' | 'workspace';
  taskId?: string;
  workspaceId?: string;
  toolId: string;
  /** For command tools: the exact program covered. */
  command?: string;
  category: PermissionCategory;
}

export type Decision =
  | { decision: 'allow'; reason: string; via: 'category' | 'approval' | 'grant' | 'workspace_command' }
  | { decision: 'ask'; reason: string; category: PermissionCategory }
  | { decision: 'deny'; reason: string; code: string };

/** Stable JSON: object keys sorted, so the same arguments always hash the same. */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(',')}}`;
}

/** What an approval is bound to: this tool with exactly these arguments in this workspace. */
export function operationHash(toolId: string, args: unknown, workspaceId?: string): string {
  return createHash('sha256').update(`${toolId}\n${workspaceId ?? ''}\n${canonicalJson(args)}`).digest('hex');
}

export function categoryOf(tool: AnyTool, args: unknown, ctx: ToolContext): PermissionCategory {
  return typeof tool.category === 'function' ? tool.category(args, ctx) : tool.category;
}

export interface DecisionInput {
  tool: AnyTool;
  /** Arguments that already passed the tool's input schema. */
  args: unknown;
  ctx: ToolContext;
  /** Tools the task's profile may use. */
  allowedTools: ReadonlySet<string> | 'all';
  /** Hashes of operations the user approved once and that were not used yet. */
  approvedOnce: ReadonlySet<string>;
  /** Unrevoked grants of this task and this workspace. */
  grants: readonly Grant[];
}

export function decide(input: DecisionInput): Decision {
  const { tool, args, ctx } = input;
  if (input.allowedTools !== 'all' && !input.allowedTools.has(tool.id)) {
    return { decision: 'deny', code: 'not_in_profile', reason: `the tool "${tool.id}" is not available to this agent profile` };
  }
  if (!(tool.platforms as readonly string[]).includes(ctx.platform)) {
    return { decision: 'deny', code: 'unsupported_platform', reason: `the tool "${tool.id}" does not run on this operating system` };
  }
  const unavailable = tool.unavailable?.(ctx);
  if (unavailable) return { decision: 'deny', code: 'unavailable', reason: unavailable };

  const needsNetwork = typeof tool.network === 'function' ? tool.network(args) : tool.network;
  if ((needsNetwork || tool.internet) && ctx.offline) {
    return { decision: 'deny', code: 'offline', reason: 'this needs the network, and cortexchat is in local-only / offline mode' };
  }
  if (tool.internet && !ctx.internet) {
    return { decision: 'deny', code: 'internet_not_enabled', reason: 'internet access is not switched on for this task; only the user can switch it on' };
  }
  // Offline is not enforced by reading command names: any program can open a connection.
  // A program the model chose runs offline only where the operating system can cut its network.
  if (ctx.offline && tool.execution === 'process' && !ctx.exec.networkIsolationAvailable) {
    return { decision: 'deny', code: 'offline_no_isolation', reason: `offline mode is on and this computer cannot start a program without network access (${ctx.exec.unavailableReason}); running programs is switched off in offline mode` };
  }
  if (ctx.offline && tool.origin === 'mcp' && !(tool as { networkIsolated?: boolean }).networkIsolated) {
    return { decision: 'deny', code: 'offline_mcp', reason: 'offline mode is on and this MCP server was not started without network access' };
  }
  if (tool.needsWorkspace && !ctx.workspace) {
    return { decision: 'deny', code: 'no_workspace', reason: 'no workspace is approved for this task; the user has to approve a folder first' };
  }

  const category = categoryOf(tool, args, ctx);
  if (category !== 'read' && ctx.workspace?.readOnly && tool.needsWorkspace) {
    return { decision: 'deny', code: 'read_only_workspace', reason: 'the workspace is approved for reading only' };
  }
  if (category === 'read') return { decision: 'allow', via: 'category', reason: 'reading inside the approved workspace' };

  // An approval covers exactly one operation: this tool, these arguments, this workspace.
  if (input.approvedOnce.has(operationHash(tool.id, args, ctx.workspace?.id))) {
    return { decision: 'allow', via: 'approval', reason: 'the user approved this exact operation' };
  }

  // High impact: nothing but an approval of the exact operation is ever enough.
  if (category === 'high_impact') {
    return { decision: 'ask', category, reason: 'high-impact action: needs approval of this exact operation' };
  }

  // Content from outside must never be able to spend a permission the user gave earlier:
  // after the task has read any, only approval of the exact operation counts.
  if (ctx.tainted) {
    return { decision: 'ask', category, reason: `${what(category)} — and this task has read content from outside (a web page, a document or an external tool), so earlier permissions do not apply` };
  }

  const command = tool.commandOf?.(args);
  const covers = (g: Grant) =>
    g.toolId === tool.id &&
    // A grant never reaches a stricter category than the one it was given for.
    rank(g.category) >= rank(category) &&
    // A command grant covers one program; a grant without a program never covers a command tool.
    (tool.commandOf ? g.command !== undefined && g.command === command : true) &&
    ((g.scope === 'task' && g.taskId === ctx.taskId) || (g.scope === 'workspace' && ctx.workspace !== undefined && g.workspaceId === ctx.workspace.id));
  if (input.grants.some(covers)) return { decision: 'allow', via: 'grant', reason: 'covered by a permission the user gave earlier' };

  if (category === 'restricted_exec' && command !== undefined && ctx.workspace?.allowedCommands.includes(command)) {
    return { decision: 'allow', via: 'workspace_command', reason: `"${command}" is an approved command for this workspace` };
  }
  return { decision: 'ask', category, reason: what(category) };
}

function what(category: PermissionCategory): string {
  if (category === 'app_write') return "creates a file in the application's own storage";
  return category === 'workspace_write' ? 'changes files in the workspace' : 'runs a program';
}

function rank(category: PermissionCategory): number {
  return { read: 0, app_write: 1, workspace_write: 2, restricted_exec: 3, high_impact: 4 }[category];
}

/** Which standing permissions the user may give for an operation of this category. High impact: none. */
export function grantableScopes(category: PermissionCategory): Array<'once' | 'task' | 'workspace'> {
  if (category === 'high_impact') return ['once'];
  // Creating files in the application's own storage is permitted for one task at most, never for a whole workspace.
  if (category === 'app_write') return ['once', 'task'];
  return ['once', 'task', 'workspace'];
}
