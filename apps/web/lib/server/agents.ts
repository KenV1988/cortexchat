import 'server-only';
import path from 'node:path';
import { analyzeRecallIntent, type Message, type ModelInfo, type ToolCall } from '@cortexchat/core';
import {
  AgentRunner,
  AgentStore,
  ExecutionRouter,
  McpManager,
  PAUSE_REASON,
  answerApproval,
  createBuiltinRegistry,
  getProfile,
  type AgentProfile,
  type AgentTask,
  type McpServerRecord,
  type ModelReply,
  type ModelRequest,
  type ResolvedModel,
  type TaskOutcome,
  type ToolRegistry,
} from '@cortexchat/agent';
import { estimateMessagesTokens } from '@cortexchat/core';
import { renderMemoryLine } from '@cortexchat/memory';
import { registerApplicationTools } from './appTools';
import { getDb } from './db';
import { getMemoryIngestor, getMemoryRetriever, getMemoryStore, getProjectStore } from './memory';
import { taskMemoryState } from './memoryTurn';
import { isLocalOnly } from './privacy';
import { processState } from './processState';
import { getProviderFor } from './providers';
import { checkOutbound, forgetPrivate, notePrivate, runResearch } from './research';
import { remoteOperationGuard } from './remote/guard';
import { getHardware, getLimits, getRegistry, getScheduler, getSettings, onPrivacyChange, prepareCall, recordModelFailure } from './runtime';

/**
 * Wires the agent package into the application: which model a task runs on,
 * how its calls are scheduled, what memory it is given, and the queue that
 * runs tasks. Policy lives in packages/agent; this file only connects it to
 * the singletons of this process.
 */

/** One model call may take this long before it is abandoned. */
const MODEL_CALL_TIMEOUT_MS = 5 * 60_000;
/** Tasks worked on at the same time. Their model calls still go through the inference scheduler one by one. */
const MAX_ACTIVE_TASKS = 1;
const MEMORY_TOKENS_FOR_TASK = 500;

interface AgentState {
  store?: AgentStore;
  registry?: ToolRegistry;
  mcp?: McpManager;
  runner?: AgentRunner;
  /** Tasks being worked on right now, with the handle that pauses or cancels them. */
  controllers: Map<string, AbortController>;
  /** Tasks the user resumed or answered, waiting for a free slot. */
  ready: string[];
  recovery?: { interrupted: string[]; unknownCalls: number };
  mcpStarted: boolean;
  exec?: ExecutionRouter;
  /** Local-only as last seen, to notice the moment it is switched on. */
  wasOffline?: boolean;
}

const state = processState<AgentState>('agents', () => ({ controllers: new Map(), ready: [], mcpStarted: false }));

export function getAgentStore(): AgentStore {
  if (!state.store) {
    state.store = new AgentStore(getDb());
    // Whatever was running when the process last stopped is marked interrupted — once, before anything else uses the store.
    state.recovery = state.store.recoverAfterRestart();
  }
  return state.store;
}

/** What the startup recovery found, for the UI. */
export function agentRecovery(): { interrupted: string[]; unknownCalls: number } {
  getAgentStore();
  return state.recovery ?? { interrupted: [], unknownCalls: 0 };
}

export function getToolRegistry(): ToolRegistry {
  if (!state.registry) {
    state.registry = createBuiltinRegistry();
    // Internet, knowledge, data and file-generation tools of the application itself.
    registerApplicationTools(state.registry);
  }
  return state.registry;
}

/**
 * How programs are started for agent tasks. Probed once at start: whether
 * this computer can start a program with its network cut off decides what
 * offline mode allows (see `decide` in packages/agent).
 */
export function getExecutionRouter(): ExecutionRouter {
  // The policy is read at every call, so a change in Settings applies to the next program an agent starts.
  return (state.exec ??= new ExecutionRouter(undefined, undefined, { policy: () => getSettings().agents.isolationPolicy }));
}

export function getMcpManager(): McpManager {
  return (state.mcp ??= new McpManager(getToolRegistry()));
}

/** Directories no workspace may contain or be inside: the application's own data. */
export function protectedDirectories(): string[] {
  return [path.dirname(path.resolve(process.env.DATABASE_PATH ?? './data/cortexchat.sqlite'))];
}

