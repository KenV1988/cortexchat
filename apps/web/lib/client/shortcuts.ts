/**
 * Keyboard shortcuts, defined once: the handler in the shell and the
 * reference list both read this table. `mod` is Ctrl on Windows and Linux,
 * Command on macOS. None of these replaces a standard Windows or browser
 * shortcut (no Ctrl+N, Ctrl+T, Ctrl+W, Ctrl+F, Alt+F4 …).
 */
import type { MessageKey } from '../i18n';

export type ShortcutId = 'search' | 'newChat' | 'toggleSidebar' | 'togglePanel' | 'focusComposer' | 'settings' | 'memory' | 'projects' | 'help';

export interface ShortcutDef {
  id: ShortcutId;
  label: MessageKey;
  /** Lower-case `KeyboardEvent.key`. */
  key: string;
  mod?: boolean;
  shift?: boolean;
  alt?: boolean;
  /** Fires even while typing in a text field. */
  global?: boolean;
}

export const SHORTCUTS: ShortcutDef[] = [
  { id: 'search', label: 'shortcuts.search', key: 'k', mod: true, global: true },
  { id: 'newChat', label: 'shortcuts.newChat', key: 'o', mod: true, shift: true, global: true },
  { id: 'toggleSidebar', label: 'shortcuts.toggleSidebar', key: 'b', mod: true, global: true },
  { id: 'togglePanel', label: 'shortcuts.togglePanel', key: '.', mod: true, global: true },
  { id: 'focusComposer', label: 'shortcuts.focusComposer', key: 'escape', shift: true, global: true },
  { id: 'settings', label: 'shortcuts.settings', key: ',', mod: true, global: true },
  { id: 'memory', label: 'shortcuts.memory', key: 'm', alt: true, shift: true, global: true },
  { id: 'projects', label: 'shortcuts.projects', key: 'p', alt: true, shift: true, global: true },
  { id: 'help', label: 'shortcuts.help', key: '/', mod: true, global: true },
];

export function isMac(): boolean {
  return typeof navigator !== 'undefined' && /mac|iphone|ipad/i.test(navigator.platform || navigator.userAgent);
}

export function matchShortcut(event: Pick<KeyboardEvent, 'key' | 'ctrlKey' | 'metaKey' | 'shiftKey' | 'altKey'>, mac: boolean = isMac()): ShortcutDef | undefined {
  const key = event.key.toLowerCase();
  const mod = mac ? event.metaKey : event.ctrlKey;
  const otherMod = mac ? event.ctrlKey : event.metaKey;
  if (otherMod) return undefined;
  return SHORTCUTS.find((s) => s.key === key && !!s.mod === mod && !!s.shift === event.shiftKey && !!s.alt === event.altKey);
}

/** The keys to show for a shortcut, e.g. ['Ctrl', 'Shift', 'O']. */
export function shortcutKeys(def: Pick<ShortcutDef, 'key' | 'mod' | 'shift' | 'alt'>, mac: boolean = isMac()): string[] {
  const keys: string[] = [];
  if (def.mod) keys.push(mac ? '⌘' : 'Ctrl');
  if (def.alt) keys.push(mac ? '⌥' : 'Alt');
  if (def.shift) keys.push('Shift');
  keys.push(def.key === 'escape' ? 'Esc' : def.key.length === 1 ? def.key.toUpperCase() : def.key);
  return keys;
}

/** Events the shell sends to whichever page is open. */
export const SHELL_EVENTS = {
  focusComposer: 'cortex:focus-composer',
  conversationsChanged: 'cortex:conversations-changed',
} as const;

export function emitShellEvent(name: (typeof SHELL_EVENTS)[keyof typeof SHELL_EVENTS]): void {
  window.dispatchEvent(new CustomEvent(name));
}
