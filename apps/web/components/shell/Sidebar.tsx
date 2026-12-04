'use client';

import { Archive, Bot, Brain, Clock, Cpu, FileText, FolderKanban, Library, MoreHorizontal, PanelLeftClose, PanelLeftOpen, Pencil, Pin, PinOff, Search, Settings, SquarePen, Trash2 } from 'lucide-react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { SHELL_EVENTS, shortcutKeys, SHORTCUTS } from '../../lib/client/shortcuts';
import type { ConversationSummary } from '../../lib/client/types';
import { dateGroup, type DateGroup, type MessageKey } from '../../lib/i18n';
import { useI18n } from '../../lib/i18n/client';
import { cn, IconButton, Input, Menu, MenuItem, MenuSeparator, Skeleton, useToast } from '../ui';
import { Logo } from './Logo';
import { useShell } from './ShellContext';

type Row = ConversationSummary & { archived?: boolean };

const NAV: Array<{ href: string; label: MessageKey; icon: ReactNode; match: (path: string) => boolean; testid: string }> = [
  { href: '/projects', label: 'nav.projects', icon: <FolderKanban size={16} aria-hidden />, match: (p) => p.startsWith('/projects'), testid: 'nav-projects' },
  { href: '/agents', label: 'nav.agents', icon: <Bot size={16} aria-hidden />, match: (p) => p.startsWith('/agents'), testid: 'nav-agents' },
  { href: '/knowledge', label: 'nav.knowledge', icon: <Library size={16} aria-hidden />, match: (p) => p.startsWith('/knowledge'), testid: 'nav-knowledge' },
  { href: '/files', label: 'nav.files', icon: <FileText size={16} aria-hidden />, match: (p) => p.startsWith('/files'), testid: 'nav-files' },
  { href: '/memory', label: 'nav.memory', icon: <Brain size={16} aria-hidden />, match: (p) => p.startsWith('/memory'), testid: 'nav-memory' },
  { href: '/models', label: 'nav.models', icon: <Cpu size={16} aria-hidden />, match: (p) => p.startsWith('/models'), testid: 'nav-models' },
];

const GROUP_ORDER: DateGroup[] = ['today', 'yesterday', 'week', 'month', 'older'];
/** Rows drawn before "Show all": keeps a very long history cheap to render. */
const FIRST_PAGE = 60;

const ITEM = 'flex h-8 items-center gap-2.5 rounded-md px-2 text-base text-fg-muted hover:bg-surface-3 hover:text-fg';
const ITEM_ACTIVE = 'bg-surface-3 text-fg font-medium';

const noop = () => {};

