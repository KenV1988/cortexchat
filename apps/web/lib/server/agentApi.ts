import 'server-only';
import { conversations } from '@cortexchat/db';
import { BUDGET_CEILING, PROFILE_IDS, PROFILES, clampBudget, getProfile, grantableScopes, type AgentStep, type AgentTask, type Approval, type McpServerRecord } from '@cortexchat/agent';
import { assessRequest } from '@cortexchat/core';
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { agentRecovery, getAgentStore, getMcpManager, getToolRegistry, isTaskActive, pumpAgents } from './agents';
import { getDb } from './db';
import { mayCrossProjects, mayReadInto } from './access';
import { PublicError } from './http';
import { getProjectStore } from './memory';
import { getDocumentStore } from './knowledge';
import { isLocalOnly } from './privacy';
import { RESEARCH_LIMITS, getSearchProvider } from './research';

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
    /** 'agent' (default), or a research run: a bounded search-read-write pipeline. */
    kind: z.enum(['agent', 'research', 'deep_research']).optional(),
    /** Internet search and page retrieval are allowed for this task. Off unless the user switched it on. */
    internet: z.boolean().optional(),
    /** Knowledge collections the task may search. */
    collectionIds: z.array(z.string().min(1).max(100)).max(20).optional(),
    maxSearches: z.number().int().min(1).max(RESEARCH_LIMITS.ceiling.maxSearches).optional(),
    maxSources: z.number().int().min(1).max(RESEARCH_LIMITS.ceiling.maxSources).optional(),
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
/**
 * Creates an agent task. `origin` is set by the application only (never by a request body):
 * a task a paired device started is re-authorized against that device at every tool call.
 */
export function createTask(input: CreateTaskInput, origin?: { remoteDeviceId: string }): AgentTask {
  const store = getAgentStore();
  const profile = getProfile(input.profile ?? 'auto');
  let temporary = input.temporary ?? false;
  let projectId = input.projectId;

  if (input.conversationId) {
    const row = getDb().select().from(conversations).where(eq(conversations.id, input.conversationId)).get();
    if (!row) throw new PublicError('conversation not found', 404);
    // A task started from a temporary conversation is temporary too, whatever the request says.
    if (row.temporary) temporary = true;
    // A task belongs to its conversation's project; it cannot carry a confidential project's data out, or other data in.
    if (!mayCrossProjects(getDb(), row.projectId, projectId ?? row.projectId)) {
      throw new PublicError('This task would cross the boundary of a confidential project. Start it from a conversation inside that project.', 409);
    }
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

  const kind = input.kind ?? 'agent';
  const research = kind !== 'agent';
  // Internet access is the user's choice per task, and it does not exist in local-only / offline mode.
  if (input.internet && isLocalOnly()) throw new PublicError('Local-only / offline mode is on: internet access is switched off.', 409);
  if (research && !input.internet) throw new PublicError('Internet research needs internet access to be switched on for the task.', 400);
  if (research && !getSearchProvider()) {
    throw new PublicError('No search service is configured. Set CORTEXCHAT_SEARXNG_URL (your own SearXNG) or BRAVE_SEARCH_API_KEY in .env, then restart.', 409);
  }
  const collectionIds = [...new Set(input.collectionIds ?? [])];
  for (const id of collectionIds) {
    const collection = getDocumentStore().getCollection(id);
    if (!collection) throw new PublicError('collection not found', 404);
    if (!mayReadInto(getDb(), { kind: 'document', dataProjectId: collection.projectId, viaProjectId: projectId })) {
      throw new PublicError('A collection of a confidential project can be used only by tasks inside that project.', 409);
    }
  }
  // A project's own collections are the task's by default, as in chat.
  if (projectId) for (const c of getDocumentStore().listCollections({ projectId })) if (!collectionIds.includes(c.id)) collectionIds.push(c.id);
  const researchProfile = research ? getProfile('research') : profile;

  const task = store.createTask({
    kind,
    options: {
      ...(input.internet ? { internet: true } : {}),
      ...(collectionIds.length ? { collectionIds } : {}),
      ...(input.maxSearches ? { maxSearches: input.maxSearches } : {}),
      ...(input.maxSources ? { maxSources: input.maxSources } : {}),
      ...(origin ? { remoteDeviceId: origin.remoteDeviceId } : {}),
    },
    objective: input.objective,
    profile: researchProfile.id,
    budget: clampBudget(researchProfile.budget, Object.fromEntries(Object.entries(input.budget ?? {}).filter(([, v]) => v !== undefined))),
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