// ---------------------------------------------------------------------------
// Model
// ---------------------------------------------------------------------------

const PREFERRED_CAPABILITY: Record<AgentProfile['modelPreference'], string> = { coding: 'programming', reasoning: 'complex_reasoning', general: 'simple_question' };

/**
 * The model a task runs on. Local models only, unless the task was created
 * with "allow a hosted model" and local-only mode is off: an agent sends
 * file contents and command output to its model, so a hosted model is never
 * chosen silently.
 */
export async function pickAgentModel(task: Pick<AgentTask, 'allowCloud'>, profile: AgentProfile): Promise<ModelInfo | undefined> {
  const registry = await getRegistry();
  const usable = registry.entries.filter((e) => e.available && e.health.healthy && e.fit?.fit !== 'no' && !e.disabled && !e.model.features?.includes('embedding'));
  const wanted = PREFERRED_CAPABILITY[profile.modelPreference];
  const score = (e: (typeof usable)[number]) =>
    (e.model.features?.includes('tools') ? 1000 : 0) + (e.model.capabilities.includes(wanted as never) ? 100 : 0) + (e.loaded ? 10 : 0) + Math.min(e.model.parametersB ?? 1, 9);
  const best = (list: typeof usable) => [...list].sort((a, b) => score(b) - score(a))[0]?.model;
  const local = best(usable.filter((e) => !e.hosted));
  if (local) return local;
  if (!task.allowCloud || isLocalOnly()) return undefined;
  return best(usable.filter((e) => e.hosted));
}

export async function resolveModel(task: AgentTask, profile: AgentProfile): Promise<ResolvedModel | undefined> {
  const model = await pickAgentModel(task, profile);
  if (!model) return undefined;
  const adapter = getProviderFor(model);
  // The window is decided once per run, so the runtime is not made to reload the model with a different one between steps.
  const first = await prepareCall(model, 8192);
  const contextWindow = first.contextWindow;
  const nativeTools = Boolean(model.features?.includes('tools')) && adapter.supports?.tools === true;
  const limits = getLimits(await getHardware());

  return {
    id: model.id,
    contextWindow,
    nativeTools,
    async call(request: ModelRequest): Promise<ModelReply> {
      // A hosted model is re-checked at every call: local-only mode may have been switched on meanwhile.
      if (!model.local && isLocalOnly()) throw new Error('local-only mode is on: the hosted model chosen for this task may no longer be used');
      const needed = estimateMessagesTokens(request.messages) + request.maxTokens;
      const prepared = await prepareCall(model, needed, contextWindow);
      return getScheduler().run(
        'agent',
        async (slotSignal) => {
          const signal = AbortSignal.any([slotSignal, request.signal, AbortSignal.timeout(MODEL_CALL_TIMEOUT_MS)]);
          let text = '';
          let toolCalls: ToolCall[] = [];
          let usage: { promptTokens: number; completionTokens: number } | undefined;
          let finished = false;
          try {
            const stream = adapter.chat({
              model: model.id,
              messages: request.messages as Message[],
              options: {
                maxTokens: request.maxTokens,
                contextWindow: prepared.contextWindow,
                temperature: 0.2,
                signal,
                ...(request.tools?.length ? { tools: request.tools } : {}),
                ...(request.format ? { format: request.format } : {}),
                ...(prepared.threads ? { threads: prepared.threads } : model.local && limits.maxThreads ? { threads: limits.maxThreads } : {}),
                ...(prepared.keepAliveSeconds !== undefined ? { keepAliveSeconds: prepared.keepAliveSeconds } : {}),
                // Agent steps are short decisions; a reasoning phase would only make them slower.
                ...(model.features?.includes('thinking') ? { think: false } : {}),
              },
            });
            for await (const chunk of stream) {
              text += chunk.delta;
              if (chunk.toolCalls?.length) toolCalls = [...toolCalls, ...chunk.toolCalls];
              if (chunk.usage) usage = chunk.usage;
              if (chunk.done) finished = true;
            }
          } catch (error) {
            if (!signal.aborted) recordModelFailure(model, error);
            throw error;
          }
          if (!finished) throw new Error('the model stream ended before the reply was complete');
          return { text, toolCalls, ...(usage ? { promptTokens: usage.promptTokens, outputTokens: usage.completionTokens } : {}) };
        },
        { modelKey: `${model.provider}:${model.id}`, label: `agent ${request.role}` },
      );
    },
  };
}

