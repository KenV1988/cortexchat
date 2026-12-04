'use client';

import { Search } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { useI18n } from '../../lib/i18n/client';
import { Dialog, Input, Spinner } from '../ui';

interface Hit {
  type: string;
  id: string;
  title: string;
  snippet?: string;
  href: string;
}

/** Search across the app. Typing is debounced; each request replaces the previous one. */
export function SearchDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const { t } = useI18n();
  const router = useRouter();
  const [query, setQuery] = useState('');
  const [hits, setHits] = useState<Hit[] | null>(null);
  const [busy, setBusy] = useState(false);
  const request = useRef<AbortController | null>(null);

  useEffect(() => {
    if (!open) {
      setQuery('');
      setHits(null);
    }
  }, [open]);

  useEffect(() => {
    const text = query.trim();
    request.current?.abort();
    if (text.length < 2) {
      setHits(null);
      setBusy(false);
      return;
    }
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    const timer = setTimeout(async () => {
      try {
        const res = await fetch(`/api/search?q=${encodeURIComponent(text)}&limit=8`, { signal: controller.signal });
        const body = res.ok ? ((await res.json()) as { results?: Hit[] }) : { results: [] };
        if (!controller.signal.aborted) setHits(body.results ?? []);
      } catch {
        if (!controller.signal.aborted) setHits([]);
      } finally {
        if (!controller.signal.aborted) setBusy(false);
      }
    }, 200);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [query]);

  return (
    <Dialog open={open} onOpenChange={onOpenChange} title={t('search.title')} size="lg" data-testid="search-dialog">
      <div className="relative">
        <Search size={16} className="text-fg-subtle pointer-events-none absolute top-1/2 left-3 -translate-y-1/2" aria-hidden />
        <Input autoFocus value={query} onChange={(event) => setQuery(event.target.value)} placeholder={t('search.placeholder')} aria-label={t('search.title')} className="pl-9" data-testid="search-input" />
        {busy && <Spinner size={14} className="text-fg-subtle absolute top-1/2 right-3 -translate-y-1/2" />}
      </div>
      <div className="mt-3 min-h-24" aria-live="polite">
        {hits === null && <p className="text-fg-muted px-1 text-sm">{t('search.hint')}</p>}
        {hits !== null && hits.length === 0 && !busy && <p className="text-fg-muted px-1 text-sm">{t('search.none')}</p>}
        {hits !== null && hits.length > 0 && (
          <ul className="flex flex-col gap-px" data-testid="search-results">
            {hits.map((hit) => (
              <li key={`${hit.type}:${hit.id}`}>
                <button
                  type="button"
                  className="hover:bg-surface-2 flex w-full flex-col items-start rounded-md px-2 py-1.5 text-left"
                  onClick={() => {
                    onOpenChange(false);
                    router.push(hit.href);
                  }}
                >
                  <span className="text-fg w-full truncate text-base">{hit.title}</span>
                  {hit.snippet && <span className="text-fg-muted line-clamp-2 w-full text-sm">{hit.snippet}</span>}
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </Dialog>
  );
}
