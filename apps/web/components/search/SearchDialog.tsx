'use client';

import { Bot, Clock, File, FileText, Folder, Library, Lightbulb, MessageSquare, Search, type LucideIcon } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { api } from '../../lib/client/api';
import type { ProjectRow } from '../../lib/client/memoryTypes';
import type { SearchHit, SearchResponse, SearchResultType } from '../../lib/client/types';
import type { MessageKey } from '../../lib/i18n';
import { useI18n } from '../../lib/i18n/client';
import { Button, Dialog, Input, Spinner, cn } from '../ui';

const TYPES: SearchResultType[] = ['conversation', 'message', 'memory', 'document', 'artifact', 'project', 'collection', 'task'];
const ICON: Record<SearchResultType, LucideIcon> = {
  conversation: MessageSquare,
  message: MessageSquare,
  project: Folder,
  memory: Lightbulb,
  document: FileText,
  collection: Library,
  task: Bot,
  artifact: File,
};
const PAGE = 5;

/** `text` with the `[start, end)` ranges the server matched wrapped in <mark>. */
function highlight(text: string, ranges: Array<[number, number]>): ReactNode {
  if (!ranges.length) return text;
  const out: ReactNode[] = [];
  let at = 0;
  for (const [start, end] of [...ranges].sort((a, b) => a[0] - b[0])) {
    if (start < at || end <= start || start >= text.length) continue;
    if (start > at) out.push(text.slice(at, start));
    out.push(
      <mark key={start} className="cc-hit">
        {text.slice(start, end)}
      </mark>,
    );
    at = end;
  }
  out.push(text.slice(at));
  return out;
}

interface Filters {
  types: SearchResultType[];
  project: string;
  from: string;
  to: string;
  archived: boolean;
  semantic: boolean;
}

const NO_FILTERS: Filters = { types: [], project: '', from: '', to: '', archived: false, semantic: false };

function params(text: string, f: Filters, extra: Record<string, string> = {}): string {
  const p = new URLSearchParams({ q: text, limit: String(PAGE), ...extra });
  if (f.types.length && !extra.types) p.set('types', f.types.join(','));
  if (f.project) p.set('project', f.project);
  if (f.from) p.set('from', f.from);
  if (f.to) p.set('to', f.to);
  if (f.archived) p.set('archived', '1');
  if (f.semantic) p.set('semantic', '1');
  return p.toString();
}

/**
 * Search across conversations, memory, documents, files, projects and tasks.
 * Typing is debounced; each request replaces the previous one. Results are
 * grouped by kind, matched words are marked, and the arrow keys move
 * between results.
 */