// ---------------------------------------------------------------------------
// Memory
// ---------------------------------------------------------------------------

/** Stored memory supplied to a task. Empty when the task's privacy state does not allow reading memory. */
async function memoryContext(task: AgentTask, profile: AgentProfile): Promise<string> {
  const memory = taskMemoryState(getDb(), task, getSettings().memory);
  if (!memory.canRecall) return '';
  const now = Date.now();
  const projectId = task.projectId ?? memory.projectId;
  const result = getMemoryRetriever().recall({
    text: task.objective,
    intent: analyzeRecallIntent(task.objective, { now }),
    now,
    tokenBudget: MEMORY_TOKENS_FOR_TASK,
    ...(projectId ? { projectId } : {}),
    isolated: memory.isolated,
    // Sensitive memories are withheld whenever the task may reach a hosted model.
    hosted: task.allowCloud && !isLocalOnly(),
  });
  const kinds = new Set(profile.memoryKinds);
  const lines = [...result.standing, ...result.memories].filter((m) => kinds.has(m.record.kind)).map(renderMemoryLine);
  return lines.join('\n');
}

function projectInstructions(task: AgentTask): string {
  return task.projectId ? (getProjectStore().get(task.projectId)?.instructions ?? '') : '';
}

/**
 * Saves what a finished task verifiably did. Only facts the application
 * established from tool results go in — never the model's own summary, never
 * raw command output — and through the same ingestion gate as every other
 * memory (secrets, forgotten information and instruction-like text are
 * refused there).
 */
async function rememberOutcome(task: AgentTask, outcome: TaskOutcome): Promise<void> {
  const memory = taskMemoryState(getDb(), task, getSettings().memory);
  if (!memory.canStore) return;
  if (outcome.filesChanged.length === 0 && outcome.commits.length === 0) return;
  const store = getAgentStore();
  const checks = outcome.verification.filter((v) => v.kind === 'deterministic');
  const parts = [
    `Agent task finished on ${new Date().toISOString().slice(0, 10)}: ${task.objective.replace(/\s+/g, ' ').slice(0, 160)}.`,
    `Files changed: ${outcome.filesChanged.slice(0, 12).map((f) => `${f.path} (${f.action})`).join(', ')}.`,
    ...(outcome.commands.length ? [`Last command: ${outcome.commands[outcome.commands.length - 1]!.command} → exit code ${outcome.commands[outcome.commands.length - 1]!.exitCode ?? 'none'}.`] : []),
    ...(outcome.commits.length ? [`Committed locally as ${outcome.commits.map((c) => `${c.hash.slice(0, 10)}${c.branch ? ` on ${c.branch}` : ''}`).join(', ')}.`] : []),
    checks.length ? `Checks by the application: ${checks.map((v) => `${v.check} — ${v.passed === true ? 'passed' : v.passed === false ? 'failed' : 'not verified'}`).join('; ')}.` : 'Not verified by any check.',
  ];
  const projectId = task.projectId ?? memory.projectId;
  const result = getMemoryIngestor().ingest(
    {
      kind: 'task',
      content: parts.join(' ').slice(0, 1900),
      provenance: 'tool_verified',
      createdBy: 'system',
      taskState: 'done',
      longevity: 'long',
      ...(projectId ? { projectId } : {}),
      ...(task.conversationId ? { conversationId: task.conversationId } : {}),
    },
    { sensitive: getSettings().memory.sensitive },
  );
  store.addStep(task.id, {
    kind: 'note',
    summary: result.status === 'stored' ? 'Verified progress saved to memory' : result.status === 'duplicate' ? 'Progress was already in memory' : `Progress not saved to memory (${result.reason})`,
    ...(result.status === 'stored' ? { result: result.record.content } : {}),
  });
  if (result.status === 'stored') {
    const { enqueueEmbedding } = await import('./jobs');
    enqueueEmbedding();
  }
}

