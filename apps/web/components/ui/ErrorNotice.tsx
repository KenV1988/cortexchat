'use client';

import Link from 'next/link';
import { describeError } from '../../lib/client/errors';
import { useT } from '../../lib/i18n/client';
import { Button } from './Button';
import { Notice } from './Feedback';

/**
 * The standard way to show a failed operation: what happened, whether data
 * is safe, a way forward, and the technical text only on request.
 */
export function ErrorNotice({ error, onRetry, className }: { error: unknown; onRetry?: (() => void) | undefined; className?: string | undefined }) {
  const t = useT();
  const friendly = describeError(error, t);
  return (
    <Notice
      tone="danger"
      title={friendly.title}
      className={className}
      data-testid="error-notice"
      actions={
        (onRetry || friendly.action) && (
          <>
            {onRetry && (
              <Button size="sm" onClick={onRetry}>
                {t('common.retry')}
              </Button>
            )}
            {friendly.action && (
              <Link href={friendly.action.href} className="text-accent-fg self-center text-sm font-medium underline underline-offset-2">
                {friendly.action.label}
              </Link>
            )}
          </>
        )
      }
    >
      <p>
        {friendly.body} {friendly.dataSafe && t('errors.dataSafe')} {friendly.retrySafe && onRetry && t('errors.retrySafe')}
      </p>
      {friendly.detail && (
        <details className="mt-1.5">
          <summary className="text-fg-muted cursor-pointer text-xs">{t('common.technicalDetails')}</summary>
          <p className="text-fg-muted mt-1 font-mono text-xs break-words">{friendly.detail}</p>
        </details>
      )}
    </Notice>
  );
}
