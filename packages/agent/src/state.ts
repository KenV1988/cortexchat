/** The agent task state machine. A task moves only along these edges; anything else is a programming error and throws. */

export const TASK_STATES = ['CREATED', 'CLASSIFYING', 'PLANNING', 'WAITING_FOR_PERMISSION', 'RUNNING', 'VERIFYING', 'PAUSED', 'COMPLETED', 'FAILED', 'CANCELLED', 'INTERRUPTED'] as const;
export type AgentTaskState = (typeof TASK_STATES)[number];

/** States in which the application is doing work for the task right now. */
export const ACTIVE_STATES: readonly AgentTaskState[] = ['CLASSIFYING', 'PLANNING', 'RUNNING', 'VERIFYING'];
/** States a task never leaves, except FAILED → CREATED on an explicit retry. */
export const FINAL_STATES: readonly AgentTaskState[] = ['COMPLETED', 'FAILED', 'CANCELLED'];

const WORK: AgentTaskState[] = ['CLASSIFYING', 'PLANNING', 'RUNNING', 'VERIFYING'];

const TRANSITIONS: Record<AgentTaskState, readonly AgentTaskState[]> = {
  CREATED: ['CLASSIFYING', 'CANCELLED', 'FAILED'],
  CLASSIFYING: ['PLANNING', 'RUNNING', 'PAUSED', 'FAILED', 'CANCELLED', 'INTERRUPTED'],
  PLANNING: ['RUNNING', 'PAUSED', 'FAILED', 'CANCELLED', 'INTERRUPTED'],
  RUNNING: ['WAITING_FOR_PERMISSION', 'VERIFYING', 'PAUSED', 'FAILED', 'CANCELLED', 'INTERRUPTED'],
  WAITING_FOR_PERMISSION: ['RUNNING', 'PAUSED', 'FAILED', 'CANCELLED'],
  // Verification can send the task back to work once ("the tests were not re-run after the last change").
  VERIFYING: ['COMPLETED', 'RUNNING', 'PAUSED', 'FAILED', 'CANCELLED', 'INTERRUPTED'],
  PAUSED: [...WORK, 'WAITING_FOR_PERMISSION', 'CANCELLED', 'FAILED'],
  // After a restart nothing resumes by itself; the user resumes (back to work) or cancels.
  INTERRUPTED: [...WORK, 'CANCELLED', 'FAILED'],
  COMPLETED: [],
  // An explicit retry by the user starts the task over.
  FAILED: ['CREATED'],
  CANCELLED: [],
};

export function canTransition(from: AgentTaskState, to: AgentTaskState): boolean {
  return TRANSITIONS[from].includes(to);
}

export class IllegalTransitionError extends Error {
  constructor(
    readonly from: AgentTaskState,
    readonly to: AgentTaskState,
  ) {
    super(`an agent task cannot go from ${from} to ${to}`);
    this.name = 'IllegalTransitionError';
  }
}

export function assertTransition(from: AgentTaskState, to: AgentTaskState): void {
  if (!canTransition(from, to)) throw new IllegalTransitionError(from, to);
}

export function isAgentTaskState(value: unknown): value is AgentTaskState {
  return typeof value === 'string' && (TASK_STATES as readonly string[]).includes(value);
}
