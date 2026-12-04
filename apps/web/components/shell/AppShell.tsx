'use client';

import { Menu as MenuIcon, PanelRightClose, PanelRightOpen, X } from 'lucide-react';
import { usePathname, useRouter } from 'next/navigation';
import { useEffect, useRef } from 'react';
import { emitShellEvent, matchShortcut, SHELL_EVENTS } from '../../lib/client/shortcuts';
import { useI18n } from '../../lib/i18n/client';
import { SearchDialog } from '../search/SearchDialog';
import { IconButton, ToastProvider, TooltipProvider } from '../ui';
import { Logo } from './Logo';
import { ShellProvider, useShell } from './ShellContext';
import { ShortcutsDialog } from './ShortcutsDialog';
import { Sidebar } from './Sidebar';
import { StatusBar } from './StatusBar';
import { useSystemStatus } from './useSystemStatus';

/** Pages that stand alone: no navigation, no status, no data requests. */
const BARE = ['/login', '/welcome'];

export function AppShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  if (BARE.some((path) => pathname === path || pathname.startsWith(`${path}/`))) {
    return (
      <TooltipProvider delayDuration={400}>
        <ToastProvider>
          <div className="h-full">{children}</div>
        </ToastProvider>
      </TooltipProvider>
    );
  }
  return (
    <TooltipProvider delayDuration={400}>
      <ToastProvider>
        <ShellProvider>
          <Frame>{children}</Frame>
        </ShellProvider>
      </ToastProvider>
    </TooltipProvider>
  );
}

function Frame({ children }: { children: React.ReactNode }) {
  const { t } = useI18n();
  const shell = useShell();
  const status = useSystemStatus();
  const pathname = usePathname();
  const router = useRouter();
  const drawer = useRef<HTMLDivElement>(null);
  const { setDrawerOpen, setSearchOpen, setShortcutsOpen, toggleSidebar, setPanelOpen, panelOpen, panelTitle } = shell;

  // Picking a destination closes the phone drawer.
  useEffect(() => setDrawerOpen(false), [pathname, setDrawerOpen]);

  // A new installation with nothing set up goes to the guided start once.
  useEffect(() => {
    if (!status.setupCompleted && status.runtime !== 'checking' && pathname === '/') router.replace('/welcome');
  }, [status.setupCompleted, status.runtime, pathname, router]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const shortcut = matchShortcut(event);
      if (!shortcut) return;
      event.preventDefault();
      switch (shortcut.id) {
        case 'search':
          setSearchOpen(true);
          break;
        case 'newChat':
          router.push('/');
          break;
        case 'toggleSidebar':
          toggleSidebar();
          break;
        case 'togglePanel':
          setPanelOpen(!panelOpen);
          break;
        case 'focusComposer':
          emitShellEvent(SHELL_EVENTS.focusComposer);
          break;
        case 'settings':
          router.push('/settings');
          break;
        case 'memory':
          router.push('/memory');
          break;
        case 'projects':
          router.push('/projects');
          break;
        case 'help':
          setShortcutsOpen(true);
          break;
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [router, setSearchOpen, setShortcutsOpen, toggleSidebar, setPanelOpen, panelOpen]);

  // The phone drawer behaves as a dialog: Escape closes it and focus starts inside.
  useEffect(() => {
    if (!shell.drawerOpen) return;
    drawer.current?.querySelector<HTMLElement>('a,button')?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setDrawerOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [shell.drawerOpen, setDrawerOpen]);

  const hasPanel = panelTitle !== null;

  return (
    <div className="bg-canvas flex h-full">
      <a href="#main" className="sr-only-focusable bg-surface text-fg shadow-pop fixed top-2 left-2 z-[80] rounded-md px-3 py-2 text-base">
        {t('nav.skipToContent')}
      </a>

      <div className="hidden h-full md:block">
        <Sidebar collapsed={shell.sidebarCollapsed} />
      </div>

      {shell.drawerOpen && (
        <div className="fixed inset-0 z-40 md:hidden" role="dialog" aria-modal="true" aria-label={t('nav.primary')}>
          <div className="bg-overlay animate-fade-in absolute inset-0" onClick={() => setDrawerOpen(false)} aria-hidden />
          <div ref={drawer} className="shadow-modal absolute inset-y-0 left-0 flex">
            <Sidebar onNavigate={() => setDrawerOpen(false)} />
            <IconButton label={t('nav.closeMenu')} onClick={() => setDrawerOpen(false)} className="bg-surface absolute top-2 -right-11" variant="secondary">
              <X size={18} aria-hidden />
            </IconButton>
          </div>
        </div>
      )}

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="border-line bg-surface flex h-topbar shrink-0 items-center gap-2 border-b px-2 sm:px-3">
          <IconButton label={t('nav.openMenu')} onClick={() => setDrawerOpen(true)} className="md:hidden" data-testid="open-drawer">
            <MenuIcon size={18} aria-hidden />
          </IconButton>
          <span className="md:hidden">
            <Logo compact />
          </span>
          <div className="min-w-0 flex-1">
            <StatusBar status={status} />
          </div>
          {hasPanel && (
            <IconButton label={panelOpen ? t('shell.panel.close') : t('shell.panel.open')} onClick={() => setPanelOpen(!panelOpen)} pressed={panelOpen} data-testid="panel-toggle">
              {panelOpen ? <PanelRightClose size={18} aria-hidden /> : <PanelRightOpen size={18} aria-hidden />}
            </IconButton>
          )}
        </header>

        <div className="flex min-h-0 flex-1">
          <main id="main" tabIndex={-1} className="bg-surface flex min-w-0 flex-1 flex-col outline-none">
            {children}
          </main>
          {/* The slot is always in the tree so a page can portal into it; it takes space only when a page uses it. */}
          <aside
            aria-label={panelTitle ?? t('shell.panel.label')}
            hidden={!hasPanel || !panelOpen}
            data-testid="context-panel"
            className="border-line bg-surface fixed inset-y-0 right-0 z-30 flex w-[min(var(--size-panel),100vw)] flex-col border-l shadow-modal xl:static xl:z-auto xl:w-panel xl:shrink-0 xl:shadow-none"
          >
            <div className="border-line flex h-topbar shrink-0 items-center justify-between border-b pr-2 pl-4 xl:h-10">
              <h2 className="text-fg truncate text-base font-semibold">{panelTitle}</h2>
              <IconButton label={t('shell.panel.close')} size="sm" onClick={() => setPanelOpen(false)}>
                <X size={16} aria-hidden />
              </IconButton>
            </div>
            <div ref={shell.setPanelSlot} className="min-h-0 flex-1 overflow-y-auto" />
          </aside>
        </div>
      </div>

      <SearchDialog open={shell.searchOpen} onOpenChange={setSearchOpen} />
      <ShortcutsDialog open={shell.shortcutsOpen} onOpenChange={setShortcutsOpen} />
    </div>
  );
}
