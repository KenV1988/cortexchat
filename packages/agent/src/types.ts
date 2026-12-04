import type { z } from 'zod';

/** What a tool call needs from the user before it may run. Enforced by the application, never by the model. */
export const PERMISSION_CATEGORIES = ['read', 'workspace_write', 'restricted_exec', 'high_impact'] as const;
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
