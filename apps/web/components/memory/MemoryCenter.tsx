'use client';

import {
  AlertTriangle,
  ChevronLeft,
  ChevronRight,
  Download,
  FolderKanban,
  MoreHorizontal,
  Pin,
  Plus,
  RefreshCw,
  Search,
  ShieldAlert,
  Sparkles,
  Upload,
  Wand2,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../../lib/client/api';
import {
  KINDS,
  type Kind,
  type MemoryList,
  type MemoryRow,
  type MemoryStatus,
  type ProjectRow,
} from '../../lib/client/memoryTypes';
import type { MessageKey } from '../../lib/i18n';
import { useI18n } from '../../lib/i18n/client';
import {
  Badge,
  Button,
  cn,
  EmptyState,
  ErrorNotice,
  IconButton,
  Input,
  Menu,
  MenuItem,
  MenuSeparator,
  Notice,
  Page,
  PageHeader,
  Select,
  Skeleton,
  TabPanel,
  Tabs,
  useToast,
} from '../ui';
import { AddMemoryDialog } from './AddMemoryDialog';
import { MemoryDetailPanel } from './MemoryDetailPanel';
import { MemoryLearning } from './MemoryLearning';
import { MemoryMaintenance, useMemoryImport } from './MemoryMaintenance';
import { ProvenanceBadge, ProvenanceLegend } from './ProvenanceBadge';
import { provenanceOf } from './provenance';

type View =
  'current' | 'unconfirmed' | 'pending' | 'conflicts' | 'pinned' | 'superseded' | 'archived';
type Tab = 'memories' | 'learning' | 'maintenance';

/** Each view is a query on the existing list endpoint. */
const VIEWS: Array<{ id: View; query: string }> = [
  { id: 'current', query: 'status=current' },
  { id: 'unconfirmed', query: 'status=current&confirmation=unconfirmed' },
  { id: 'pending', query: 'status=current&confirmation=pending' },
  { id: 'conflicts', query: 'status=current&conflicts=true' },
  { id: 'pinned', query: 'status=current&pinned=true' },
  { id: 'superseded', query: 'status=superseded' },
  { id: 'archived', query: 'status=archived,merged' },
];

const PAGE = 50;

export function MemoryCenter() {
  const { t, fmt } = useI18n();
  const toast = useToast();
  const [tab, setTab] = useState<Tab>('memories');
  const [list, setList] = useState<MemoryList | undefined>();
  const [status, setStatus] = useState<MemoryStatus | undefined>();
  const [projects, setProjects] = useState<ProjectRow[]>([]);
  const [view, setView] = useState<View>('current');
  const [search, setSearch] = useState('');
  const [query, setQuery] = useState('');
  const [kind, setKind] = useState<Kind | ''>('');
  const [project, setProject] = useState('');
  const [offset, setOffset] = useState(0);
  const [selected, setSelected] = useState<string | undefined>();
  const [error, setError] = useState<unknown>();
  const [adding, setAdding] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  const loadList = useCallback(async () => {
    const params = [VIEWS.find((v) => v.id === view)!.query, `limit=${PAGE}`, `offset=${offset}`];
    if (query) params.push(`q=${encodeURIComponent(query)}`);
    if (kind) params.push(`kind=${kind}`);
    if (project) params.push(`project=${encodeURIComponent(project)}`);
    try {
      setList(await api<MemoryList>(`/api/memory?${params.join('&')}`));
      setError(undefined);
    } catch (e) {
      setError(e);
    }
  }, [view, query, kind, project, offset]);

  const loadStatus = useCallback(async () => {
    try {
      const [s, p] = await Promise.all([
        api<MemoryStatus>('/api/memory/status'),
        api<{ projects: ProjectRow[] }>('/api/projects?archived=true'),
      ]);
      setStatus(s);
      setProjects(p.projects);
    } catch {
      // The list shows its own error; the status is secondary.
    }
  }, []);

  useEffect(() => {
    void loadList();
  }, [loadList]);
  useEffect(() => {
    void loadStatus();
  }, [loadStatus]);

  // Deep links: /memory#<id> opens that memory; /memory?project=<id> filters by project.
  useEffect(() => {
    const id = decodeURIComponent(window.location.hash.slice(1));
    if (id) setSelected(id);
    const p = new URLSearchParams(window.location.search).get('project');
    if (p) setProject(p.slice(0, 100));
  }, []);

  const select = (id: string | undefined) => setSelected(id);

  // On a narrow screen the details replace the list: bring them into view.
  useEffect(() => {
    if (
      !selected ||
      typeof window.matchMedia !== 'function' ||
      !window.matchMedia('(max-width: 1023px)').matches
    )
      return;
    const timer = setTimeout(
      () => document.getElementById('memory-detail-pane')?.scrollIntoView({ block: 'start' }),
      50,
    );
    return () => clearTimeout(timer);
  }, [selected]);

  const refresh = useCallback(() => {
    void loadList();
    void loadStatus();
  }, [loadList, loadStatus]);

  const importFile = useMemoryImport(refresh);

  /** Runs a maintenance action and reports the outcome as a toast. */
  const run = useCallback(
    async (action: () => Promise<string | undefined>) => {
      try {
        const message = await action();
        if (message) toast({ tone: 'success', message });
      } catch (e) {
        setError(e);
      }
      refresh();
    },
    [refresh, toast],
  );

  const s = status?.settings;
  const readOnly = s ? s.mode !== 'normal' : false;
  const counts = status?.counts;
  const filtered = Boolean(query || kind || project);
  const countFor = (v: View): number | undefined =>
    !counts ? undefined : v === 'unconfirmed' || v === 'pinned' ? undefined : counts[v];
  const failedJobs = status?.maintenance.jobs.filter((j) => j.failed > 0) ?? [];

  const clearFilters = () => {
    setSearch('');
    setQuery('');
    setKind('');
    setProject('');
    setOffset(0);
  };

  const stats: Array<{ id: View | 'forgotten'; value: number | undefined }> = [
    { id: 'current', value: counts?.current },
    { id: 'pending', value: counts?.pending },
    { id: 'conflicts', value: counts?.conflicts },
    { id: 'superseded', value: counts?.superseded },
    { id: 'archived', value: counts?.archived },
    { id: 'forgotten', value: status?.forgotten },
  ];

  return (
    <Page width="wide">
      <div data-testid="memory-center">
        <PageHeader
          title={t('memory.title')}
          description={t('memory.intro')}
          actions={
            <>
              <Button
                variant="primary"
                icon={<Plus size={16} aria-hidden />}
                onClick={() => setAdding(true)}
                disabled={readOnly}
                title={readOnly ? t('memory.add.disabled') : undefined}
                data-testid="memory-add"
              >
                {t('memory.actions.add')}
              </Button>
              <Menu
                align="end"
                trigger={
                  <IconButton
                    label={t('memory.actions.more')}
                    variant="secondary"
                    data-testid="memory-more"
                  >
                    <MoreHorizontal size={16} aria-hidden />
                  </IconButton>
                }
              >
                <MenuItem
                  icon={<Download size={15} aria-hidden />}
                  onSelect={() => window.location.assign('/api/memory/export')}
                >
                  {t('memory.actions.export')}
                </MenuItem>
                <MenuItem
                  icon={<Upload size={15} aria-hidden />}
                  disabled={readOnly}
                  onSelect={() => fileRef.current?.click()}
                >
                  {t('memory.actions.import')}
                </MenuItem>
                <MenuSeparator />
                <MenuItem
                  icon={<Wand2 size={15} aria-hidden />}
                  disabled={s?.mode === 'disabled'}
                  onSelect={() =>
                    void run(async () => {
                      await api('/api/memory/status', {
                        method: 'POST',
                        body: { action: 'consolidate' },
                      });
                      return t('memory.maintenance.tidyQueued');
                    })
                  }
                >
                  {t('memory.actions.tidy')}
                </MenuItem>
                <MenuItem
                  icon={<RefreshCw size={15} aria-hidden />}
                  onSelect={() =>
                    void run(async () => {
                      await api('/api/memory/index', { method: 'POST', body: {} });
                      return t('memory.maintenance.indexQueued');
                    })
                  }
                >
                  {t('memory.actions.rebuild')}
                </MenuItem>
              </Menu>
              <input
                ref={fileRef}
                type="file"
                accept="application/json,.json"
                className="hidden"
                aria-label={t('memory.maintenance.importLabel')}
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  e.target.value = '';
                  if (file) void importFile(file);
                }}
              />
            </>
          }
        />

        <div aria-live="polite" className="mb-4 flex flex-col gap-2 empty:hidden">
          {s && s.mode !== 'normal' && (
            <Notice
              tone="warning"
              data-testid="memory-mode-notice"
              actions={
                <Button size="sm" onClick={() => setTab('learning')}>
                  {t('memory.changeMode')}
                </Button>
              }
            >
              {s.mode === 'disabled' ? t('memory.modeOff') : t('memory.modeReadOnly')}
            </Notice>
          )}
          {failedJobs.length > 0 && (
            <Notice
              tone="warning"
              actions={
                <Button size="sm" onClick={() => setTab('maintenance')}>
                  {t('memory.tabs.maintenance')}
                </Button>
              }
            >
              {failedJobs
                .map((j) => t(`memory.maintenance.jobs.${j.type}` as MessageKey))
                .join(' · ')}{' '}
              —{' '}
              {t('memory.maintenance.failed', {
                count: failedJobs.reduce((n, j) => n + j.failed, 0),
              })}
            </Notice>
          )}
          {error !== undefined && <ErrorNotice error={error} onRetry={refresh} />}
        </div>

        <ul
          aria-label={t('memory.stats.label')}
          className="mb-5 grid grid-cols-3 gap-2 lg:grid-cols-6"
          data-testid="memory-status"
        >
          {stats.map((stat) => (
            <li key={stat.id}>
              <button
                type="button"
                onClick={() => {
                  if (stat.id === 'forgotten') setTab('maintenance');
                  else {
                    setTab('memories');
                    setView(stat.id);
                    setOffset(0);
                  }
                }}
                className={cn(
                  'border-line bg-surface hover:bg-surface-2 flex h-full w-full flex-col items-start justify-between gap-0.5 rounded-lg border px-2.5 py-2 text-left sm:px-3',
                  stat.id !== 'forgotten' &&
                    tab === 'memories' &&
                    view === stat.id &&
                    'border-accent',
                  stat.id === 'conflicts' && (stat.value ?? 0) > 0 && 'border-warning/60',
                )}
              >
                <span className="text-fg-muted text-xs leading-tight">
                  {t(`memory.stats.${stat.id}` as MessageKey)}
                </span>
                <span className="text-fg text-md font-semibold tabular-nums sm:text-lg">
                  {stat.value === undefined ? '–' : fmt.number(stat.value)}
                </span>
              </button>
            </li>
          ))}
        </ul>

        <Tabs
          value={tab}
          onChange={setTab}
          label={t('memory.tabs.label')}
          items={[
            { value: 'memories', label: t('memory.tabs.memories') },
            { value: 'learning', label: t('memory.tabs.learning') },
            { value: 'maintenance', label: t('memory.tabs.maintenance') },
          ]}
        >
          <TabPanel value="memories">
            <div className={cn('flex flex-col gap-3', selected && 'hidden lg:flex')}>
              <div
                role="group"
                aria-label={t('memory.views.label')}
                className="flex flex-wrap gap-1.5"
                data-testid="memory-views"
              >
                {VIEWS.map((v) => {
                  const n = countFor(v.id);
                  const active = view === v.id;
                  return (
                    <button
                      key={v.id}
                      type="button"
                      aria-pressed={active}
                      title={t(`memory.views.${v.id}Hint` as MessageKey)}
                      onClick={() => {
                        setView(v.id);
                        setOffset(0);
                      }}
                      className={cn(
                        'border-line-strong text-fg-muted hover:bg-surface-2 hover:text-fg inline-flex h-control-sm items-center gap-1.5 rounded-full border px-3 text-sm font-medium',
                        active && 'bg-accent-soft text-accent-fg border-accent',
                      )}
                    >
                      {t(`memory.views.${v.id}` as MessageKey)}
                      {n !== undefined && (
                        <span className="tabular-nums opacity-80">{fmt.number(n)}</span>
                      )}
                    </button>
                  );
                })}
              </div>
              <p className="text-fg-muted text-sm">{t(`memory.views.${view}Hint` as MessageKey)}</p>

              <form
                role="search"
                className="flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center"
                onSubmit={(e) => {
                  e.preventDefault();
                  setOffset(0);
                  setQuery(search.trim());
                }}
              >
                <div className="relative min-w-0 sm:min-w-64 sm:flex-1">
                  <Search
                    size={15}
                    aria-hidden
                    className="text-fg-subtle pointer-events-none absolute top-1/2 left-3 -translate-y-1/2"
                  />
                  <Input
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    placeholder={t('memory.filters.search')}
                    aria-label={t('memory.filters.searchLabel')}
                    className="pl-9"
                    type="search"
                    data-testid="memory-search"
                  />
                </div>
                <Select
                  value={kind}
                  onChange={(e) => {
                    setKind(e.target.value as Kind | '');
                    setOffset(0);
                  }}
                  aria-label={t('memory.filters.kind')}
                  className="sm:w-48"
                >
                  <option value="">{t('memory.filters.allKinds')}</option>
                  {KINDS.map((k) => (
                    <option key={k} value={k}>
                      {t(`memory.kinds.${k}` as MessageKey)}
                    </option>
                  ))}
                </Select>
                <Select
                  value={project}
                  onChange={(e) => {
                    setProject(e.target.value);
                    setOffset(0);
                  }}
                  aria-label={t('memory.filters.project')}
                  className="sm:w-52"
                  data-testid="memory-project-filter"
                >
                  <option value="">{t('memory.filters.allProjects')}</option>
                  <option value="none">{t('memory.filters.noProject')}</option>
                  {projects.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </Select>
                <div className="flex gap-2">
                  <Button type="submit" icon={<Search size={15} aria-hidden />}>
                    {t('common.search')}
                  </Button>
                  {filtered && (
                    <Button
                      variant="ghost"
                      icon={<X size={15} aria-hidden />}
                      onClick={clearFilters}
                    >
                      {t('memory.filters.clear')}
                    </Button>
                  )}
                </div>
              </form>
              <ProvenanceLegend />
            </div>

            <div className="mt-4 grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,26rem)] xl:grid-cols-[minmax(0,1fr)_minmax(0,30rem)]">
              <div className={cn('min-w-0', selected && 'hidden lg:block')}>
                <MemoryListView
                  list={list}
                  error={error}
                  selected={selected}
                  onSelect={select}
                  filtered={filtered}
                  view={view}
                  offset={offset}
                  setOffset={setOffset}
                  onAdd={readOnly ? undefined : () => setAdding(true)}
                />
              </div>
              <aside
                id="memory-detail-pane"
                aria-label={t('memory.detail.label')}
                className={cn(
                  'min-w-0 scroll-mt-4',
                  selected ? 'min-h-dvh lg:min-h-0' : 'hidden lg:block',
                )}
              >
                <div className="border-line bg-surface rounded-lg border lg:sticky lg:top-4 lg:max-h-[calc(100dvh-8rem)] lg:overflow-y-auto">
                  {selected ? (
                    <MemoryDetailPanel
                      id={selected}
                      projects={projects}
                      readOnly={false}
                      onChanged={refresh}
                      onClose={() => select(undefined)}
                      onOpen={select}
                    />
                  ) : (
                    <p className="text-fg-muted p-4 text-sm">{t('memory.list.selectHint')}</p>
                  )}
                </div>
              </aside>
            </div>
          </TabPanel>

          <TabPanel value="learning">
            <MemoryLearning onChanged={refresh} />
          </TabPanel>

          <TabPanel value="maintenance">
            <MemoryMaintenance
              status={status}
              readOnly={readOnly}
              run={run}
              onImport={() => fileRef.current?.click()}
            />
          </TabPanel>
        </Tabs>

        <AddMemoryDialog
          open={adding}
          onOpenChange={setAdding}
          projects={projects}
          defaultProjectId={project && project !== 'none' ? project : ''}
          onSaved={(message) => {
            toast({ tone: 'success', message });
            refresh();
          }}
        />
      </div>
    </Page>
  );
}

