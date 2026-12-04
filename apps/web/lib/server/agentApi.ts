import 'server-only';
import { conversations } from '@cortexchat/db';
import { BUDGET_CEILING, PROFILE_IDS, PROFILES, clampBudget, getProfile, grantableScopes, type AgentStep, type AgentTask, type Approval, type McpServerRecord } from '@cortexchat/agent';
import { assessRequest } from '@cortexchat/core';
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { agentRecovery, getAgentStore, getMcpManager, getToolRegistry, isTaskActive, pumpAgents } from './agents';
import { getDb } from './db';
import { PublicError } from './http';
import { getProjectStore } from './memory';
import { isLocalOnly } from './privacy';

/** Shapes and rules shared by the agent API routes. Kept out of the route files so it can be tested without Next. */

export const budgetSchema = z
  .object({
    maxModelCalls: z.number().int().min(1).max(BUDGET_CEILING.maxModelCalls).optional(),
    maxToolCalls: z.number().int().min(0).max(BUDGET_CEILING.maxToolCalls).optional(),
    maxIterations: z.number().int().min(1).max(BUDGET_CEILING.maxIterations).optional(),
    maxOutputTokens: z.number().int().min(256).max(BUDGET_CEILING.maxOutputTokens).optional(),
    maxDurationMs: z.number().int().min(10_000).max(BUDGET_CEILING.maxDurationMs).optional(),
  })
  .strict();

export const createTaskSchema = z
  .object({
    objective: z.string().trim().min(3).max(8000),
    profile: z.enum(PROFILE_IDS).optional(),
    workspaceId: z.string().min(1).max(64).optional(),
    projectId: z.string().min(1).max(64).optional(),
    conversationId: z.string().min(1).max(64).optional(),
    temporary: z.boolean().optional(),
    allowCloud: z.boolean().optional(),
    budget: budgetSchema.optional(),
  })
  .strict();

export type CreateTaskInput = z.infer<typeof createTaskSchema>;

/** A task as the UI sees it. The checkpoint (the raw record given back to the model) stays on the server. */
export function presentTask(task: AgentTask) {
  const { checkpoint: _checkpoint, ...rest } = task;
  void _checkpoint;
  return { ...rest, active: isTaskActive(task.id) };
}

export function presentApproval(approval: Approval) {
  return { ...approval, scopes: grantableScopes(approval.category) };
}

const MAX_RESULT_CHARS_IN_LIST = 4000;

export function presentStep(step: AgentStep) {
  if (step.result && step.result.length > MAX_RESULT_CHARS_IN_LIST) {
    return { ...step, result: step.result.slice(0, MAX_RESULT_CHARS_IN_LIST), resultTruncated: true, resultLength: step.result.length };
  }
  return step;
}

/** Creates a task after checking everything it refers to exists. The task starts when a slot is free. */
export function createTask(input: CreateTaskInput): AgentTask {
  const store = getAgentStore();
  const profile = getProfile(input.profile ?? 'auto');
  let temporary = input.temporary ?? false;
  let projectId = input.projectId;

  if (input.conversationId) {
    const row = getDb().select().from(conversations).where(eq(conversations.id, input.conversationId)).get();
    if (!row) throw new PublicError('conversation not found', 404);
    // A task started from a temporary conversation is temporary too, whatever the request says.
    if (row.temporary) temporary = true;
    projectId ??= row.projectId ?? undefined;
  }
  if (projectId && !getProjectStore().get(projectId)) throw new PublicError('project not found', 404);

  let workspaceId = input.workspaceId;
  if (workspaceId) {
    if (!store.getWorkspace(workspaceId)) throw new PublicError('workspace not found', 404);
  } else if (projectId) {
    // A project with exactly one approved folder: that folder is the obvious one.
    const ofProject = store.listWorkspaces(projectId);
    if (ofProject.length === 1) workspaceId = ofProject[0]!.id;
  }

  if (input.allowCloud && isLocalOnly()) throw new PublicError('Local-only mode is on: an agent task cannot use a hosted model.', 409);

  const task = store.createTask({
    objective: input.objective,
    profile: profile.id,
    budget: clampBudget(profile.budget, Object.fromEntries(Object.entries(input.budget ?? {}).filter(([, v]) => v !== undefined))),
    temporary,
    allowCloud: input.allowCloud ?? false,
    ...(input.conversationId ? { conversationId: input.conversationId } : {}),
    ...(projectId ? { projectId } : {}),
    ...(workspaceId ? { workspaceId } : {}),
  });
  pumpAgents();
  return task;
}

/** What the application can tell about a request before any model is asked. Deterministic. */
export function assess(text: string) {
  const assessment = assessRequest(text);
  const suggestedProfile =
    assessment.intent === 'coding' || assessment.intent === 'repository' || assessment.intent === 'file_modification'
      ? 'coding'
      : assessment.intent === 'research'
        ? 'research'
        : assessment.intent === 'math'
          ? 'data_analyst'
          : 'auto';
  return { assessment, suggestAgent: assessment.needs.tools && assessment.complexity !== 'simple', suggestedProfile };
}

export function listProfiles() {
  return PROFILE_IDS.map((id) => {
    const p = PROFILES[id];
    return { id: p.id, name: p.name, description: p.description, tools: p.tools, mcp: p.mcp, budget: p.budget, verification: p.verification };
  });
}

export function listTools() {
  return getToolRegistry()
    .list()
    .map((t) => ({
      id: t.id,
      name: t.name,
      description: t.description.slice(0, 600),
      origin: t.origin ?? 'builtin',
      // A category decided per call is shown as such, not guessed.
      category: typeof t.category === 'function' ? 'per_call' : t.category,
      sideEffect: t.sideEffect,
      platforms: t.platforms,
      network: typeof t.network === 'function' ? 'per_call' : t.network,
      needsWorkspace: t.needsWorkspace,
    }));
}

export function presentMcpServer(server: McpServerRecord) {
  return { ...server, connected: getMcpManager().isConnected(server.id) };
}

export function recoveryNotice() {
  return agentRecovery();
}