export function Sidebar({ collapsed = false, onNavigate = noop }: { collapsed?: boolean; onNavigate?: () => void }) {
  const { t } = useI18n();
  const toast = useToast();
  const shell = useShell();
  const pathname = usePathname();
  const router = useRouter();
  const [rows, setRows] = useState<Row[] | null>(null);
  const [showAll, setShowAll] = useState(false);
  const [renaming, setRenaming] = useState<string | null>(null);
  const activeId = pathname.startsWith('/c/') ? pathname.slice(3) : null;

  const refresh = useCallback(async () => {
    try {
      const res = await fetch('/api/conversations');
      if (res.ok) setRows((await res.json()) as Row[]);
      else setRows((prev) => prev ?? []);
    } catch {
      setRows((prev) => prev ?? []);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh, pathname]);
  useEffect(() => {
    const onChange = () => void refresh();
    window.addEventListener(SHELL_EVENTS.conversationsChanged, onChange);
    return () => window.removeEventListener(SHELL_EVENTS.conversationsChanged, onChange);
  }, [refresh]);

  const patch = useCallback(
    async (id: string, body: Record<string, unknown>) => {
      await fetch(`/api/conversations/${id}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      await refresh();
    },
    [refresh],
  );

  const remove = useCallback(
    async (row: Row) => {
      const res = await fetch(`/api/conversations/${row.id}`, { method: 'DELETE' });
      if (!res.ok) {
        toast({ tone: 'danger', message: t('conversations.deleteFailed') });
        return;
      }
      const body = (await res.json().catch(() => ({}))) as { restorable?: boolean };
      if (activeId === row.id) router.push('/');
      await refresh();
      toast({
        message: t('conversations.deleted', { title: row.title || t('nav.untitled') }),
        ...(body.restorable
          ? {
              action: {
                label: t('common.undo'),
                onClick: () => {
                  void fetch(`/api/conversations/${row.id}/restore`, { method: 'POST' }).then(() => refresh());
                },
              },
            }
          : {}),
      });
    },
    [activeId, refresh, router, t, toast],
  );

  const { pinned, groups, total } = useMemo(() => {
    const visible = (rows ?? []).filter((row) => !row.archived);
    const pinnedRows = visible.filter((row) => row.pinned);
    const rest = visible.filter((row) => !row.pinned).sort((a, b) => b.updatedAt - a.updatedAt);
    const shown = showAll ? rest : rest.slice(0, FIRST_PAGE);
    const now = new Date();
    const byGroup = new Map<DateGroup, Row[]>();
    for (const row of shown) {
      const group = dateGroup(row.updatedAt, now);
      byGroup.set(group, [...(byGroup.get(group) ?? []), row]);
    }
    return { pinned: pinnedRows, groups: GROUP_ORDER.filter((g) => byGroup.has(g)).map((g) => ({ group: g, rows: byGroup.get(g)! })), total: rest.length };
  }, [rows, showAll]);

  const searchKeys = shortcutKeys(SHORTCUTS.find((s) => s.id === 'search')!).join('+');

  if (collapsed) {
    return (
      <nav aria-label={t('nav.primary')} data-testid="sidebar" data-collapsed="true" className="border-line bg-surface-2 flex h-full w-rail shrink-0 flex-col items-center gap-1 border-r py-2">
        <IconButton label={t('nav.expand')} onClick={shell.toggleSidebar} data-testid="sidebar-toggle">
          <PanelLeftOpen size={18} aria-hidden />
        </IconButton>
        <Link href="/" aria-label={t('nav.newChat')} title={t('nav.newChat')} className={cn(ITEM, 'size-control justify-center px-0')} data-testid="nav-new-chat">
          <SquarePen size={18} aria-hidden />
        </Link>
        <IconButton label={t('nav.searchHint')} onClick={() => shell.setSearchOpen(true)} data-testid="nav-search">
          <Search size={18} aria-hidden />
        </IconButton>
        <div className="bg-line my-1 h-px w-6" />
        {NAV.map((item) => (
          <Link key={item.href} href={item.href} aria-label={t(item.label)} title={t(item.label)} aria-current={item.match(pathname) ? 'page' : undefined} className={cn(ITEM, 'size-control justify-center px-0', item.match(pathname) && ITEM_ACTIVE)} data-testid={item.testid}>
            {item.icon}
          </Link>
        ))}
        <div className="flex-1" />
        <Link href="/settings" aria-label={t('nav.settings')} title={t('nav.settings')} aria-current={pathname.startsWith('/settings') ? 'page' : undefined} className={cn(ITEM, 'size-control justify-center px-0', pathname.startsWith('/settings') && ITEM_ACTIVE)} data-testid="nav-settings">
          <Settings size={18} aria-hidden />
        </Link>
      </nav>
    );
  }

  return (
    <nav aria-label={t('nav.primary')} data-testid="sidebar" className="border-line bg-surface-2 flex h-full w-sidebar shrink-0 flex-col border-r">
      <div className="flex h-topbar shrink-0 items-center justify-between pr-2 pl-3">
        <Link href="/" onClick={onNavigate} aria-label="CortexChat">
          <Logo />
        </Link>
        <IconButton label={t('nav.collapse')} onClick={shell.toggleSidebar} className="hidden md:inline-flex" size="sm" data-testid="sidebar-toggle">
          <PanelLeftClose size={16} aria-hidden />
        </IconButton>
      </div>

      <div className="flex shrink-0 flex-col gap-0.5 px-2 pb-2">
        <Link href="/" onClick={onNavigate} className={cn(ITEM, 'text-fg border-line-strong bg-surface hover:bg-surface border font-medium')} data-testid="nav-new-chat">
          <SquarePen size={16} aria-hidden />
          {t('nav.newChat')}
        </Link>
        <button type="button" onClick={() => shell.setSearchOpen(true)} className={cn(ITEM, 'w-full justify-between')} data-testid="nav-search">
          <span className="flex items-center gap-2.5">
            <Search size={16} aria-hidden />
            {t('nav.search')}
          </span>
          <span className="text-fg-subtle hidden text-xs md:inline">{searchKeys}</span>
        </button>
        <Link href="/?temporary=1" onClick={onNavigate} title={t('nav.temporaryHint')} className={ITEM} data-testid="nav-temporary">
          <Clock size={16} aria-hidden />
          {t('nav.temporaryChat')}
        </Link>
      </div>

      <div className="border-line flex shrink-0 flex-col gap-0.5 border-t px-2 py-2">
        {NAV.map((item) => (
          <Link key={item.href} href={item.href} onClick={onNavigate} aria-current={item.match(pathname) ? 'page' : undefined} className={cn(ITEM, item.match(pathname) && ITEM_ACTIVE)} data-testid={item.testid}>
            {item.icon}
            {t(item.label)}
          </Link>
        ))}
      </div>

      <div className="border-line min-h-0 flex-1 overflow-y-auto border-t px-2 py-2" data-testid="conversation-list">
        {rows === null && (
          <div className="flex flex-col gap-2 px-2 py-1" aria-label={t('common.loading')}>
            <Skeleton className="h-4 w-3/4" />
            <Skeleton className="h-4 w-1/2" />
            <Skeleton className="h-4 w-2/3" />
          </div>
        )}
        {rows !== null && pinned.length === 0 && groups.length === 0 && <p className="text-fg-muted px-2 py-2 text-sm">{t('nav.noConversations')}</p>}

        {pinned.length > 0 && (
          <Group label={t('nav.pinned')}>
            {pinned.map((row) => (
              <ConversationRow key={row.id} row={row} active={row.id === activeId} renaming={renaming === row.id} setRenaming={setRenaming} patch={patch} remove={remove} onNavigate={onNavigate} />
            ))}
          </Group>
        )}
        {groups.map(({ group, rows: groupRows }) => (
          <Group key={group} label={t(`common.dateGroup.${group}`)}>
            {groupRows.map((row) => (
              <ConversationRow key={row.id} row={row} active={row.id === activeId} renaming={renaming === row.id} setRenaming={setRenaming} patch={patch} remove={remove} onNavigate={onNavigate} />
            ))}
          </Group>
        ))}
        {!showAll && total > FIRST_PAGE && (
          <button type="button" onClick={() => setShowAll(true)} className="text-accent-fg mt-1 px-2 py-1 text-sm underline underline-offset-2">
            {t('nav.showAll')} ({total})
          </button>
        )}
      </div>

      <div className="border-line shrink-0 border-t px-2 py-2">
        <Link href="/settings" onClick={onNavigate} aria-current={pathname.startsWith('/settings') ? 'page' : undefined} className={cn(ITEM, pathname.startsWith('/settings') && ITEM_ACTIVE)} data-testid="nav-settings">
          <Settings size={16} aria-hidden />
          {t('nav.settings')}
        </Link>
      </div>
    </nav>
  );
}

function Group({ label, children }: { label: string; children: ReactNode }) {
  return (
    <section className="mb-3 last:mb-0">
      <h2 className="text-fg-subtle px-2 pb-1 text-xs font-medium">{label}</h2>
      <ul className="flex flex-col gap-px">{children}</ul>
    </section>
  );
}

function ConversationRow({
  row,
  active,
  renaming,
  setRenaming,
  patch,
  remove,
  onNavigate,
}: {
  row: Row;
  active: boolean;
  renaming: boolean;
  setRenaming: (id: string | null) => void;
  patch: (id: string, body: Record<string, unknown>) => Promise<void>;
  remove: (row: Row) => Promise<void>;
  onNavigate: () => void;
}) {
  const { t } = useI18n();
  const title = row.title || t('nav.untitled');
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (renaming) input.current?.select();
  }, [renaming]);

  if (renaming) {
    const commit = () => {
      const next = input.current?.value.trim();
      setRenaming(null);
      if (next && next !== row.title) void patch(row.id, { title: next });
    };
    return (
      <li>
        <Input
          ref={input}
          defaultValue={title}
          aria-label={t('conversations.renameLabel')}
          maxLength={200}
          className="h-8"
          onBlur={commit}
          onKeyDown={(event) => {
            if (event.key === 'Enter') commit();
            if (event.key === 'Escape') setRenaming(null);
          }}
        />
      </li>
    );
  }

  return (
    // content-visibility lets the browser skip laying out rows that are scrolled out of view.
    <li className="group relative [contain-intrinsic-size:auto_2rem] [content-visibility:auto]" data-testid="conversation-row">
      <Link href={`/c/${row.id}`} onClick={onNavigate} aria-current={active ? 'page' : undefined} title={title} className={cn(ITEM, 'pr-8', active && ITEM_ACTIVE)}>
        {row.temporary && <Clock size={14} className="shrink-0" aria-label={t('nav.temporaryChat')} />}
        <span className="truncate">{title}</span>
      </Link>
      <div className="absolute top-1 right-1 opacity-0 group-focus-within:opacity-100 group-hover:opacity-100 has-[[data-state=open]]:opacity-100">
        <Menu
          align="start"
          trigger={
            <IconButton label={t('conversations.actionsFor', { title })} size="sm" className="size-6" data-testid="conversation-menu">
              <MoreHorizontal size={14} aria-hidden />
            </IconButton>
          }
        >
          <MenuItem icon={row.pinned ? <PinOff size={14} aria-hidden /> : <Pin size={14} aria-hidden />} onSelect={() => void patch(row.id, { pinned: !row.pinned })}>
            {row.pinned ? t('conversations.unpin') : t('conversations.pin')}
          </MenuItem>
          <MenuItem icon={<Pencil size={14} aria-hidden />} onSelect={() => setRenaming(row.id)}>
            {t('common.rename')}
          </MenuItem>
          {!row.temporary && (
            <MenuItem icon={<Archive size={14} aria-hidden />} onSelect={() => void patch(row.id, { archived: true })}>
              {t('conversations.archive')}
            </MenuItem>
          )}
          <MenuSeparator />
          <MenuItem danger icon={<Trash2 size={14} aria-hidden />} onSelect={() => void remove(row)} data-testid="conversation-delete">
            {t('common.delete')}
          </MenuItem>
        </Menu>
      </div>
    </li>
  );
}
