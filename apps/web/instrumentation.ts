/**
 * Runs once when the server starts. Resumes background jobs that a previous
 * shutdown interrupted (summaries, memory indexing) so they do not wait for
 * the next chat message to be noticed.
 */
export async function register(): Promise<void> {
  // Keep this as a positive `=== 'nodejs'` block: Next compiles this file for
  // the edge runtime too, and only this form lets the bundler drop the
  // Node-only import (SQLite, node:os) from that build.
  if (process.env.NEXT_RUNTIME === 'nodejs') {
    try {
      const { startJobs } = await import('./lib/server/jobs');
      startJobs();
      // Agent tasks that were running when the server last stopped are marked interrupted; nothing is resumed by itself.
      const { startAgents } = await import('./lib/server/agents');
      startAgents();
      // Documents that were queued or half-processed when the server last stopped are processed again from the start.
      const { startKnowledge } = await import('./lib/server/knowledge');
      startKnowledge();
      // Remote access (Phase 8A) reconnects to its relay only if the owner switched it on and offline mode is off.
      const { applyRemoteAccess } = await import('./lib/server/remote/service');
      applyRemoteAccess();
    } catch (error) {
      // Never block startup on background work; /api/health reports the cause.
      console.error('[startup] could not start background jobs:', error);
    }
  }
}
