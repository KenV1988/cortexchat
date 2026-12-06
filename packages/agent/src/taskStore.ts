import { randomUUID } from 'node:crypto';
import { and, asc, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { LOCAL_OWNER, agentApprovals, agentSteps, agentTasks, mcpServers, permissionGrants, workspaces, type Db } from '@cortexchat/db';
import type { Message } from '@cortexchat/core';
import type { Grant } from './permissions.js';
import { ACTIVE_STATES, assertTransition, isAgentTaskState, type AgentTaskState } from './state.js';
import type { ActionPreview, PermissionCategory, SideEffect, Workspace } from './types.js';

/** Limits of one task. Every one is enforced by the loop; none is unlimited. */
export interface TaskBudget {
  maxModelCalls: number;
  maxToolCalls: number;
  /** Turns of the work loop (a model call and the tool calls it asked for). */
  maxIterations: number;
  maxOutputTokens: number;
  maxDurationMs: number;
}

export interface TaskUsage {
  modelCalls: number;
  toolCalls: number;
  iterations: number;
  promptTokens: number;
  outputTokens: number;
  /** Time the task spent working (not waiting for the user), in milliseconds. */
  activeMs: number;
  invalidToolCalls: number;
  deniedToolCalls: number;
  /** Set once the task has read content from outside (web page, imported document, MCP result). Never cleared. */
  tainted?: boolean;
  /** Research: searches sent and sources retrieved so far. */
  searches?: number;
  sources?: number;
}

export const EMPTY_USAGE: TaskUsage = { modelCalls: 0, toolCalls: 0, iterations: 0, promptTokens: 0, outputTokens: 0, activeMs: 0, invalidToolCalls: 0, deniedToolCalls: 0 };

export interface PlanStep {
  title: string;
  /**
   * `untracked`: the task ended and nothing recorded whether this step was
   * carried out. A model-written plan is a guide; its steps are never marked
   * done without evidence, and they do not stay "not started" after the end.
   */
  status: 'pending' | 'active' | 'done' | 'skipped' | 'untracked';
}

export interface VerificationResult {
  check: string;
  /** 'deterministic': decided by the application from tool results. 'model': a model's opinion, supplementary. */
  kind: 'deterministic' | 'model';
  passed: boolean | null;
  evidence: string;
}

export interface TaskOutcome {
  /** What the application established from tool results. */
  filesChanged: Array<{ path: string; action: string }>;
  commands: Array<{ command: string; exitCode: number | null }>;
  commits: Array<{ hash: string; branch: string }>;
  verification: VerificationResult[];
  /** The model's own closing text. Not verified; shown as such. */
  agentSummary: string;
  /** Why the task stopped, when it did not complete. */
  blocker?: string;
  usage: TaskUsage;
}

export type TaskKind = 'agent' | 'research' | 'deep_research';

/** Switches only the user sets, when creating the task. Nothing a model writes can change them. */
export interface TaskOptions {
  /** Internet access (search and page retrieval) is allowed for this task. */
  internet?: boolean;
  /** Knowledge collections the task may search. */
  collectionIds?: string[];
  /** Research limits. */
  maxSearches?: number;
  maxSources?: number;
  /** Phase 8A: the paired device that started the task. Every tool call is then re-authorized against that device's current record. */
  remoteDeviceId?: string;
}

export interface AgentTask {
  id: string;
  conversationId?: string;
  projectId?: string;
  workspaceId?: string;
  profile: string;
  objective: string;
  state: AgentTaskState;
  resumeState?: AgentTaskState;
  priority: number;
  plan: PlanStep[];
  budget: TaskBudget;
  usage: TaskUsage;
  checkpoint: Message[];
  verification: VerificationResult[];
  outcome?: TaskOutcome;
  error?: string;
  temporary: boolean;
  allowCloud: boolean;
  model?: string;
  kind: TaskKind;
  options: TaskOptions;
  createdAt: number;
  updatedAt: number;
  startedAt?: number;
  finishedAt?: number;
}

export type StepKind = 'state' | 'plan' | 'model' | 'tool' | 'approval' | 'verification' | 'note' | 'error';
/**
 * 'ok': the tool ran and reported success. 'failed': the tool ran and the program it started reported failure
 * (non-zero exit code or timeout). 'error': the tool itself could not do its work. 'cancelled': stopped by the user.
 */
export type StepStatus = 'pending' | 'running' | 'ok' | 'failed' | 'error' | 'denied' | 'cancelled' | 'unknown';

export interface AgentStep {
  id: string;
  taskId: string;
  seq: number;
  kind: StepKind;
  role?: string;
  toolId?: string;
  args?: unknown;
  argsHash?: string;
  status: StepStatus;
  sideEffect?: SideEffect;
  summary: string;
  result?: string;
  durationMs?: number;
  createdAt: number;
  finishedAt?: number;
}

export interface Approval {
  id: string;
  taskId: string;
  stepId?: string;
  toolId: string;
  args: unknown;
  argsHash: string;
  category: PermissionCategory;
  preview: ActionPreview;
  status: 'pending' | 'approved' | 'denied' | 'expired' | 'used';
  scope?: 'once' | 'task' | 'workspace';
  createdAt: number;
  decidedAt?: number;
}

const MAX_STEP_RESULT_CHARS = 40_000;

function parse<T>(text: string | null | undefined, fallback: T): T {
  if (!text) return fallback;
  try {
    return JSON.parse(text) as T;
  } catch {
    return fallback;
  }
}

type TaskRow = typeof agentTasks.$inferSelect;
type StepRow = typeof agentSteps.$inferSelect;
type ApprovalRow = typeof agentApprovals.$inferSelect;
type WorkspaceRow = typeof workspaces.$inferSelect;

function toTask(row: TaskRow): AgentTask {
  return {
    id: row.id,
    ...(row.conversationId ? { conversationId: row.conversationId } : {}),
    ...(row.projectId ? { projectId: row.projectId } : {}),
    ...(row.workspaceId ? { workspaceId: row.workspaceId } : {}),
    profile: row.profile,
    objective: row.objective,
    state: isAgentTaskState(row.state) ? row.state : 'FAILED',
    ...(isAgentTaskState(row.resumeState) ? { resumeState: row.resumeState } : {}),
    priority: row.priority,
    plan: parse<PlanStep[]>(row.plan, []),
    budget: parse<TaskBudget>(row.budget, { maxModelCalls: 0, maxToolCalls: 0, maxIterations: 0, maxOutputTokens: 0, maxDurationMs: 0 }),
    usage: { ...EMPTY_USAGE, ...parse<Partial<TaskUsage>>(row.usage, {}) },
    checkpoint: parse<Message[]>(row.checkpoint, []),
    verification: parse<VerificationResult[]>(row.verification, []),
    ...(row.outcome ? { outcome: parse<TaskOutcome | undefined>(row.outcome, undefined) as TaskOutcome } : {}),
    ...(row.error ? { error: row.error } : {}),
    temporary: row.temporary,
    allowCloud: row.allowCloud,
    kind: (row.kind as TaskKind) ?? 'agent',
    options: parse<TaskOptions>(row.options, {}),
    ...(row.model ? { model: row.model } : {}),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    ...(row.startedAt ? { startedAt: row.startedAt } : {}),
    ...(row.finishedAt ? { finishedAt: row.finishedAt } : {}),
  };
}

function toStep(row: StepRow): AgentStep {
  return {
    id: row.id,
    taskId: row.taskId,
    seq: row.seq,
    kind: row.kind as StepKind,
    ...(row.role ? { role: row.role } : {}),
    ...(row.toolId ? { toolId: row.toolId } : {}),
    ...(row.args ? { args: parse<unknown>(row.args, undefined) } : {}),
    ...(row.argsHash ? { argsHash: row.argsHash } : {}),
    status: row.status as StepStatus,
    ...(row.sideEffect ? { sideEffect: row.sideEffect as SideEffect } : {}),
    summary: row.summary,
    ...(row.result !== null ? { result: row.result } : {}),
    ...(row.durationMs !== null ? { durationMs: row.durationMs } : {}),
    createdAt: row.createdAt,
    ...(row.finishedAt ? { finishedAt: row.finishedAt } : {}),
  };
}

function toApproval(row: ApprovalRow): Approval {
  return {
    id: row.id,
    taskId: row.taskId,
    ...(row.stepId ? { stepId: row.stepId } : {}),
    toolId: row.toolId,
    args: parse<unknown>(row.args, {}),
    argsHash: row.argsHash,
    category: row.category as PermissionCategory,
    preview: parse<ActionPreview>(row.preview, { action: row.toolId, resource: '', sideEffects: '' }),
    status: row.status as Approval['status'],
    ...(row.scope ? { scope: row.scope as NonNullable<Approval['scope']> } : {}),
    createdAt: row.createdAt,
    ...(row.decidedAt ? { decidedAt: row.decidedAt } : {}),
  };
}

export function toWorkspace(row: WorkspaceRow): Workspace {
  return { id: row.id, name: row.name, rootPath: row.rootPath, readOnly: row.readOnly, allowedCommands: parse<string[]>(row.allowedCommands, []), ...(row.projectId ? { projectId: row.projectId } : {}) };
}

export interface NewTask {
  objective: string;
  profile: string;
  budget: TaskBudget;
  conversationId?: string;
  projectId?: string;
  workspaceId?: string;
  priority?: number;
  temporary?: boolean;
  allowCloud?: boolean;
  kind?: TaskKind;
  options?: TaskOptions;
}

/** Durable state of agent tasks, their steps, approvals, grants and workspaces. Every method is synchronous SQLite. */
export class AgentStore {
  constructor(
    private readonly db: Db,
    private readonly ownerId: string = LOCAL_OWNER,
    private readonly now: () => number = Date.now,
  ) {}

  // ---- Workspaces ----

  createWorkspace(input: { name: string; rootPath: string; projectId?: string; readOnly?: boolean }): Workspace {
    const id = randomUUID();
    const t = this.now();
    this.db.insert(workspaces).values({ id, ownerId: this.ownerId, name: input.name, rootPath: input.rootPath, projectId: input.projectId ?? null, readOnly: input.readOnly ?? false, createdAt: t, updatedAt: t }).run();
    return this.getWorkspace(id)!;
  }

  getWorkspace(id: string): Workspace | undefined {
    const row = this.db.select().from(workspaces).where(and(eq(workspaces.id, id), eq(workspaces.ownerId, this.ownerId))).get();
    return row ? toWorkspace(row) : undefined;
  }

  listWorkspaces(projectId?: string): Workspace[] {
    const where = projectId ? and(eq(workspaces.ownerId, this.ownerId), eq(workspaces.projectId, projectId)) : eq(workspaces.ownerId, this.ownerId);
    return this.db.select().from(workspaces).where(where).orderBy(asc(workspaces.name)).all().map(toWorkspace);
  }

  updateWorkspace(id: string, patch: { name?: string; projectId?: string | null; readOnly?: boolean; allowedCommands?: string[] }): Workspace | undefined {
    const set: Partial<typeof workspaces.$inferInsert> = { updatedAt: this.now() };
    if (patch.name !== undefined) set.name = patch.name;
    if (patch.projectId !== undefined) set.projectId = patch.projectId;
    if (patch.readOnly !== undefined) set.readOnly = patch.readOnly;
    if (patch.allowedCommands !== undefined) set.allowedCommands = JSON.stringify([...new Set(patch.allowedCommands)]);
    this.db.update(workspaces).set(set).where(and(eq(workspaces.id, id), eq(workspaces.ownerId, this.ownerId))).run();
    return this.getWorkspace(id);
  }

  /** Removes the approval, never the folder. Its grants go with it; tasks keep their history but lose the workspace. */
  deleteWorkspace(id: string): boolean {
    return this.db.delete(workspaces).where(and(eq(workspaces.id, id), eq(workspaces.ownerId, this.ownerId))).run().changes > 0;
  }

  // ---- Tasks ----

  createTask(input: NewTask): AgentTask {
    const id = randomUUID();
    const t = this.now();
    this.db
      .insert(agentTasks)
      .values({
        id,
        ownerId: this.ownerId,
        objective: input.objective,
        profile: input.profile,
        budget: JSON.stringify(input.budget),
        usage: JSON.stringify(EMPTY_USAGE),
        conversationId: input.conversationId ?? null,
        projectId: input.projectId ?? null,
        workspaceId: input.workspaceId ?? null,
        priority: input.priority ?? 0,
        temporary: input.temporary ?? false,
        allowCloud: input.allowCloud ?? false,
        kind: input.kind ?? 'agent',
        options: JSON.stringify(input.options ?? {}),
        createdAt: t,
        updatedAt: t,
      })
      .run();
    this.addStep(id, { kind: 'state', summary: 'Task created', status: 'ok' });
    return this.getTask(id)!;
  }

  getTask(id: string): AgentTask | undefined {
    const row = this.db.select().from(agentTasks).where(and(eq(agentTasks.id, id), eq(agentTasks.ownerId, this.ownerId))).get();
    return row ? toTask(row) : undefined;
  }

  listTasks(filter: { states?: AgentTaskState[]; projectId?: string; conversationId?: string; limit?: number } = {}): AgentTask[] {
    const conditions = [eq(agentTasks.ownerId, this.ownerId)];
    if (filter.states?.length) conditions.push(inArray(agentTasks.state, filter.states));
    if (filter.projectId) conditions.push(eq(agentTasks.projectId, filter.projectId));
    if (filter.conversationId) conditions.push(eq(agentTasks.conversationId, filter.conversationId));
    return this.db
      .select()
      .from(agentTasks)
      .where(and(...conditions))
      .orderBy(desc(agentTasks.updatedAt))
      .limit(filter.limit ?? 100)
      .all()
      .map(toTask);
  }

  /** The next task waiting to start: highest priority, then oldest. */
  nextQueued(): AgentTask | undefined {
    const row = this.db
      .select()
      .from(agentTasks)
      .where(and(eq(agentTasks.ownerId, this.ownerId), eq(agentTasks.state, 'CREATED')))
      .orderBy(desc(agentTasks.priority), asc(agentTasks.createdAt))
      .limit(1)
      .get();
    return row ? toTask(row) : undefined;
  }

  /** Moves a task along a legal edge and records it in the timeline. Throws on an illegal edge. */
  transition(id: string, to: AgentTaskState, detail: { note?: string; error?: string; resumeState?: AgentTaskState } = {}): AgentTask {
    const task = this.getTask(id);
    if (!task) throw new Error(`agent task ${id} not found`);
    if (task.state === to) return task;
    assertTransition(task.state, to);
    const t = this.now();
    const final = to === 'COMPLETED' || to === 'FAILED' || to === 'CANCELLED';
    this.db
      .update(agentTasks)
      .set({
        state: to,
        updatedAt: t,
        resumeState: detail.resumeState ?? (to === 'PAUSED' || to === 'WAITING_FOR_PERMISSION' || to === 'INTERRUPTED' ? (task.state === 'PAUSED' || task.state === 'INTERRUPTED' ? (task.resumeState ?? 'RUNNING') : task.state === 'WAITING_FOR_PERMISSION' ? 'RUNNING' : task.state) : null),
        ...(task.startedAt === undefined && to !== 'CANCELLED' && to !== 'FAILED' ? { startedAt: t } : {}),
        ...(final ? { finishedAt: t } : {}),
        ...(detail.error !== undefined ? { error: detail.error.slice(0, 2000) } : to === 'CREATED' ? { error: null, finishedAt: null } : {}),
        ...(final && task.plan.some((p) => p.status === 'pending' || p.status === 'active')
          ? { plan: JSON.stringify(task.plan.map((p) => (p.status === 'pending' || p.status === 'active' ? { ...p, status: 'untracked' as const } : p))) }
          : {}),
      })
      .where(eq(agentTasks.id, id))
      .run();
    this.addStep(id, { kind: 'state', summary: `${task.state} → ${to}${detail.note ? `: ${detail.note}` : ''}`, status: to === 'FAILED' ? 'error' : 'ok', ...(detail.error ? { result: detail.error.slice(0, 2000) } : {}) });
    return this.getTask(id)!;
  }

  saveProgress(id: string, patch: { plan?: PlanStep[]; usage?: TaskUsage; checkpoint?: Message[]; verification?: VerificationResult[]; outcome?: TaskOutcome; model?: string }): void {
    const set: Partial<typeof agentTasks.$inferInsert> = { updatedAt: this.now() };
    if (patch.plan) set.plan = JSON.stringify(patch.plan);
    if (patch.usage) set.usage = JSON.stringify(patch.usage);
    if (patch.checkpoint) set.checkpoint = JSON.stringify(patch.checkpoint);
    if (patch.verification) set.verification = JSON.stringify(patch.verification);
    if (patch.outcome) set.outcome = JSON.stringify(patch.outcome);
    if (patch.model) set.model = patch.model;
    this.db.update(agentTasks).set(set).where(eq(agentTasks.id, id)).run();
  }

  /** An explicit retry by the user: the task starts over with a fresh budget. Its earlier steps stay in the timeline. */
  resetForRetry(id: string): AgentTask {
    const task = this.transition(id, 'CREATED', { note: 'retry requested by the user' });
    this.db
      .update(agentTasks)
      .set({ plan: '[]', usage: JSON.stringify(EMPTY_USAGE), checkpoint: '[]', verification: '[]', outcome: null, resumeState: null, startedAt: null, updatedAt: this.now() })
      .where(eq(agentTasks.id, task.id))
      .run();
    return this.getTask(id)!;
  }

  deleteTask(id: string): boolean {
    return this.db.delete(agentTasks).where(and(eq(agentTasks.id, id), eq(agentTasks.ownerId, this.ownerId))).run().changes > 0;
  }

  /**
   * Called once when the application starts. Whatever was being worked on
   * when the process stopped is marked INTERRUPTED — never COMPLETED, never
   * resumed by itself — and a tool call that had started without a recorded
   * result is marked `unknown`, so it is never run again without the user.
   */
  recoverAfterRestart(): { interrupted: string[]; unknownCalls: number } {
    const rows = this.db.select().from(agentTasks).where(and(eq(agentTasks.ownerId, this.ownerId), inArray(agentTasks.state, [...ACTIVE_STATES]))).all();
    let unknownCalls = 0;
    for (const row of rows) {
      const running = this.db.select().from(agentSteps).where(and(eq(agentSteps.taskId, row.id), eq(agentSteps.status, 'running'))).all();
      for (const step of running) {
        this.db
          .update(agentSteps)
          .set({ status: 'unknown', finishedAt: this.now(), result: 'The application stopped while this was running. Whether it finished is not known. It will not be run again automatically.' })
          .where(eq(agentSteps.id, step.id))
          .run();
        unknownCalls++;
      }
      this.transition(row.id, 'INTERRUPTED', { note: 'the application was restarted while this task was running' });
    }
    return { interrupted: rows.map((r) => r.id), unknownCalls };
  }

  // ---- Steps ----

  addStep(taskId: string, step: { kind: StepKind; summary: string; status?: StepStatus; role?: string; toolId?: string; args?: unknown; argsHash?: string; sideEffect?: SideEffect; result?: string; durationMs?: number }): AgentStep {
    const id = randomUUID();
    const t = this.now();
    const status = step.status ?? 'ok';
    this.db.transaction((tx) => {
      const next = tx.select({ n: sql<number>`coalesce(max(${agentSteps.seq}), 0) + 1` }).from(agentSteps).where(eq(agentSteps.taskId, taskId)).get()?.n ?? 1;
      tx.insert(agentSteps)
        .values({
          id,
          taskId,
          seq: next,
          kind: step.kind,
          role: step.role ?? null,
          toolId: step.toolId ?? null,
          args: step.args === undefined ? null : JSON.stringify(step.args).slice(0, MAX_STEP_RESULT_CHARS),
          argsHash: step.argsHash ?? null,
          status,
          sideEffect: step.sideEffect ?? null,
          summary: step.summary.slice(0, 500),
          result: step.result === undefined ? null : step.result.slice(0, MAX_STEP_RESULT_CHARS),
          durationMs: step.durationMs ?? null,
          createdAt: t,
          finishedAt: status === 'running' || status === 'pending' ? null : t,
        })
        .run();
    });
    return this.getStep(id)!;
  }

  finishStep(id: string, patch: { status: StepStatus; result?: string; durationMs?: number; summary?: string }): void {
    this.db
      .update(agentSteps)
      .set({ status: patch.status, finishedAt: this.now(), ...(patch.result !== undefined ? { result: patch.result.slice(0, MAX_STEP_RESULT_CHARS) } : {}), ...(patch.durationMs !== undefined ? { durationMs: patch.durationMs } : {}), ...(patch.summary !== undefined ? { summary: patch.summary.slice(0, 500) } : {}) })
      .where(eq(agentSteps.id, id))
      .run();
  }

  getStep(id: string): AgentStep | undefined {
    const row = this.db.select().from(agentSteps).where(eq(agentSteps.id, id)).get();
    return row ? toStep(row) : undefined;
  }

  listSteps(taskId: string, afterSeq = 0): AgentStep[] {
    return this.db.select().from(agentSteps).where(and(eq(agentSteps.taskId, taskId), sql`${agentSteps.seq} > ${afterSeq}`)).orderBy(asc(agentSteps.seq)).all().map(toStep);
  }

  // ---- Approvals ----

  createApproval(input: { taskId: string; stepId?: string; toolId: string; args: unknown; argsHash: string; category: PermissionCategory; preview: ActionPreview }): Approval {
    const id = randomUUID();
    this.db
      .insert(agentApprovals)
      .values({ id, ownerId: this.ownerId, taskId: input.taskId, stepId: input.stepId ?? null, toolId: input.toolId, args: JSON.stringify(input.args), argsHash: input.argsHash, category: input.category, preview: JSON.stringify(input.preview), createdAt: this.now() })
      .run();
    return this.getApproval(id)!;
  }

  getApproval(id: string): Approval | undefined {
    const row = this.db.select().from(agentApprovals).where(and(eq(agentApprovals.id, id), eq(agentApprovals.ownerId, this.ownerId))).get();
    return row ? toApproval(row) : undefined;
  }

  listApprovals(filter: { taskId?: string; status?: Approval['status'] } = {}): Approval[] {
    const conditions = [eq(agentApprovals.ownerId, this.ownerId)];
    if (filter.taskId) conditions.push(eq(agentApprovals.taskId, filter.taskId));
    if (filter.status) conditions.push(eq(agentApprovals.status, filter.status));
    return this.db.select().from(agentApprovals).where(and(...conditions)).orderBy(desc(agentApprovals.createdAt)).limit(200).all().map(toApproval);
  }

  /** Records the user's answer. Only a pending request can be answered, and only once. */
  decideApproval(id: string, decision: 'approved' | 'denied', scope?: 'once' | 'task' | 'workspace'): Approval | undefined {
    const changed = this.db
      .update(agentApprovals)
      .set({ status: decision, scope: decision === 'approved' ? (scope ?? 'once') : null, decidedAt: this.now() })
      .where(and(eq(agentApprovals.id, id), eq(agentApprovals.ownerId, this.ownerId), eq(agentApprovals.status, 'pending')))
      .run().changes;
    return changed > 0 ? this.getApproval(id) : undefined;
  }

  /** Hashes of operations approved for this task and not yet carried out. */
  approvedOnce(taskId: string): Set<string> {
    return new Set(this.db.select({ h: agentApprovals.argsHash }).from(agentApprovals).where(and(eq(agentApprovals.taskId, taskId), eq(agentApprovals.status, 'approved'))).all().map((r) => r.h));
  }

  /** An approval is spent by the one operation it was given for. */
  consumeApproval(taskId: string, argsHash: string): void {
    this.db.update(agentApprovals).set({ status: 'used' }).where(and(eq(agentApprovals.taskId, taskId), eq(agentApprovals.argsHash, argsHash), eq(agentApprovals.status, 'approved'))).run();
  }

  /** Requests nobody answered become void when their task ends. */
  expireApprovals(taskId: string): void {
    this.db.update(agentApprovals).set({ status: 'expired', decidedAt: this.now() }).where(and(eq(agentApprovals.taskId, taskId), inArray(agentApprovals.status, ['pending', 'approved']))).run();
  }

  // ---- Grants ----

  addGrant(input: { scope: 'task' | 'workspace'; taskId?: string; workspaceId?: string; toolId: string; command?: string; category: PermissionCategory }): Grant {
    if (input.category === 'high_impact') throw new Error('a standing permission cannot cover a high-impact action');
    const id = randomUUID();
    this.db
      .insert(permissionGrants)
      .values({ id, ownerId: this.ownerId, scope: input.scope, taskId: input.scope === 'task' ? (input.taskId ?? null) : null, workspaceId: input.scope === 'workspace' ? (input.workspaceId ?? null) : null, toolId: input.toolId, command: input.command ?? null, category: input.category, createdAt: this.now() })
      .run();
    return this.listGrants().find((g) => g.id === id)!;
  }

  /** Unrevoked grants, optionally only those that can apply to one task in one workspace. */
  listGrants(filter: { taskId?: string; workspaceId?: string } = {}): Grant[] {
    const rows = this.db.select().from(permissionGrants).where(and(eq(permissionGrants.ownerId, this.ownerId), isNull(permissionGrants.revokedAt))).orderBy(desc(permissionGrants.createdAt)).all();
    return rows
      .filter((r) => (filter.taskId === undefined && filter.workspaceId === undefined ? true : (r.scope === 'task' && r.taskId === filter.taskId) || (r.scope === 'workspace' && r.workspaceId !== null && r.workspaceId === filter.workspaceId)))
      .map((r) => ({ id: r.id, scope: r.scope as 'task' | 'workspace', ...(r.taskId ? { taskId: r.taskId } : {}), ...(r.workspaceId ? { workspaceId: r.workspaceId } : {}), toolId: r.toolId, ...(r.command ? { command: r.command } : {}), category: r.category as PermissionCategory }));
  }

  revokeGrant(id: string): boolean {
    return this.db.update(permissionGrants).set({ revokedAt: this.now() }).where(and(eq(permissionGrants.id, id), eq(permissionGrants.ownerId, this.ownerId), isNull(permissionGrants.revokedAt))).run().changes > 0;
  }

  // ---- MCP servers ----

  listMcpServers(): McpServerRecord[] {
    return this.db.select().from(mcpServers).where(eq(mcpServers.ownerId, this.ownerId)).orderBy(asc(mcpServers.name)).all().map(toMcpServer);
  }

  getMcpServer(id: string): McpServerRecord | undefined {
    const row = this.db.select().from(mcpServers).where(and(eq(mcpServers.id, id), eq(mcpServers.ownerId, this.ownerId))).get();
    return row ? toMcpServer(row) : undefined;
  }

  /** Registers a server. It is not approved and is never started until the user approves it. */
  createMcpServer(input: { name: string; command: string; args: string[] }): McpServerRecord {
    const id = randomUUID();
    const t = this.now();
    this.db.insert(mcpServers).values({ id, ownerId: this.ownerId, name: input.name, command: input.command, args: JSON.stringify(input.args), approved: false, enabled: true, createdAt: t, updatedAt: t }).run();
    return this.getMcpServer(id)!;
  }

  updateMcpServer(id: string, patch: { approved?: boolean; enabled?: boolean; discovered?: unknown; lastError?: string | null }): McpServerRecord | undefined {
    const set: Partial<typeof mcpServers.$inferInsert> = { updatedAt: this.now() };
    if (patch.approved !== undefined) set.approved = patch.approved;
    if (patch.enabled !== undefined) set.enabled = patch.enabled;
    if (patch.discovered !== undefined) set.discovered = JSON.stringify(patch.discovered);
    if (patch.lastError !== undefined) set.lastError = patch.lastError === null ? null : patch.lastError.slice(0, 500);
    this.db.update(mcpServers).set(set).where(and(eq(mcpServers.id, id), eq(mcpServers.ownerId, this.ownerId))).run();
    return this.getMcpServer(id);
  }

  deleteMcpServer(id: string): boolean {
    return this.db.delete(mcpServers).where(and(eq(mcpServers.id, id), eq(mcpServers.ownerId, this.ownerId))).run().changes > 0;
  }
}

export interface McpServerRecord {
  id: string;
  name: string;
  transport: 'stdio';
  command: string;
  args: string[];
  approved: boolean;
  enabled: boolean;
  /** What the server reported at its last successful start. Untrusted text. */
  discovered?: unknown;
  lastError?: string;
  createdAt: number;
  updatedAt: number;
}

function toMcpServer(row: typeof mcpServers.$inferSelect): McpServerRecord {
  return {
    id: row.id,
    name: row.name,
    transport: 'stdio',
    command: row.command,
    args: parse<string[]>(row.args, []),
    approved: row.approved,
    enabled: row.enabled,
    ...(row.discovered ? { discovered: parse<unknown>(row.discovered, undefined) } : {}),
    ...(row.lastError ? { lastError: row.lastError } : {}),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}
