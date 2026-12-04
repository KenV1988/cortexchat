/**
 * What the desktop application adds to the page, or `null` in an ordinary
 * browser. Interface code asks `desktop()` and hides a control when the
 * capability is absent — it never calls a native function unguarded.
 *
 * The object is provided by the Electron preload script
 * (`apps/desktop/preload.js`) through `contextBridge`; the page has no
 * other access to the operating system.
 */
export type DesktopSecretName =
  | 'OPENAI_API_KEY'
  | 'ANTHROPIC_API_KEY'
  | 'OPENROUTER_API_KEY'
  | 'BRAVE_SEARCH_API_KEY'
  | 'CORTEXCHAT_ACCESS_PASSWORD'
  | 'SESSION_SECRET';

export interface DesktopShellSettings {
  language: 'system' | 'en' | 'et';
  /** Show an icon in the notification area. */
  tray: boolean;
  /** Closing the window keeps the app running in the notification area (needs `tray`). */
  closeToTray: boolean;
  launchAtStartup: boolean;
  /** Notifications when a task finishes, fails or needs permission. */
  notifications: boolean;
  /** Start Ollama when it is installed but not running, and stop it again on exit. */
  manageOllama: boolean;
  /** Allow the page to use the microphone (dictation). */
  dictation: boolean;
}

export interface DesktopFileChoice {
  /** Full path on this computer. */
  path: string;
  name: string;
  sizeBytes: number;
}

export interface DesktopSecretsStatus {
  /** False when the operating system offers no real encryption here (for example Linux without a keyring). */
  available: boolean;
  /** Name → whether a value is stored. Values are never returned. */
  set: Record<DesktopSecretName, boolean>;
}

export interface DesktopCapabilities {
  readonly isDesktop: true;
  readonly platform: 'win32' | 'darwin' | 'linux';
  /** Application version, e.g. "0.6.0". */
  version(): Promise<string>;

  /** Native "open" dialog. Resolves with the chosen files, or an empty list when cancelled. */
  chooseFiles(options?: { multiple?: boolean; title?: string; extensions?: string[] }): Promise<DesktopFileChoice[]>;
  /** Native folder dialog. Resolves with the path, or `null` when cancelled. */
  chooseFolder(options?: { title?: string }): Promise<string | null>;
  /**
   * Saves a stored generated file to a place the user picks in a native
   * "save" dialog. The dialog itself is the approval: an existing file is
   * replaced only after the dialog's own overwrite question.
   * Resolves `{ saved: false }` when cancelled.
   */
  exportArtifact(artifactId: string, suggestedName: string, version?: number): Promise<{ saved: boolean; path?: string; error?: string }>;

  showLogFolder(): Promise<void>;
  /** Shell settings (tray, start-up, notifications). */
  getSettings(): Promise<DesktopShellSettings>;
  updateSettings(patch: Partial<DesktopShellSettings>): Promise<DesktopShellSettings>;
  /** Shows a native notification if the user enabled notifications; resolves whether it was shown. */
  notify(title: string, body?: string): Promise<boolean>;

  secrets: {
    status(): Promise<DesktopSecretsStatus>;
    /** Stores a key encrypted by the operating system. `applied` says whether a restart is needed. */
    set(name: DesktopSecretName, value: string): Promise<{ applied: 'now' | 'next-start' }>;
    remove(name: DesktopSecretName): Promise<{ applied: 'now' | 'next-start' }>;
  };

  /** Service state the shell knows about. */
  services(): Promise<{ port: number; ollama: 'already-running' | 'started-by-app' | 'not-installed' | 'not-managed' | 'start-failed' }>;
  /** Restarts the app's own backend service (needed after changing the access password). */
  restartBackend(): Promise<void>;
  /** Subscribes to menu and tray commands ("new-chat", "settings", "shortcuts", "diagnostics"). Returns an unsubscribe function. */
  onCommand(listener: (command: 'new-chat' | 'settings' | 'shortcuts' | 'diagnostics') => void): () => void;
}

declare global {
  interface Window {
    cortexDesktop?: DesktopCapabilities;
  }
}

export function desktop(): DesktopCapabilities | null {
  if (typeof window === 'undefined') return null;
  const bridge = window.cortexDesktop;
  return bridge && bridge.isDesktop === true ? bridge : null;
}