function MemoryListView({
  list,
  error,
  selected,
  onSelect,
  filtered,
  view,
  offset,
  setOffset,
  onAdd,
}: {
  list: MemoryList | undefined;
  error: unknown;
  selected: string | undefined;
  onSelect: (id: string) => void;
  filtered: boolean;
  view: View;
  offset: number;
  setOffset: (n: number) => void;
  onAdd: (() => void) | undefined;
}) {
  const { t, fmt } = useI18n();
  if (!list) {
    if (error !== undefined) return null;
    return (
      <div className="flex flex-col gap-2" aria-busy="true" aria-label={t('memory.list.loading')}>
        {[0, 1, 2, 3].map((i) => (
          <Skeleton key={i} className="h-20 w-full rounded-lg" />
        ))}
      </div>
    );
  }
  if (list.items.length === 0) {
    return (
      <div className="border-line rounded-lg border border-dashed">
        <EmptyState
          icon={<Sparkles size={28} aria-hidden />}
          title={
            filtered
              ? t('memory.list.emptyFiltered')
              : view === 'current'
                ? t('memory.list.empty')
                : t('memory.list.emptyView')
          }
          action={
            !filtered && view === 'current' && onAdd ? (
              <Button variant="primary" icon={<Plus size={16} aria-hidden />} onClick={onAdd}>
                {t('memory.actions.add')}
              </Button>
            ) : undefined
          }
        >
          {!filtered && view === 'current' ? t('memory.list.emptyHint') : undefined}
        </EmptyState>
      </div>
    );
  }
  return (
    <>
      <ul
        aria-label={t('memory.list.label')}
        className="flex flex-col gap-2"
        data-testid="memory-list"
      >
        {list.items.map((m) => (
          <li key={m.id}>
            <MemoryCard m={m} active={selected === m.id} onSelect={() => onSelect(m.id)} />
          </li>
        ))}
      </ul>
      {list.total > PAGE && (
        <nav
          aria-label={t('memory.list.label')}
          className="text-fg-muted mt-3 flex items-center justify-between gap-2 text-sm"
        >
          <IconButton
            label={t('memory.list.previous')}
            variant="secondary"
            size="sm"
            disabled={offset === 0}
            onClick={() => setOffset(Math.max(offset - PAGE, 0))}
          >
            <ChevronLeft size={16} aria-hidden />
          </IconButton>
          <span className="tabular-nums">
            {t('memory.list.range', {
              from: fmt.number(offset + 1),
              to: fmt.number(Math.min(offset + PAGE, list.total)),
              total: fmt.number(list.total),
            })}
          </span>
          <IconButton
            label={t('memory.list.next')}
            variant="secondary"
            size="sm"
            disabled={offset + PAGE >= list.total}
            onClick={() => setOffset(offset + PAGE)}
          >
            <ChevronRight size={16} aria-hidden />
          </IconButton>
        </nav>
      )}
    </>
  );
}

