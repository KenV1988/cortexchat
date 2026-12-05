import { Compass } from 'lucide-react';
import Link from 'next/link';
import { getServerT } from '../lib/i18n/server';

export default async function NotFound() {
  const { t } = await getServerT();
  return (
    <div className="flex h-full items-center justify-center p-6" data-testid="not-found">
      <div className="max-w-md text-center">
        <Compass size={32} className="text-fg-subtle mx-auto" aria-hidden />
        <h1 className="text-fg mt-3 text-xl font-semibold">{t('shell.notFound.title')}</h1>
        <p className="text-fg-muted mt-2 text-base">{t('shell.notFound.body')}</p>
        <Link href="/" className="bg-accent text-fg-on-accent mt-5 inline-flex h-control items-center rounded-md px-4 text-base font-medium">
          {t('shell.notFound.home')}
        </Link>
      </div>
    </div>
  );
}
