// Turns successive task lists from the backend into notifications. Pure:
// the shell polls and shows; this decides what changed.
const ACTIVE = new Set(['CREATED', 'CLASSIFYING', 'PLANNING', 'RUNNING', 'VERIFYING', 'WAITING_FOR_PERMISSION']);

function summarize(tasks) {
  const list = Array.isArray(tasks) ? tasks : [];
  return {
    active: list.filter((t) => ACTIVE.has(t.state)).length,
    waiting: list.filter((t) => t.state === 'WAITING_FOR_PERMISSION' || (t.pendingApprovals ?? 0) > 0).length,
  };
}

class TaskWatcher {
  constructor() {
    this.previous = undefined; // Map id -> { state, pending }
  }

  /** Events since the last call. The first call only records the baseline: nothing old is announced. */
  update(tasks) {
    const list = Array.isArray(tasks) ? tasks : [];
    const current = new Map(list.map((t) => [t.id, { state: t.state, pending: t.pendingApprovals ?? 0 }]));
    const events = [];
    if (this.previous) {
      for (const t of list) {
        const before = this.previous.get(t.id);
        const now = current.get(t.id);
        if (!before) {
          if (now.pending > 0 || now.state === 'WAITING_FOR_PERMISSION') events.push({ kind: 'permission', id: t.id });
          continue;
        }
        if (before.state === now.state && before.pending >= now.pending) continue;
        if (now.pending > before.pending || (now.state === 'WAITING_FOR_PERMISSION' && before.state !== now.state)) events.push({ kind: 'permission', id: t.id });
        else if (now.state === 'COMPLETED' && before.state !== 'COMPLETED') events.push({ kind: 'finished', id: t.id });
        else if (now.state === 'FAILED' && before.state !== 'FAILED') events.push({ kind: 'failed', id: t.id });
        else if (now.state === 'INTERRUPTED' && before.state !== 'INTERRUPTED') events.push({ kind: 'interrupted', id: t.id });
      }
    }
    this.previous = current;
    return events;
  }
}

module.exports = { TaskWatcher, summarize, ACTIVE };