function MemoryCard({
  m,
  active,
  onSelect,
}: {
  m: MemoryRow;
  active: boolean;
  onSelect: () => void;
}) {
  const { t, fmt } = useI18n();
  const live = m.status === 'current';
  return (
    <button
      type="button"
      onClick={onSelect}
      aria-current={active ? 'true' : undefined}
      className={cn(
        'border-line bg-surface hover:bg-surface-2 block w-full rounded-lg border px-3 py-2.5 text-left',
        active && 'border-accent bg-accent-soft/40',
      )}
      data-testid="memory-item"
    >
      <span className="flex flex-wrap items-center gap-1.5">
        <ProvenanceBadge id={provenanceOf(m)} />
        <Badge>{t(`memory.kinds.${m.kind}` as MessageKey)}</Badge>
        {m.conflictWith && (
          <Badge tone="danger" icon={<AlertTriangle size={12} aria-hidden />}>
            {t('memory.flags.contradiction')}
          </Badge>
        )}
        {m.pinned && <Badge icon={<Pin size={12} aria-hidden />}>{t('memory.flags.pinned')}</Badge>}
        {m.sensitivity !== 'normal' && (
          <Badge
            tone="warning"
            icon={<ShieldAlert size={12} aria-hidden />}
            title={t('memory.flags.sensitiveHint')}
          >
            {t('memory.flags.sensitive')}
          </Badge>
        )}
      </span>
      <span
        className={cn(
          'mt-1.5 line-clamp-3 block text-base break-words',
          live ? 'text-fg' : 'text-fg-muted',
        )}
      >
        {m.content}
      </span>
      <span className="text-fg-muted mt-1 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs">
        {m.projectName && (
          <span className="inline-flex min-w-0 items-center gap-1">
            <FolderKanban size={12} aria-hidden />
            <span className="truncate">{m.projectName}</span>
          </span>
        )}
        {m.kind === 'task' && (
          <span>{t(`memory.detail.taskStates.${m.taskState ?? 'open'}` as MessageKey)}</span>
        )}
        {m.createdBy === 'extraction' && <span>{t('memory.flags.auto')}</span>}
        <span>{fmt.relative(m.updatedAt)}</span>
      </span>
    </button>
  );
}
