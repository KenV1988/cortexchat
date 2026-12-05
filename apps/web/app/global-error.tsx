'use client';

import './globals.css';
import { createTranslator, LANG_COOKIE, pickLang } from '../lib/i18n';

/**
 * The root layout itself failed, so no provider, theme script or shell is
 * available: the language is read from the cookie the app sets, falling back
 * to the browser's, and the page reloads rather than re-rendering.
 */
export default function GlobalError({ reset }: { error: Error & { digest?: string }; reset: () => void }) {
  const cookie = typeof document === 'undefined' ? undefined : document.cookie.split('; ').find((c) => c.startsWith(`${LANG_COOKIE}=`))?.split('=')[1];
  const lang = pickLang(cookie ?? (typeof navigator === 'undefined' ? null : navigator.languages));
  const t = createTranslator(lang);
  return (
    <html lang={lang}>
      <body className="bg-canvas text-fg flex h-dvh items-center justify-center p-6 antialiased">
        <div className="max-w-md text-center" role="alert">
          <h1 className="text-xl font-semibold">{t('shell.error.title')}</h1>
          <p className="text-fg-muted mt-2 text-base">{t('shell.error.body')}</p>
          <div className="mt-5 flex justify-center gap-2">
            <button type="button" onClick={reset} className="bg-accent text-fg-on-accent h-control rounded-md px-4 text-base font-medium">
              {t('common.retry')}
            </button>
            <button type="button" onClick={() => window.location.reload()} className="border-line h-control rounded-md border px-4 text-base font-medium">
              {t('shell.error.reload')}
            </button>
          </div>
        </div>
      </body>
    </html>
  );
}
