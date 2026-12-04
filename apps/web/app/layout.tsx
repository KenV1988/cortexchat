import type { Metadata, Viewport } from 'next';
import './globals.css';
import { AppShell } from '../components/shell/AppShell';
import { THEME_INIT_SCRIPT } from '../lib/client/theme';
import { I18nProvider } from '../lib/i18n/client';
import { getServerLang } from '../lib/i18n/server';

export const metadata: Metadata = {
  title: 'CortexChat',
  description: 'A local-first personal AI assistant.',
  manifest: '/manifest.webmanifest',
  appleWebApp: {
    capable: true,
    title: 'CortexChat',
    statusBarStyle: 'black-translucent',
  },
  icons: {
    icon: '/icon-192.png',
    apple: '/icon-192.png',
  },
};

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  themeColor: [
    { media: '(prefers-color-scheme: light)', color: '#ffffff' },
    { media: '(prefers-color-scheme: dark)', color: '#181b20' },
  ],
};

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  const lang = await getServerLang();
  return (
    <html lang={lang} suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: THEME_INIT_SCRIPT }} />
      </head>
      <body className="h-dvh overflow-hidden antialiased">
        <I18nProvider lang={lang}>
          <AppShell>{children}</AppShell>
        </I18nProvider>
      </body>
    </html>
  );
}
