'use client';

import {
  AlertTriangle,
  Ban,
  CheckCircle2,
  ExternalLink,
  Loader2,
  Search,
  XCircle,
} from 'lucide-react';
import { Fragment, useState } from 'react';
import type { ResearchSourceRow, StepRow } from '../../lib/client/agentTypes';
import type { MessageKey } from '../../lib/i18n';
import { useI18n } from '../../lib/i18n/client';
import { Badge, Card, type Tone } from '../ui';
import { entryFor, searchResultCount, splitMarkers, stepArg, type ReportEntry } from './agentView';

export interface ResearchState {
  limits: { maxSearches: number; maxSources: number };
  searches: number;
  sources: Array<
    ResearchSourceRow & { reliability: { tier: string; reasons: string[]; stale?: boolean } }
  >;
}

const TIER_TONE: Record<string, Tone> = {
  official: 'success',
  primary: 'info',
  reference: 'info',
  news: 'neutral',
  community: 'neutral',
  unknown: 'neutral',
};

const SEARCH_STATUS: Partial<
  Record<StepRow['status'], { key: MessageKey; tone: Tone; icon: typeof CheckCircle2 }>
> = {
  ok: { key: 'research.searches.sent', tone: 'success', icon: CheckCircle2 },
  denied: { key: 'research.searches.notSent', tone: 'warning', icon: Ban },
  error: { key: 'research.searches.failed', tone: 'danger', icon: XCircle },
  failed: { key: 'research.searches.failed', tone: 'danger', icon: XCircle },
  running: { key: 'research.searches.running', tone: 'info', icon: Loader2 },
  pending: { key: 'research.searches.running', tone: 'info', icon: Loader2 },
  cancelled: { key: 'research.searches.stopped', tone: 'neutral', icon: Ban },
  unknown: { key: 'research.searches.stopped', tone: 'warning', icon: AlertTriangle },
};

/**
 * What a research task sent and retrieved: counts against its limits, each
 * search, what was left out, and every page it read. Addresses are text and
 * open in a new tab only when clicked; nothing from a page is rendered as HTML.
 */