// ---------------------------------------------------------------------------
// Runner and queue
// ---------------------------------------------------------------------------

export function getAgentRunner(): AgentRunner {
  return (state.runner ??= new AgentRunner({
    store: getAgentStore(),
    registry: getToolRegistry(),
    resolveModel,
    offline: () => isLocalOnly(),
    exec: getExecutionRouter(),
    // Text about to leave the computer is checked against what the task read from private data.
    outbound: (task, text) => checkOutbound(task, text),
    notePrivate: (task, toolId, text) => notePrivate(task, toolId, text),
    memoryContext,
    projectInstructions,
    onCompleted: rememberOutcome,
    // Text the user asked to forget does not come back through a resumed task's own record.
    suppressed: (text) => getMemoryStore().isSuppressed(text),
    // Phase 8A: a task a paired device started is re-authorized against that device at every tool call.
    operationGuard: (task, call) => remoteOperationGuard(task, call),
  }));
}

/** Starts waiting tasks while there is room. Never awaited by a request: tasks run in the background of this process. */
export function pumpAgents(): void {
  const store = getAgentStore();
  while (state.controllers.size < MAX_ACTIVE_TASKS) {
    let id = state.ready.shift();
    while (id && state.controllers.has(id)) id = state.ready.shift();
    id ??= store.nextQueued()?.id;
    if (!id) return;
    const taskId = id;
    const controller = new AbortController();
    state.controllers.set(taskId, controller);
    const task = store.getTask(taskId);
    const run =
      task && task.kind !== 'agent'
        ? runResearch({ store, registry: getToolRegistry(), exec: getExecutionRouter(), resolveModel: (t) => resolveModel(t, getProfile(t.profile)), offline: () => isLocalOnly() }, taskId, controller.signal)
        : getAgentRunner().run(taskId, controller.signal);
    void run
      .catch((error) => console.error('[agents] task failed outside the runner:', error instanceof Error ? error.message : error))
      .finally(() => {
        state.controllers.delete(taskId);
        const after = store.getTask(taskId);
        if (!after || after.state === 'COMPLETED' || after.state === 'FAILED' || after.state === 'CANCELLED') forgetPrivate(taskId);
        pumpAgents();
      });
  }
}

function enqueue(taskId: string): void {
  if (!state.ready.includes(taskId)) state.ready.push(taskId);
  pumpAgents();
}

export function isTaskActive(taskId: string): boolean {
  return state.controllers.has(taskId);
}

export type TaskAction = 'pause' | 'resume' | 'cancel' | 'retry';

/** Carries out a control action the user asked for. Returns why it could not, or undefined. */
export function controlTask(taskId: string, action: TaskAction): string | undefined {
  const store = getAgentStore();
  const task = store.getTask(taskId);
  if (!task) return 'task not found';
  const controller = state.controllers.get(taskId);
  if (action === 'pause') {
    if (controller) controller.abort(PAUSE_REASON);
    else if (task.state === 'WAITING_FOR_PERMISSION' || task.state === 'CREATED') {
      if (task.state === 'CREATED') return 'the task has not started; cancel it instead';
      store.transition(taskId, 'PAUSED', { note: 'paused by the user' });
    } else return `a task that is ${task.state} cannot be paused`;
    return undefined;
  }
  if (action === 'cancel') {
    if (task.state === 'COMPLETED' || task.state === 'FAILED' || task.state === 'CANCELLED') return `the task is already ${task.state}`;
    state.ready = state.ready.filter((id) => id !== taskId);
    if (controller) controller.abort('cancel');
    else {
      store.expireApprovals(taskId);
      store.transition(taskId, 'CANCELLED', { note: 'cancelled by the user' });
    }
    return undefined;
  }
  if (action === 'resume') {
    if (task.state !== 'PAUSED' && task.state !== 'INTERRUPTED') return `a task that is ${task.state} cannot be resumed`;
    enqueue(taskId);
    return undefined;
  }
  if (task.state !== 'FAILED') return 'only a failed task can be retried';
  store.resetForRetry(taskId);
  pumpAgents();
  return undefined;
}

