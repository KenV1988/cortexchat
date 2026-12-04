import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { PROFILES } from '../profiles.js';
import { ACTIVE_STATES, FINAL_STATES, IllegalTransitionError, TASK_STATES, assertTransition, canTransition } from '../state.js';
import { AgentStore } from '../taskStore.js';
import { createTestDb } from './helpers.js';

describe('task state machine', () => {
  it('has exactly the documented states', () => {
    expect([...TASK_STATES].sort()).toEqual(['CANCELLED', 'CLASSIFYING', 'COMPLETED', 'CREATED', 'FAILED', 'INTERRUPTED', 'PAUSED', 'PLANNING', 'RUNNING', 'VERIFYING', 'WAITING_FOR_PERMISSION']);
  });

  it('allows the normal path and refuses shortcuts', () => {
    for (const [from, to] of [['CREATED', 'CLASSIFYING'], ['CLASSIFYING', 'PLANNING'], ['PLANNING', 'RUNNING'], ['RUNNING', 'WAITING_FOR_PERMISSION'], ['WAITING_FOR_PERMISSION', 'RUNNING'], ['RUNNING', 'VERIFYING'], ['VERIFYING', 'COMPLETED'], ['VERIFYING', 'RUNNING'], ['RUNNING', 'PAUSED'], ['PAUSED', 'RUNNING'], ['INTERRUPTED', 'RUNNING'], ['FAILED', 'CREATED']] as const) {
      expect(canTransition(from, to), `${from} → ${to}`).toBe(true);
    }
    // Completion is reachable only through verification.
    for (const from of TASK_STATES) if (from !== 'VERIFYING') expect(canTransition(from, 'COMPLETED'), `${from} → COMPLETED`).toBe(false);
    for (const [from, to] of [['CREATED', 'RUNNING'], ['CREATED', 'COMPLETED'], ['WAITING_FOR_PERMISSION', 'VERIFYING'], ['INTERRUPTED', 'COMPLETED'], ['PAUSED', 'COMPLETED'], ['CANCELLED', 'RUNNING'], ['COMPLETED', 'RUNNING'], ['COMPLETED', 'CREATED'], ['CANCELLED', 'CREATED']] as const) {
      expect(canTransition(from, to), `${from} → ${to}`).toBe(false);
    }
    expect(() => assertTransition('CREATED', 'COMPLETED')).toThrow(IllegalTransitionError);
  });

  it('never leaves a final state, except a failed task on an explicit retry', () => {
    for (const from of FINAL_STATES) for (const to of TASK_STATES) expect(canTransition(from, to)).toBe(from === 'FAILED' && to === 'CREATED');
  });

  it('can interrupt every working state', () => {
    for (const s of ACTIVE_STATES) expect(canTransition(s, 'INTERRUPTED')).toBe(true);
  });
});

