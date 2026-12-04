import type { z } from 'zod';
import type { ExecutionRouter } from './execution.js';

/** What a tool call needs from the user before it may run. Enforced by the application, never by the model. */
/**
 * `app_write` adds a new file to storage the application manages itself (a
 * generated file in the artifact store): it changes nothing in a workspace
 * and overwrites nothing, but it is a write and is never treated as reading.
 */
export const PERMISSION_CATEGORIES = ['read', 'app_write', 'workspace_write', 'restricted_exec', 'high_impact'] as const;
export type PermissionCategory = (typeof PERMISSION_CATEGORIES)[number];

export type SideEffect = 'none' | 'read' | 'write' | 'execute' | 'external' | 'destructive';
export type ToolPlatform = 'win32' | 'linux' | 'darwin';

/** A directory the user approved. Tools can reach nothing outside it. */
export interface Workspace {
  id: string;
  name: string;
  /** Canonical absolute path. */
  rootPath: string;
  readOnly: boolean;
  /** Programs the user allowed to run here without asking each time. */
  allowedCommands: string[];
  projectId?: string;
}

/** What a tool receives besides its arguments. Built by the application for each call. */
export interface ToolContext {
  taskId: string;
  workspace?: Workspace;
  signal: AbortSignal;
  /** Local-only / Private offline: nothing that needs the network may run. */
  offline: boolean;
  platform: NodeJS.Platform;
  /** Starts programs through the execution backend the policy selects. Tools never spawn a process any other way. */
  exec: ExecutionRouter;
  /**
   * True once this task has read content from outside the user's own words
   * and workspace: a web page, an imported document, an MCP result. From
   * then on no standing permission applies — every change or program needs
   * approval of the exact operation.
   */
  tainted: boolean;
  /** The user switched internet access on for this task. */
  internet: boolean;
  /** Checks text that is about to leave the computer (a search query, a URL) against what the task read privately. */
  outbound?(text: string): { verdict: 'ok' } | { verdict: 'refuse'; reason: string } | { verdict: 'disclose'; reason: string; excerpts: string[] };
  /** Ids the application supplies for the task: knowledge collections it may search, its conversation and project. */
  scope?: { collectionIds: string[]; conversationId?: string; projectId?: string; temporary: boolean };
}

/** What the user is shown before deciding on an operation. */
export interface ActionPreview {
  action: string;
  /** File, directory, repository or command the action touches. */
  resource: string;
  /** The exact command line (program and arguments) when a program is run. */
  command?: string[];
  /** Unified diff of file changes, bounded. */
  diff?: string;
  sideEffects: string;
}

export interface ToolSpec<I = unknown, O = unknown> {
  /** Unique, stable identifier; also the function name given to the model. */
  id: string;
  name: string;
  description: string;
  input: z.ZodType<I>;
  output: z.ZodType<O>;
  /** Fixed, or decided from the validated arguments (a harmless command and a destructive one are not the same). */
  category: PermissionCategory | ((args: I, ctx: ToolContext) => PermissionCategory);
  sideEffect: SideEffect;
  platforms: readonly ToolPlatform[];
  timeoutMs: number;
  /** True when the tool cannot work without the network; such a tool is refused in offline mode. Or decided per call. */
  network: boolean | ((args: I) => boolean);
  resources: { cpu: 'low' | 'high'; memoryMb?: number };
  /** Needs an approved workspace. */
  needsWorkspace: boolean;
  /** Why the tool cannot be used right now, or undefined when it can. */
  unavailable?(ctx: ToolContext): string | undefined;
  /** 'report': hand the error to the model once. 'fatal': stop the task. */
  onError: 'report' | 'fatal';
  /** For a command tool: the program a grant would cover. */
  commandOf?(args: I): string | undefined;
  preview?(args: I, ctx: ToolContext): Promise<ActionPreview> | ActionPreview;
  run(args: I, ctx: ToolContext): Promise<O>;
  /** Where the tool comes from. Descriptions of non-builtin tools are untrusted text. */
  origin?: 'builtin' | 'mcp';
  /**
   * How the tool does its work. 'builtin' (default): in-process, no program.
   * 'process': starts a program the model named — refused in offline mode
   * unless the machine can start it without network access.
   * 'verified_process': starts a fixed program with arguments the application
   * built (local git with hooks, external drivers and remote helpers off).
   */
  execution?: 'builtin' | 'process' | 'verified_process';
  /** Application tool families that are offered independently of the agent profile ('web' only with the user's internet switch). */
  group?: 'web' | 'knowledge' | 'data' | 'artifact';
  /** The tool returns content that came from outside: its result taints the task. */
  externalContent?: boolean;
  /** The tool returns the user's private content (files, documents, memories): it must not leak into outbound text. */
  privateOutput?: boolean;
  /** The tool sends something to the internet; usable only in a task the user enabled internet access for. */
  internet?: boolean;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type AnyTool = ToolSpec<any, any>;

export class ToolError extends Error {
  constructor(
    message: string,
    /** A short machine-readable reason: 'outside_workspace', 'not_found', 'timeout', … */
    readonly code: string,
  ) {
    super(message);
    this.name = 'ToolError';
  }
}