/** Records the user's answer to an approval request and lets the task continue when nothing else is pending. */
export function decideApproval(approvalId: string, decision: 'approved' | 'denied', scope: 'once' | 'task' | 'workspace'): { scope: 'once' | 'task' | 'workspace'; taskId: string } | undefined {
  const store = getAgentStore();
  const answered = answerApproval(store, getToolRegistry(), approvalId, decision, scope);
  if (!answered) return undefined;
  const taskId = answered.approval.taskId;
  const task = store.getTask(taskId);
  if (task?.state === 'WAITING_FOR_PERMISSION' && store.listApprovals({ taskId, status: 'pending' }).length === 0) enqueue(taskId);
  return { scope: answered.scope, taskId };
}

/** Stops and removes every task of a conversation that is being deleted. */
export function removeTasksOfConversation(conversationId: string): void {
  const store = getAgentStore();
  for (const task of store.listTasks({ conversationId, limit: 500 })) {
    state.ready = state.ready.filter((id) => id !== task.id);
    state.controllers.get(task.id)?.abort('cancel');
    store.deleteTask(task.id);
  }
}

export function deleteTask(taskId: string): boolean {
  state.ready = state.ready.filter((id) => id !== taskId);
  state.controllers.get(taskId)?.abort('cancel');
  return getAgentStore().deleteTask(taskId);
}

// ---------------------------------------------------------------------------
// MCP
// ---------------------------------------------------------------------------

/** Starts one approved, enabled server and records what it offers. Never called for a server the user did not approve. */
export async function connectMcpServer(server: McpServerRecord): Promise<McpServerRecord> {
  const store = getAgentStore();
  if (!server.approved || !server.enabled) {
    await getMcpManager().disconnect(server.id);
    return server;
  }
  try {
    // In offline mode a server is started only where its network can be cut off; otherwise it is not started at all.
    const offline = isLocalOnly();
    const exec = getExecutionRouter();
    await exec.probe();
    // An MCP server has no workspace, so only the network-namespace backend can isolate it (not bubblewrap or a container).
    if (offline && !exec.standaloneNetworkIsolationAvailable) {
      await getMcpManager().disconnect(server.id);
      return store.updateMcpServer(server.id, { lastError: `not started: offline mode is on and this computer cannot start a program without network access (${exec.unavailableReason})` }) ?? server;
    }
    const discovered = await getMcpManager().connect({ id: server.id, name: server.name, command: server.command, args: server.args }, offline ? { isolate: (program, args) => exec.isolated.wrap(program, args) } : {});
    return store.updateMcpServer(server.id, { discovered, lastError: null }) ?? server;
  } catch (error) {
    return store.updateMcpServer(server.id, { lastError: error instanceof Error ? error.message : String(error) }) ?? server;
  }
}

/** Starts the servers the user approved earlier. Called once, in the background, when the application starts. */
export async function startApprovedMcpServers(): Promise<void> {
  if (state.mcpStarted) return;
  state.mcpStarted = true;
  for (const server of getAgentStore().listMcpServers()) if (server.approved && server.enabled) await connectMcpServer(server);
}

/**
 * Called when local-only / offline mode changes. Switching it on stops
 * every MCP server that was started with network access; they are started
 * again (isolated where possible) on the next connect.
 */
export async function applyOfflineToMcp(): Promise<void> {
  const offline = isLocalOnly();
  if (offline === state.wasOffline) return;
  state.wasOffline = offline;
  const manager = getMcpManager();
  if (offline) await manager.disconnectUnisolated();
  for (const server of getAgentStore().listMcpServers()) if (server.approved && server.enabled) await connectMcpServer(server);
}

export function startAgents(): void {
  getAgentStore();
  getToolRegistry();
  state.wasOffline = isLocalOnly();
  void getExecutionRouter()
    .probe()
    .catch((error) => console.error('[agents] could not probe process isolation:', error instanceof Error ? error.message : error));
  onPrivacyChange(() => void applyOfflineToMcp().catch((error) => console.error('[agents] could not apply offline mode to MCP servers:', error instanceof Error ? error.message : error)));
  void startApprovedMcpServers().catch((error) => console.error('[agents] could not start MCP servers:', error instanceof Error ? error.message : error));
  // Tasks that were queued and never started may begin; interrupted tasks wait for the user.
  pumpAgents();
}
