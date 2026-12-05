'use client';

import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';

interface ShellValue {
  sidebarCollapsed: boolean;
  toggleSidebar: () => void;
  drawerOpen: boolean;
  setDrawerOpen: (open: boolean) => void;
  searchOpen: boolean;
  setSearchOpen: (open: boolean) => void;
  shortcutsOpen: boolean;
  setShortcutsOpen: (open: boolean) => void;
  /** The context panel: shown only while a page has put something in it. */
  panelOpen: boolean;
  setPanelOpen: (open: boolean) => void;
  panelTitle: string | null;
  panelSlot: HTMLElement | null;
  registerPanel: (title: string) => () => void;
  setPanelSlot: (element: HTMLElement | null) => void;
}

const ShellContext = createContext<ShellValue | null>(null);

const SIDEBAR_KEY = 'cortexchat-sidebar';
const PANEL_KEY = 'cortexchat-panel';

function readFlag(key: string, fallback: boolean): boolean {
  try {
    const value = localStorage.getItem(key);
    return value === null ? fallback : value === '1';
  } catch {
    return fallback;
  }
}
function writeFlag(key: string, value: boolean): void {
  try {
    localStorage.setItem(key, value ? '1' : '0');
  } catch {
    /* not persisted in private browsing */
  }
}

export function ShellProvider({ children }: { children: ReactNode }) {
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [panelOpen, setPanelOpenState] = useState(true);
  const [panelTitles, setPanelTitles] = useState<string[]>([]);
  const [panelSlot, setPanelSlot] = useState<HTMLElement | null>(null);

  useEffect(() => {
    setSidebarCollapsed(readFlag(SIDEBAR_KEY, false));
    // Below the xl breakpoint the panel covers the page, so it starts closed there
    // whatever was saved; the saved choice applies to wide windows.
    const wide = typeof window.matchMedia !== 'function' || window.matchMedia('(min-width: 80rem)').matches;
    setPanelOpenState(wide && readFlag(PANEL_KEY, true));
  }, []);

  const toggleSidebar = useCallback(() => {
    setSidebarCollapsed((prev) => {
      writeFlag(SIDEBAR_KEY, !prev);
      return !prev;
    });
  }, []);

  const setPanelOpen = useCallback((open: boolean) => {
    writeFlag(PANEL_KEY, open);
    setPanelOpenState(open);
  }, []);

  const registerPanel = useCallback((title: string) => {
    setPanelTitles((prev) => [...prev, title]);
    return () =>
      setPanelTitles((prev) => {
        const index = prev.lastIndexOf(title);
        return index < 0 ? prev : [...prev.slice(0, index), ...prev.slice(index + 1)];
      });
  }, []);

  const value = useMemo<ShellValue>(
    () => ({
      sidebarCollapsed,
      toggleSidebar,
      drawerOpen,
      setDrawerOpen,
      searchOpen,
      setSearchOpen,
      shortcutsOpen,
      setShortcutsOpen,
      panelOpen,
      setPanelOpen,
      panelTitle: panelTitles.at(-1) ?? null,
      panelSlot,
      registerPanel,
      setPanelSlot,
    }),
    [sidebarCollapsed, toggleSidebar, drawerOpen, searchOpen, shortcutsOpen, panelOpen, setPanelOpen, panelTitles, panelSlot, registerPanel],
  );
  return <ShellContext.Provider value={value}>{children}</ShellContext.Provider>;
}

export function useShell(): ShellValue {
  const value = useContext(ShellContext);
  if (!value) throw new Error('useShell needs ShellProvider');
  return value;
}

/**
 * Puts its children into the shell's right-hand context panel. The panel
 * exists only while a ContextPanel is mounted, so a page with nothing to
 * show there has no empty panel. Render it only when there is content.
 */
export function ContextPanel({ title, children }: { title: string; children: ReactNode }) {
  const shell = useContext(ShellContext);
  const registerPanel = shell?.registerPanel;
  useEffect(() => registerPanel?.(title), [registerPanel, title]);
  if (!shell?.panelSlot) return null;
  return createPortal(children, shell.panelSlot);
}
