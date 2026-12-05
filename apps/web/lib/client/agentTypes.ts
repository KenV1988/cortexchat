/** Shapes of the agent API responses, as the UI uses them. */

export type TaskState = 'CREATED' | 'CLASSIFYING' | 'PLANNING' | 'WAITING_FOR_PERMISSION' | 'RUNNING' | 'VERIFYING' | 'PAUSED' | 'COMPLETED' | 'FAILED' | 'CANCELLED' | 'INTERRUPTED';

export const STATE_LABEL: Record<TaskState, string> = {
  CREATED: 'Queued',
  CLASSIFYING: 'Assessing the request',
  PLANNING: 'Planning',
  WAITING_FOR_PERMISSION: 'Waiting for your permission',
  RUNNING: 'Working',
  VERIFYING: 'Checking the result',
  PAUSED: 'Paused',
  COMPLETED: 'Completed',
  FAILED: 'Failed',
  CANCELLED: 'Cancelled',
  INTERRUPTED: 'Interrupted',
};

export const STATE_HINT: Partial<Record<TaskState, string>> = {
  INTERRUPTED: 'cortexchat stopped while this task was running. Nothing is resumed by itself: look at the timeline, then resume or cancel.',
  WAITING_FOR_PERMISSION: 'The task does nothing until you answer the request below.',
  PAUSED: 'Paused at a safe point. Resume to continue from where it stopped.',
};

export const ACTIVE_STATES: readonly TaskState[] = ['CREATED', 'CLASSIFYING', 'PLANNING', 'RUNNING', 'VERIFYING', 'WAITING_FOR_PERMISSION'];

export interface Budget {
  maxModelCalls: number;
  maxToolCalls: number;
  maxIterations: number;
  maxOutputTokens: number;
  maxDurationMs: number;
}

export interface Usage {
  modelCalls: number;
  toolCalls: number;
  iterations: number;
  promptTokens: number;
  outputTokens: number;
  activeMs: number;
  invalidToolCalls: number;
  deniedToolCalls: number;
  searches?: number;
  sources?: number;
}

/** A page a research task retrieved. */
export interface ResearchSourceRow {
  id: string;
  n: number;
  url: string;
  finalUrl: string;
  title: string;
  author?: string;
  publishedAt?: string;
  modifiedAt?: string;
  retrievedAt: string;
  reliability: { tier: string; reasons: string[] };
  flags: string[];
  query?: string;
  excerpt: string;
}

export interface Verification {
  check: string;
  kind: 'deterministic' | 'model';
  passed: boolean | null;
  evidence: string;
}

export interface Outcome {
  filesChanged: Array<{ path: string; action: string }>;
  commands: Array<{ command: string; exitCode: number | null }>;
  commits: Array<{ hash: string; branch: string }>;
  verification: Verification[];
  agentSummary: string;
  blocker?: string;
  usage: Usage;
}

export interface TaskRow {
  id: string;
  kind?: 'agent' | 'research' | 'deep_research';
  conversationId?: string;
  projectId?: string;
  workspaceId?: string;
  profile: string;
  objective: string;
  state: TaskState;
  plan: Array<{ title: string; status: 'pending' | 'active' | 'done' | 'skipped' | 'untracked' }>;
  budget: Budget;
  usage: Usage;
  verification: Verification[];
  outcome?: Outcome;
  error?: string;
  temporary: boolean;
  allowCloud: boolean;
  model?: string;
  createdAt: number;
  updatedAt: number;
  startedAt?: number;
  finishedAt?: number;
  active: boolean;
  pendingApprovals?: number;
}

export interface StepRow {
  id: string;
  seq: number;
  kind: 'state' | 'plan' | 'model' | 'tool' | 'approval' | 'verification' | 'note' | 'error';
  role?: string;
  toolId?: string;
  args?: unknown;
  /** 'failed': the program ran and reported failure. 'error': the tool could not do its work. */
  status: 'pending' | 'running' | 'ok' | 'failed' | 'error' | 'denied' | 'cancelled' | 'unknown';
  sideEffect?: string;
  summary: string;
  result?: string;
  resultTruncated?: boolean;
  resultLength?: number;
  durationMs?: number;
  createdAt: number;
}

export type Category = 'read' | 'app_write' | 'workspace_write' | 'restricted_exec' | 'high_impact';

export const CATEGORY_LABEL: Record<Category, string> = {
  read: 'Read only',
  app_write: 'Creates a file in the app',
  workspace_write: 'Changes files in the workspace',
  restricted_exec: 'Runs a program',
  high_impact: 'High impact',
};

export const CATEGORY_HINT: Record<Category, string> = {
  read: 'Looks at files inside the workspace. Changes nothing.',
  app_write: "Adds a new file to CortexChat's own Files list. Nothing in your folders is changed and nothing is overwritten.",
  workspace_write: 'Creates or changes files inside the approved workspace folder.',
  restricted_exec: 'Starts a program on this computer under your account. It is not sandboxed: the program can do what you can do.',
  high_impact: 'Could reach outside the workspace, use the network, delete data or publish something. Can only be approved once, for exactly what is shown.',
};

export type Scope = 'once' | 'task' | 'workspace';

export interface ApprovalRow {
  id: string;
  taskId: string;
  toolId: string;
  args: unknown;
  category: Category;
  preview: { action: string; resource: string; command?: string[]; diff?: string; sideEffects: string };
  status: 'pending' | 'approved' | 'denied' | 'expired' | 'used';
  scope?: Scope;
  scopes: Scope[];
  createdAt: number;
  decidedAt?: number;
}

export interface GrantRow {
  id: string;
  scope: 'task' | 'workspace';
  taskId?: string;
  workspaceId?: string;
  toolId: string;
  command?: string;
  category: Category;
  createdAt: number;
}

export interface WorkspaceRow {
  id: string;
  name: string;
  rootPath: string;
  readOnly: boolean;
  allowedCommands: string[];
  projectId?: string;
  grants?: number;
}

export interface ProfileRow {
  id: string;
  name: { en: string; et: string };
  description: { en: string; et: string };
  tools: string[];
  mcp: boolean;
  budget: Budget;
  verification: { checkAfterChange: boolean; review: boolean };
}

export interface ToolRow {
  id: string;
  name: string;
  description: string;
  origin: 'builtin' | 'mcp';
  category: Category | 'per_call';
  sideEffect: string;
  platforms: string[];
  network: boolean | 'per_call';
  needsWorkspace: boolean;
}

export interface McpServerRow {
  id: string;
  name: string;
  command: string;
  args: string[];
  approved: boolean;
  enabled: boolean;
  connected: boolean;
  discovered?: { serverName?: string; serverVersion?: string; tools?: Array<{ id: string; name: string; description: string }>; resources?: number };
  lastError?: string;
}

export function formatDuration(ms: number): string {
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s} s`;
  const m = Math.floor(s / 60);
  return m < 60 ? `${m} min ${s % 60} s` : `${Math.floor(m / 60)} h ${m % 60} min`;
}

export function formatTime(ms: number): string {
  return new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}
