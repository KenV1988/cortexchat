'use client';

import { Check, ShieldAlert, X } from 'lucide-react';
import type { ApprovalRow, Scope } from '../../lib/client/agentTypes';
import type { MessageKey } from '../../lib/i18n';
import { useT } from '../../lib/i18n/client';
import { Badge, Button, cn } from '../ui';
import { commandLine, shortHash } from './agentView';

/** An approval as the API returns it; `argsHash` is the operation hash the answer is bound to. */
export type Approval = ApprovalRow & { argsHash?: string; stepId?: string };

/** A unified diff with added and removed lines marked. Plain text only; nothing in it is rendered as HTML. */
export function DiffView({ diff }: { diff: string }) {
  return (
    <pre
      className="border-line bg-code max-h-80 overflow-auto rounded-md border p-2 font-mono text-xs leading-5"
      data-testid="diff-view"
    >
      {diff.split('\n').map((line, i) => (
        <span
          key={i}
          className={cn(
            'block whitespace-pre',
            line.startsWith('+') && !line.startsWith('+++') && 'bg-success-soft text-success',
            line.startsWith('-') && !line.startsWith('---') && 'bg-danger-soft text-danger',
            line.startsWith('@@') && 'text-info',
          )}
        >
          {line || ' '}
        </span>
      ))}
    </pre>
  );
}

/**
 * One pending permission request: exactly what would happen, and the
 * answers the server offers for its category. The answer is sent as given;
 * the server binds it to the operation hash and narrows a scope the
 * category does not allow.
 */
export function ApprovalCard({
  approval,
  onAnswer,
  busy,
  tainted,
}: {
  approval: Approval;
  onAnswer: (decision: 'approved' | 'denied', scope: Scope) => void;
  busy: boolean;
  tainted: boolean;
}) {
  const t = useT();
  const p = approval.preview;
  const high = approval.category === 'high_impact';
  return (
    <article
      className={cn(
        'rounded-lg border p-4',
        high ? 'border-danger/50 bg-danger-soft' : 'border-warning/50 bg-warning-soft',
      )}
      data-testid="approval-card"
      aria-labelledby={`approval-${approval.id}`}
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <h3
          id={`approval-${approval.id}`}
          className="text-fg flex min-w-0 items-center gap-2 text-base font-semibold"
        >
          <ShieldAlert
            size={18}
            aria-hidden
            className={high ? 'text-danger shrink-0' : 'text-warning shrink-0'}
          />
          <span className="min-w-0 break-words">
            {t('permissions.request.title', { action: p.action })}
          </span>
        </h3>
        <span
          data-testid="approval-category"
          title={t(`permissions.categoryHint.${approval.category}` as MessageKey)}
        >
          <Badge tone={high ? 'danger' : 'warning'}>
            {t(`permissions.category.${approval.category}` as MessageKey)}
          </Badge>
        </span>
      </div>
      <dl className="mt-3 grid gap-x-4 gap-y-1.5 text-sm sm:grid-cols-[max-content_1fr]">
        <dt className="text-fg-muted">{t('permissions.request.tool')}</dt>
        <dd className="font-mono text-xs break-all sm:pt-0.5">{approval.toolId}</dd>
        <dt className="text-fg-muted">{t('permissions.request.affects')}</dt>
        <dd className="font-mono text-xs break-all sm:pt-0.5">{p.resource}</dd>
        <dt className="text-fg-muted">{t('permissions.request.effects')}</dt>
        <dd className="text-fg" lang="en">
          {p.sideEffects}
        </dd>
      </dl>
      {p.command && (
        <div className="mt-3">
          <p className="text-fg-muted text-xs">{t('permissions.request.command')}</p>
          <pre
            className="border-line bg-code mt-1 overflow-auto rounded-md border p-2 font-mono text-xs"
            data-testid="approval-command"
          >
            {commandLine(p.command)}
          </pre>
        </div>
      )}
      {p.diff && (
        <div className="mt-3">
          <p className="text-fg-muted mb-1 text-xs">{t('permissions.request.change')}</p>
          <DiffView diff={p.diff} />
        </div>
      )}
      {!p.command && !p.diff && approval.args !== undefined && (
        <details className="mt-3">
          <summary className="text-fg-muted cursor-pointer text-xs">
            {t('permissions.request.arguments')}
          </summary>
          <pre className="border-line bg-code mt-1 max-h-48 overflow-auto rounded-md border p-2 font-mono text-xs">
            {JSON.stringify(approval.args, null, 2)}
          </pre>
        </details>
      )}
      <div className="text-fg-muted mt-3 space-y-1 text-xs">
        <p>{t(`permissions.categoryHint.${approval.category}` as MessageKey)}</p>
        <p data-testid="approval-binding">
          {t('permissions.request.bound', { hash: shortHash(approval.argsHash) || '—' })}
        </p>
        {tainted && <p>{t('permissions.request.afterOutside')}</p>}
      </div>
      <div className="mt-3 flex flex-wrap gap-2">
        {approval.scopes.map((scope) => (
          <Button
            key={scope}
            size="sm"
            variant={scope === 'once' ? 'primary' : 'secondary'}
            disabled={busy}
            title={t(`permissions.scopeHint.${scope}` as MessageKey)}
            icon={scope === 'once' ? <Check size={14} aria-hidden /> : undefined}
            onClick={() => onAnswer('approved', scope)}
            data-testid={`approve-${scope}`}
          >
            {t(`permissions.scope.${scope}` as MessageKey)}
          </Button>
        ))}
        <Button
          size="sm"
          variant="danger-ghost"
          disabled={busy}
          icon={<X size={14} aria-hidden />}
          onClick={() => onAnswer('denied', 'once')}
          data-testid="approve-deny"
        >
          {t('permissions.deny')}
        </Button>
      </div>
    </article>
  );
}
