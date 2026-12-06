'use client';

import { Bot, Brain, Cpu, Database, Gauge, Info, MonitorSmartphone, ShieldCheck, SlidersHorizontal } from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import type { MessageKey } from '../../lib/i18n';
import { useI18n } from '../../lib/i18n/client';
import { cn } from '../ui';
import { AgentsSection } from './AgentsSection';
import { AboutSection, DataSection } from './DataAboutSections';
import { GeneralSection } from './GeneralSection';
import { MemorySection } from './MemorySection';
import { ModelsSection } from './ModelsSection';
import { PerformanceSection } from './PerformanceSection';
import { PrivacySection } from './PrivacySection';
import { RemoteSection } from './RemoteSection';

const SECTIONS: Array<{ id: string; icon: ReactNode; body: ReactNode }> = [
  { id: 'general', icon: <SlidersHorizontal size={16} aria-hidden />, body: <GeneralSection /> },
  { id: 'models', icon: <Cpu size={16} aria-hidden />, body: <ModelsSection /> },
  { id: 'memory', icon: <Brain size={16} aria-hidden />, body: <MemorySection /> },
  { id: 'privacy', icon: <ShieldCheck size={16} aria-hidden />, body: <PrivacySection /> },
  { id: 'agents', icon: <Bot size={16} aria-hidden />, body: <AgentsSection /> },
  { id: 'remote', icon: <MonitorSmartphone size={16} aria-hidden />, body: <RemoteSection /> },
  { id: 'performance', icon: <Gauge size={16} aria-hidden />, body: <PerformanceSection /> },
  { id: 'data', icon: <Database size={16} aria-hidden />, body: <DataSection /> },
  { id: 'about', icon: <Info size={16} aria-hidden />, body: <AboutSection /> },
];

/**
 * One scrolling page with every section, and a list that jumps to each.
 * All sections stay in the document, so `/settings#privacy` and the
 * browser's own "find in page" both work.
 */
export function SettingsPage() {
  const { t } = useI18n();
  const [active, setActive] = useState('general');

  useEffect(() => {
    const root = document.getElementById('settings-scroll');
    if (!root) return;
    const hash = window.location.hash.slice(1);
    if (hash) document.getElementById(hash)?.scrollIntoView();
    const observer = new IntersectionObserver(
      (entries) => {
        const visible = entries.filter((entry) => entry.isIntersecting).sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top)[0];
        if (visible) setActive(visible.target.id);
      },
      { root, rootMargin: '0px 0px -70% 0px' },
    );
    for (const section of SECTIONS) {
      const element = document.getElementById(section.id);
      if (element) observer.observe(element);
    }
    return () => observer.disconnect();
  }, []);

  return (
    <div className="flex h-full min-h-0 flex-col md:flex-row">
      <nav aria-label={t('settings.sections')} className="border-line shrink-0 overflow-x-auto border-b md:w-56 md:overflow-y-auto md:border-r md:border-b-0">
        <h1 className="text-fg hidden px-5 pt-6 pb-3 text-xl font-semibold md:block">{t('settings.title')}</h1>
        <ul className="flex gap-1 p-2 md:flex-col md:px-3">
          {SECTIONS.map((section) => (
            <li key={section.id} className="shrink-0">
              <a
                href={`#${section.id}`}
                aria-current={active === section.id ? 'true' : undefined}
                data-testid={`settings-nav-${section.id}`}
                className={cn('text-fg-muted hover:bg-surface-2 hover:text-fg flex h-8 items-center gap-2.5 rounded-md px-2.5 text-base whitespace-nowrap', active === section.id && 'bg-surface-2 text-fg font-medium')}
              >
                {section.icon}
                {t(`settings.nav.${section.id}` as MessageKey)}
              </a>
            </li>
          ))}
        </ul>
      </nav>
      <div id="settings-scroll" className="min-h-0 flex-1 overflow-y-auto scroll-smooth">
        <div className="mx-auto w-full max-w-3xl px-4 py-6 sm:px-6 lg:px-8">
          <h1 className="text-fg mb-4 text-xl font-semibold md:hidden">{t('settings.title')}</h1>
          {SECTIONS.map((section) => (
            <section key={section.id} id={section.id} aria-labelledby={`${section.id}-title`} className="mb-10 scroll-mt-4">
              <h2 id={`${section.id}-title`} className="text-fg text-lg font-semibold">
                {t(`settings.nav.${section.id}` as MessageKey)}
              </h2>
              <p className="text-fg-muted mt-0.5 mb-3 text-sm">{t(`settings.${section.id}.description` as MessageKey)}</p>
              {section.body}
            </section>
          ))}
        </div>
      </div>
    </div>
  );
}
