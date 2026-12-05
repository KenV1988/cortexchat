'use client';

import { AlertTriangle, RotateCcw } from 'lucide-react';
import Link from 'next/link';
import { useEffect } from 'react';
import { useI18n } from '../lib/i18n/client';
import { Button } from '../components/ui';

/** A page failed while rendering. The shell around it keeps working; nothing stored is touched. */
export default function PageError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  const { t } = useI18n();
  useEffect(() => {
    // Only the digest: the message can contain text from the page.
    if (error.digest) console.error('page error', error.digest);
  }, [error]);
  return (
    <div className="flex h-full items-center justify-center p-6" role="alert" data-testid="page-error">
      <div className="max-w-md text-center">
        <AlertTriangle size={32} className="text-warning mx-auto" aria-hidden />
        <h1 className="text-fg mt-3 text-xl font-semibold">{t('shell.error.title')}</h1>
        <p className="text-fg-muted mt-2 text-base">{t('shell.error.body')}</p>
        <div className="mt-5 flex flex-wrap justify-center gap-2">
          <Button variant="primary" icon={<RotateCcw size={16} aria-hidden />} onClick={reset}>
            {t('common.retry')}
          </Button>
          <Link href="/" className="border-line text-fg hover:bg-surface-2 inline-flex h-control items-center rounded-md border px-3 text-base font-medium">
            {t('shell.notFound.home')}
          </Link>
        </div>
      </div>
    </div>
  );
}