export function ResearchPanel({
  state,
  steps,
  entries,
}: {
  state: ResearchState;
  steps: StepRow[];
  entries: readonly ReportEntry[];
}) {
  const { t, fmt } = useI18n();
  const [open, setOpen] = useState<string | undefined>();
  const searches = steps.filter((s) => s.kind === 'tool' && s.toolId === 'web_search');
  // In the order of the report's markers ([S1], [S2] …); pages the report does not list come last.
  const rank = (src: ResearchState['sources'][number]) =>
    entryFor(src, entries)?.n ?? Number.MAX_SAFE_INTEGER;
  const ordered = [...state.sources].sort((a, b) => rank(a) - rank(b) || a.n - b.n);
  const leftOut = steps.filter(
    (s) =>
      s.kind === 'tool' &&
      (s.toolId === 'web_search' || s.toolId === 'web_fetch') &&
      s.status === 'denied',
  );

  return (
    <section className="space-y-4" data-testid="research-panel" aria-labelledby="research-title">
      <Card>
        <h2 id="research-title" className="text-fg text-md font-semibold">
          {t('research.title')}
        </h2>
        <p className="text-fg mt-2 text-sm font-medium" data-testid="research-counts">
          {t('research.counts', {
            searches: state.searches,
            maxSearches: state.limits.maxSearches,
            sources: state.sources.length,
            maxSources: state.limits.maxSources,
          })}
        </p>
        <p className="text-fg-muted mt-1 text-xs">{t('research.limitsHint')}</p>

        <div className="border-line mt-4 border-t pt-4" data-testid="research-outbound">
          <h3 className="text-fg text-sm font-semibold">{t('research.privacy.title')}</h3>
          <p className="text-fg-muted mt-1 text-xs">{t('research.privacy.body')}</p>
          <p className="mt-1 text-sm">{t('research.privacy.notSent', { count: leftOut.length })}</p>
        </div>

        <div className="border-line mt-4 border-t pt-4">
          <h3 className="text-fg text-sm font-semibold">{t('research.searches.title')}</h3>
          {searches.length === 0 ? (
            <p className="text-fg-muted mt-1 text-sm">{t('research.searches.empty')}</p>
          ) : (
            <ul className="mt-2 space-y-2" data-testid="research-searches">
              {searches.map((step) => {
                const status = SEARCH_STATUS[step.status] ?? SEARCH_STATUS.unknown!;
                const Icon = status.icon;
                const count = step.status === 'ok' ? searchResultCount(step.result) : undefined;
                return (
                  <li
                    key={step.id}
                    className="flex flex-wrap items-start gap-2 text-sm"
                    data-testid="research-search"
                    data-status={step.status}
                  >
                    <Search size={14} aria-hidden className="text-fg-subtle mt-1 shrink-0" />
                    <span className="text-fg min-w-0 flex-1 break-words">
                      {stepArg(step, 'query') ?? step.summary}
                    </span>
                    <Badge tone={status.tone} icon={<Icon size={12} aria-hidden />}>
                      {t(status.key)}
                    </Badge>
                    {count !== undefined && (
                      <span className="text-fg-muted text-xs">
                        {t('research.searches.results', { count })}
                      </span>
                    )}
                    {step.status !== 'ok' && step.result && (
                      <span className="text-fg-muted basis-full pl-6 text-xs break-words" lang="en">
                        {step.result}
                      </span>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </Card>

      <Card>
        <h3 className="text-fg text-md font-semibold">{t('research.sources.title')}</h3>
        <p className="text-fg-muted mt-1 text-xs">{t('research.sources.untrusted')}</p>
        {state.sources.length === 0 ? (
          <p className="text-fg-muted mt-3 text-sm">{t('research.sources.empty')}</p>
        ) : (
          <ol className="mt-3 space-y-3" data-testid="research-sources">
            {ordered.map((src) => {
              const entry = entryFor(src, entries);
              const label = entry ? `S${entry.n}` : undefined;
              return (
                <li
                  key={src.id}
                  id={`source-${src.id}`}
                  className="border-line scroll-mt-4 rounded-md border p-3 text-sm"
                  data-testid="research-source"
                >
                  <div className="flex flex-wrap items-start gap-2">
                    <span className="bg-surface-2 text-fg-muted shrink-0 rounded-sm px-1.5 font-mono text-xs leading-5">
                      {label ?? `#${src.n}`}
                    </span>
                    <span className="text-fg min-w-0 flex-1 font-medium break-words">
                      {src.title || src.finalUrl}
                    </span>
                  </div>
                  <a
                    className="text-accent-fg mt-1 inline-flex max-w-full items-start gap-1 text-xs break-all hover:underline"
                    href={src.finalUrl}
                    target="_blank"
                    rel="noopener noreferrer nofollow"
                    title={t('research.sources.open')}
                  >
                    <span className="min-w-0">{src.finalUrl}</span>
                    <ExternalLink size={12} aria-hidden className="mt-0.5 shrink-0" />
                  </a>
                  <div className="mt-2 flex flex-wrap items-center gap-1.5">
                    <span title={src.reliability.reasons.join('; ')}>
                      <Badge tone={TIER_TONE[src.reliability.tier] ?? 'neutral'}>
                        {t(
                          `research.tier.${src.reliability.tier in TIER_TONE ? src.reliability.tier : 'unknown'}` as MessageKey,
                        )}
                      </Badge>
                    </span>
                    {src.reliability.stale && (
                      <Badge tone="warning">{t('research.sources.stale')}</Badge>
                    )}
                    {entry ? (
                      entry.cited ? (
                        <Badge tone="success" icon={<CheckCircle2 size={12} aria-hidden />}>
                          {t('research.sources.cited', { label: label! })}
                        </Badge>
                      ) : (
                        <Badge tone="neutral">
                          {t('research.sources.supplied', { label: label! })}
                        </Badge>
                      )
                    ) : entries.length > 0 ? (
                      <Badge tone="neutral">{t('research.sources.notInReport')}</Badge>
                    ) : null}
                  </div>
                  <p className="text-fg-muted mt-2 text-xs">
                    {/* The page's own date, as written; never guessed. ISO form so it reads the same in both languages. */}
                    {src.publishedAt
                      ? t('research.sources.published', { date: src.publishedAt.slice(0, 10) })
                      : t('research.sources.noDate')}
                    {' · '}
                    {t('research.sources.retrieved', { date: fmt.date(src.retrievedAt) })}
                    {src.author ? ` · ${t('research.sources.by', { author: src.author })}` : ''}
                  </p>
                  {src.query && (
                    <p className="text-fg-subtle mt-0.5 text-xs break-words">
                      {t('research.sources.foundBy', { query: src.query })}
                    </p>
                  )}
                  {src.flags.length > 0 && (
                    <p
                      className="text-warning mt-2 flex items-start gap-1.5 text-xs"
                      data-testid="research-flags"
                      title={t('research.sources.flagsHint')}
                    >
                      <AlertTriangle size={14} aria-hidden className="mt-px shrink-0" />
                      <span>
                        <span className="font-medium">{t('research.sources.flagged')}: </span>
                        <span lang="en">{src.flags.join(' · ')}</span>
                      </span>
                    </p>
                  )}
                  <button
                    type="button"
                    className="text-accent-fg mt-2 text-xs font-medium hover:underline"
                    aria-expanded={open === src.id}
                    onClick={() => setOpen(open === src.id ? undefined : src.id)}
                  >
                    {open === src.id
                      ? t('research.sources.hideExcerpt')
                      : t('research.sources.showExcerpt')}
                  </button>
                  {open === src.id && (
                    <pre className="border-line bg-code mt-1 max-h-48 overflow-auto rounded-md border p-2 text-xs whitespace-pre-wrap">
                      {src.excerpt}
                    </pre>
                  )}
                </li>
              );
            })}
          </ol>
        )}
      </Card>
    </section>
  );
}

/** The report text, with each citation marker linked to the page it stands for. */
export function ReportText({
  body,
  entries,
  sources,
}: {
  body: string;
  entries: readonly ReportEntry[];
  sources: ResearchState['sources'];
}) {
  const { t } = useI18n();
  return (
    <p className="text-fg text-sm leading-6 whitespace-pre-wrap" data-testid="agent-summary">
      {splitMarkers(body).map((part, i) => {
        if ('text' in part) return <Fragment key={i}>{part.text}</Fragment>;
        const entry = entries.find((e) => e.n === part.marker);
        const source = entry ? sources.find((s) => entryFor(s, [entry])) : undefined;
        const text = `[S${part.marker}]`;
        return source ? (
          <a
            key={i}
            href={`#source-${source.id}`}
            className="text-accent-fg bg-accent-soft rounded-xs px-0.5 font-mono text-xs no-underline hover:underline"
            title={t('research.report.citation', { label: `S${part.marker}` })}
          >
            {text}
          </a>
        ) : (
          <span key={i} className="font-mono text-xs">
            {text}
          </span>
        );
      })}
    </p>
  );
}