describe('agent store', () => {
  let t: ReturnType<typeof createTestDb>;
  let store: AgentStore;
  beforeEach(() => {
    t = createTestDb();
    store = new AgentStore(t.db);
  });
  afterEach(() => t.close());
  const budget = PROFILES.auto.budget;

  it('creates a task with every documented field and records its timeline', () => {
    const ws = store.createWorkspace({ name: 'w', rootPath: '/tmp/w' });
    const task = store.createTask({ objective: 'Do the thing', profile: 'coding', budget, workspaceId: ws.id });
    expect(task).toMatchObject({ state: 'CREATED', objective: 'Do the thing', profile: 'coding', workspaceId: ws.id, plan: [], checkpoint: [], verification: [], temporary: false, allowCloud: false });
    expect(task.usage.modelCalls).toBe(0);
    expect(store.listSteps(task.id).map((s) => s.summary)).toEqual(['Task created']);
  });

  it('refuses an illegal transition and leaves the task unchanged', () => {
    const task = store.createTask({ objective: 'x', profile: 'auto', budget });
    expect(() => store.transition(task.id, 'COMPLETED')).toThrow(IllegalTransitionError);
    expect(store.getTask(task.id)!.state).toBe('CREATED');
  });

  it('remembers what to resume to', () => {
    const task = store.createTask({ objective: 'x', profile: 'auto', budget });
    store.transition(task.id, 'CLASSIFYING');
    store.transition(task.id, 'RUNNING');
    expect(store.transition(task.id, 'PAUSED').resumeState).toBe('RUNNING');
    store.transition(task.id, 'RUNNING');
    store.transition(task.id, 'VERIFYING');
    expect(store.transition(task.id, 'PAUSED').resumeState).toBe('VERIFYING');
  });

  it('marks working tasks interrupted on startup, never completed, and running calls unknown', () => {
    const running = store.createTask({ objective: 'a', profile: 'auto', budget });
    store.transition(running.id, 'CLASSIFYING');
    store.transition(running.id, 'RUNNING');
    const step = store.addStep(running.id, { kind: 'tool', toolId: 'fs_write', summary: 'fs_write a.txt', status: 'running', argsHash: 'h' });
    const waiting = store.createTask({ objective: 'b', profile: 'auto', budget });
    store.transition(waiting.id, 'CLASSIFYING');
    store.transition(waiting.id, 'RUNNING');
    store.transition(waiting.id, 'WAITING_FOR_PERMISSION');
    const queued = store.createTask({ objective: 'c', profile: 'auto', budget });

    const recovered = store.recoverAfterRestart();
    expect(recovered).toEqual({ interrupted: [running.id], unknownCalls: 1 });
    expect(store.getTask(running.id)).toMatchObject({ state: 'INTERRUPTED', resumeState: 'RUNNING' });
    expect(store.getTask(running.id)!.finishedAt).toBeUndefined();
    expect(store.getStep(step.id)!.status).toBe('unknown');
    // A task waiting for the user and a queued task are not touched.
    expect(store.getTask(waiting.id)!.state).toBe('WAITING_FOR_PERMISSION');
    expect(store.getTask(queued.id)!.state).toBe('CREATED');
    // Running it again changes nothing.
    expect(store.recoverAfterRestart()).toEqual({ interrupted: [], unknownCalls: 0 });
  });

  it('answers an approval once, spends it once, and voids what is left when the task ends', () => {
    const task = store.createTask({ objective: 'x', profile: 'auto', budget });
    const a = store.createApproval({ taskId: task.id, toolId: 'fs_write', args: { path: 'a' }, argsHash: 'h1', category: 'workspace_write', preview: { action: 'Write', resource: 'a', sideEffects: 'writes' } });
    expect(store.decideApproval(a.id, 'approved')).toMatchObject({ status: 'approved', scope: 'once' });
    expect(store.decideApproval(a.id, 'denied')).toBeUndefined();
    expect([...store.approvedOnce(task.id)]).toEqual(['h1']);
    store.consumeApproval(task.id, 'h1');
    expect(store.approvedOnce(task.id).size).toBe(0);
    expect(store.getApproval(a.id)!.status).toBe('used');
    const b = store.createApproval({ taskId: task.id, toolId: 'fs_write', args: { path: 'b' }, argsHash: 'h2', category: 'workspace_write', preview: { action: 'Write', resource: 'b', sideEffects: 'writes' } });
    store.expireApprovals(task.id);
    expect(store.getApproval(b.id)!.status).toBe('expired');
    expect(store.decideApproval(b.id, 'approved')).toBeUndefined();
  });

  it('stores grants, filters them by task and workspace, revokes them, and refuses a high-impact grant', () => {
    const ws = store.createWorkspace({ name: 'w', rootPath: '/tmp/w' });
    const task = store.createTask({ objective: 'x', profile: 'auto', budget, workspaceId: ws.id });
    const g1 = store.addGrant({ scope: 'task', taskId: task.id, toolId: 'fs_write', category: 'workspace_write' });
    store.addGrant({ scope: 'workspace', workspaceId: ws.id, toolId: 'run_command', command: 'npm', category: 'restricted_exec' });
    expect(store.listGrants({ taskId: task.id, workspaceId: ws.id })).toHaveLength(2);
    expect(store.listGrants({ taskId: 'other', workspaceId: ws.id }).map((g) => g.toolId)).toEqual(['run_command']);
    expect(store.listGrants({ taskId: 'other', workspaceId: 'other' })).toHaveLength(0);
    expect(store.revokeGrant(g1.id)).toBe(true);
    expect(store.revokeGrant(g1.id)).toBe(false);
    expect(store.listGrants({ taskId: task.id, workspaceId: ws.id }).map((g) => g.toolId)).toEqual(['run_command']);
    expect(() => store.addGrant({ scope: 'workspace', workspaceId: ws.id, toolId: 'fs_delete', category: 'high_impact' })).toThrow();
  });

  it('removes a workspace approval with its grants, and a task with its steps and approvals', () => {
    const ws = store.createWorkspace({ name: 'w', rootPath: '/tmp/w' });
    const task = store.createTask({ objective: 'x', profile: 'auto', budget, workspaceId: ws.id });
    store.addGrant({ scope: 'workspace', workspaceId: ws.id, toolId: 'fs_write', category: 'workspace_write' });
    store.createApproval({ taskId: task.id, toolId: 'fs_write', args: {}, argsHash: 'h', category: 'workspace_write', preview: { action: 'a', resource: 'r', sideEffects: 's' } });
    expect(store.deleteWorkspace(ws.id)).toBe(true);
    expect(store.listGrants()).toHaveLength(0);
    expect(store.getTask(task.id)!.workspaceId).toBeUndefined();
    expect(store.deleteTask(task.id)).toBe(true);
    expect(store.listSteps(task.id)).toHaveLength(0);
    expect(store.listApprovals({ taskId: task.id })).toHaveLength(0);
  });

  it('queues by priority, then age', () => {
    const a = store.createTask({ objective: 'a', profile: 'auto', budget });
    const b = store.createTask({ objective: 'b', profile: 'auto', budget, priority: 5 });
    expect(store.nextQueued()!.id).toBe(b.id);
    store.transition(b.id, 'CANCELLED');
    expect(store.nextQueued()!.id).toBe(a.id);
  });
});
