'use client';

import { useEffect, useState } from 'react';

export interface SystemStatus {
  runtime: 'checking' | 'ready' | 'no-model' | 'down';
  loadedModels: string[];
  defaultModel: string | null;
  localOnly: boolean;
  hostedConfigured: boolean;
  activeTasks: number;
  pendingApprovals: number;
  backgroundPaused: boolean;
  setupCompleted: boolean;
}

const INITIAL: SystemStatus = {
  runtime: 'checking',
  loadedModels: [],
  defaultModel: null,
  localOnly: false,
  hostedConfigured: false,
  activeTasks: 0,
  pendingApprovals: 0,
  backgroundPaused: false,
  setupCompleted: true,
};

const POLL_MS = 20_000;
const ACTIVE_STATUSES = new Set(['queued', 'planning', 'running', 'waiting_approval', 'verifying', 'paused']);

interface SystemBody {
  runtimes: { ollama: { reachable: boolean; installedModels: number; loadedModels: string[] }; llamacpp: { configured: boolean; reachable?: boolean } };
  privacy: { localOnly: boolean; hostedProvidersConfigured: string[] };
  scheduler: { backgroundPaused: boolean };
  setupCompleted: boolean;
}
interface TasksBody {
  tasks: Array<{ status: string; pendingApprovals?: number }>;
}

async function load(signal: AbortSignal): Promise<SystemStatus> {
  const [systemRes, tasksRes, settingsRes] = await Promise.all([
    fetch('/api/system', { signal }),
    fetch('/api/agent/tasks', { signal }).catch(() => null),
    fetch('/api/settings', { signal }).catch(() => null),
  ]);
  if (!systemRes.ok) throw new Error('status unavailable');
  const system = (await systemRes.json()) as SystemBody;
  const tasks = tasksRes?.ok ? ((await tasksRes.json()) as TasksBody).tasks : [];
  const settings = settingsRes?.ok ? ((await settingsRes.json()) as { settings: { defaultModel: string | null } }).settings : { defaultModel: null };
  const ollama = system.runtimes.ollama;
  const otherRuntime = system.runtimes.llamacpp.configured && system.runtimes.llamacpp.reachable === true;
  const hosted = system.privacy.hostedProvidersConfigured.length > 0 && !system.privacy.localOnly;
  return {
    runtime: ollama.reachable ? (ollama.installedModels > 0 ? 'ready' : otherRuntime || hosted ? 'ready' : 'no-model') : otherRuntime || hosted ? 'ready' : 'down',
    loadedModels: ollama.loadedModels,
    defaultModel: settings.defaultModel,
    localOnly: system.privacy.localOnly,
    hostedConfigured: system.privacy.hostedProvidersConfigured.length > 0,
    activeTasks: tasks.filter((task) => ACTIVE_STATUSES.has(task.status)).length,
    pendingApprovals: tasks.reduce((sum, task) => sum + (task.pendingApprovals ?? 0), 0),
    backgroundPaused: system.scheduler.backgroundPaused,
    setupCompleted: system.setupCompleted,
  };
}

/**
 * What the status bar shows, read from the app's own status routes. Polled
 * slowly, only while the window is visible, and once more when it regains
 * focus — nothing runs while the app sits in the background.
 */
export function useSystemStatus(): SystemStatus {
  const [status, setStatus] = useState<SystemStatus>(INITIAL);

  useEffect(() => {
    let controller: AbortController | null = null;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let stopped = false;

    const tick = async () => {
      if (stopped || document.visibilityState !== 'visible') return;
      controller?.abort();
      controller = new AbortController();
      try {
        const next = await load(controller.signal);
        if (!stopped) setStatus(next);
      } catch (error) {
        if (!stopped && !(error instanceof DOMException && error.name === 'AbortError')) setStatus((prev) => ({ ...prev, runtime: prev.runtime === 'checking' ? 'down' : prev.runtime }));
      }
      if (!stopped) timer = setTimeout(tick, POLL_MS);
    };
    const wake = () => {
      if (document.visibilityState !== 'visible') return;
      if (timer) clearTimeout(timer);
      void tick();
    };

    void tick();
    document.addEventListener('visibilitychange', wake);
    window.addEventListener('focus', wake);
    return () => {
      stopped = true;
      controller?.abort();
      if (timer) clearTimeout(timer);
      document.removeEventListener('visibilitychange', wake);
      window.removeEventListener('focus', wake);
    };
  }, []);

  return status;
}