export function SearchDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const { t, fmt } = useI18n();
  const router = useRouter();
  const [query, setQuery] = useState('');
  const [filters, setFilters] = useState<Filters>(NO_FILTERS);
  const [showFilters, setShowFilters] = useState(false);
  const [response, setResponse] = useState<SearchResponse | null>(null);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [active, setActive] = useState(0);
  const [projects, setProjects] = useState<ProjectRow[]>([]);
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) {
      setQuery('');
      setResponse(null);
      setFailed(false);
      return;
    }
    api<{ projects: ProjectRow[] }>('/api/projects')
      .then((r) => setProjects(r.projects))
      .catch(() => undefined); // the project filter is then empty
  }, [open]);

  useEffect(() => {
    const text = query.trim();
    if (text.length < 2) {
      setResponse(null);
      setBusy(false);
      setFailed(false);
      return;
    }
    const controller = new AbortController();
    setBusy(true);
    const timer = setTimeout(async () => {
      try {
        const body = await api<SearchResponse>(`/api/search?${params(text, filters)}`, { signal: controller.signal });
        if (controller.signal.aborted) return;
        setResponse(body);
        setFailed(false);
        setActive(0);
      } catch {
        if (!controller.signal.aborted) setFailed(true);
      } finally {
        if (!controller.signal.aborted) setBusy(false);
      }
    }, 200);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [query, filters]);

  const groups = useMemo(() => TYPES.flatMap((type) => (response?.results[type]?.items.length ? [{ type, ...response.results[type]! }] : [])), [response]);
  const flat = useMemo(() => groups.flatMap((g) => g.items), [groups]);

  async function more(type: SearchResultType) {
    if (!response) return;
    const have = response.results[type]?.items.length ?? 0;
    try {
      const body = await api<SearchResponse>(`/api/search?${params(query.trim(), filters, { types: type, offset: String(have), limit: '10' })}`);
      const next = body.results[type];
      if (!next) return;
      setResponse((prev) => (prev ? { ...prev, results: { ...prev.results, [type]: { items: [...(prev.results[type]?.items ?? []), ...next.items], hasMore: next.hasMore } } } : prev));
    } catch {
      setFailed(true);
    }
  }

  function go(hit: SearchHit) {
    onOpenChange(false);
    router.push(hit.href);
  }

  function onKeyDown(event: KeyboardEvent) {
    if (!flat.length) return;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      const next = (active + (event.key === 'ArrowDown' ? 1 : -1) + flat.length) % flat.length;
      setActive(next);
      listRef.current?.querySelector(`[data-index="${next}"]`)?.scrollIntoView({ block: 'nearest' });
    } else if (event.key === 'Enter' && flat[active]) {
      event.preventDefault();
      go(flat[active]);
    }
  }

  const toggleType = (type: SearchResultType) => setFilters((f) => ({ ...f, types: f.types.includes(type) ? f.types.filter((x) => x !== type) : [...f.types, type] }));
  const filterCount = filters.types.length + (filters.project ? 1 : 0) + (filters.from || filters.to ? 1 : 0) + (filters.archived ? 1 : 0) + (filters.semantic ? 1 : 0);
  let index = -1;

  return (
    <Dialog open={open} onOpenChange={onOpenChange} title={t('search.title')} size="lg" data-testid="search-dialog">
      <div onKeyDown={onKeyDown}>
        <div className="flex gap-2">
          <div className="relative min-w-0 flex-1">
            <Search size={16} className="text-fg-subtle pointer-events-none absolute top-1/2 left-3 -translate-y-1/2" aria-hidden />
            <Input
              autoFocus
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder={t('search.placeholder')}
              aria-label={t('search.title')}
              aria-controls="search-results"
              aria-activedescendant={flat.length ? `search-hit-${active}` : undefined}
              className="pl-9"
              data-testid="search-input"
            />
            {busy && <Spinner size={14} className="text-fg-subtle absolute top-1/2 right-3 -translate-y-1/2" />}
          </div>
          <Button variant="secondary" onClick={() => setShowFilters((v) => !v)} aria-expanded={showFilters} data-testid="search-filters-toggle">
            {filterCount ? t('search.filtersOn', { count: filterCount }) : t('search.filters')}
          </Button>
        </div>

        {showFilters && (
          <div className="border-line mt-2 space-y-2 rounded-md border p-2 text-sm" data-testid="search-filters">
            <div className="flex flex-wrap gap-1" role="group" aria-label={t('search.kinds')}>
              {TYPES.map((type) => (
                <button key={type} type="button" aria-pressed={filters.types.includes(type)} onClick={() => toggleType(type)} className={cn('border-line rounded-full border px-2 py-0.5 text-xs', filters.types.includes(type) ? 'bg-accent text-fg-on-accent border-accent' : 'text-fg-muted hover:bg-surface-2')}>
                  {t(`search.type.${type}` as MessageKey)}
                </button>
              ))}
            </div>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
              <label className="text-fg-muted flex items-center gap-1">
                {t('search.project')}
                <select value={filters.project} onChange={(e) => setFilters((f) => ({ ...f, project: e.target.value }))} className="border-line bg-surface text-fg h-7 rounded-md border px-1">
                  <option value="">{t('common.all')}</option>
                  {projects.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
              </label>
              <label className="text-fg-muted flex items-center gap-1">
                {t('search.from')}
                <input type="date" value={filters.from} onChange={(e) => setFilters((f) => ({ ...f, from: e.target.value }))} className="border-line bg-surface text-fg h-7 rounded-md border px-1" />
              </label>
              <label className="text-fg-muted flex items-center gap-1">
                {t('search.to')}
                <input type="date" value={filters.to} onChange={(e) => setFilters((f) => ({ ...f, to: e.target.value }))} className="border-line bg-surface text-fg h-7 rounded-md border px-1" />
              </label>
              <label className="text-fg-muted flex items-center gap-1">
                <input type="checkbox" className="accent-accent" checked={filters.archived} onChange={(e) => setFilters((f) => ({ ...f, archived: e.target.checked }))} />
                {t('search.archived')}
              </label>
              <label className="text-fg-muted flex items-center gap-1" title={t('search.semanticHint')}>
                <input type="checkbox" className="accent-accent" checked={filters.semantic} onChange={(e) => setFilters((f) => ({ ...f, semantic: e.target.checked }))} />
                {t('search.semantic')}
              </label>
              {filterCount > 0 && (
                <button type="button" className="text-accent-fg text-xs underline" onClick={() => setFilters(NO_FILTERS)}>
                  {t('search.clear')}
                </button>
              )}
            </div>
          </div>
        )}

        <div ref={listRef} id="search-results" className="mt-3 max-h-[60vh] min-h-24 overflow-y-auto" aria-live="polite" data-testid="search-results">
          {query.trim().length < 2 && <p className="text-fg-muted px-1 text-sm">{t('search.hint')}</p>}
          {failed && <p className="text-danger px-1 text-sm">{t('search.failed')}</p>}
          {response && !failed && flat.length === 0 && !busy && <p className="text-fg-muted px-1 text-sm">{t('search.none')}</p>}
          {response && filters.semantic && !response.semantic && flat.length > 0 && <p className="text-fg-subtle px-1 pb-1 text-xs">{t('search.semanticOff')}</p>}
          {groups.map((group) => {
            const Icon = ICON[group.type];
            return (
              <section key={group.type} className="mb-2" aria-label={t(`search.type.${group.type}` as MessageKey)}>
                <h3 className="text-fg-subtle px-2 pt-1 pb-0.5 text-xs font-semibold uppercase">{t(`search.type.${group.type}` as MessageKey)}</h3>
                <ul role="listbox" aria-label={t(`search.type.${group.type}` as MessageKey)}>
                  {group.items.map((hit) => {
                    index += 1;
                    const i = index;
                    return (
                      <li key={`${hit.type}:${hit.id}`} id={`search-hit-${i}`} role="option" aria-selected={i === active} data-index={i} data-testid="search-hit" data-type={hit.type}>
                        <button type="button" onMouseMove={() => setActive(i)} onClick={() => go(hit)} className={cn('flex w-full items-start gap-2 rounded-md px-2 py-1.5 text-left', i === active ? 'bg-surface-2' : 'hover:bg-surface-2')}>
                          <Icon size={15} className="text-fg-subtle mt-0.5 shrink-0" aria-hidden />
                          <span className="min-w-0 flex-1">
                            <span className="text-fg block truncate text-sm font-medium">{hit.title}</span>
                            {hit.snippet && <span className="text-fg-muted line-clamp-2 block text-sm">{highlight(hit.snippet, hit.ranges)}</span>}
                          </span>
                          {hit.at > 0 && (
                            <span className="text-fg-subtle flex shrink-0 items-center gap-1 text-xs">
                              <Clock size={11} aria-hidden />
                              {fmt.relative(hit.at)}
                            </span>
                          )}
                        </button>
                      </li>
                    );
                  })}
                </ul>
                {group.hasMore && (
                  <button type="button" className="text-accent-fg px-2 text-xs underline" onClick={() => void more(group.type)} data-testid="search-more">
                    {t('search.more')}
                  </button>
                )}
              </section>
            );
          })}
        </div>
        {response && flat.length > 0 && <p className="text-fg-subtle mt-2 px-1 text-xs">{t('search.keys')}</p>}
      </div>
    </Dialog>
  );
}
