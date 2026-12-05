'use client';

import { Copy } from 'lucide-react';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import type { SystemInfo } from '../../lib/client/api';
import { desktop } from '../../lib/client/desktop';
import type { MessageKey } from '../../lib/i18n';
import { useI18n } from '../../lib/i18n/client';
import { useApi } from '../system/useApi';
import { Button, Card, Rows, Skeleton, useToast } from '../ui';
import { BackupPanel } from './BackupPanel';

export function DataSection() {
  const { t } = useI18n();
  return (
    <>
      <Card>
        <Rows>
          <div>
            <h3 className="text-fg text-base font-semibold">{t('settings.data.location')}</h3>
            <p className="text-fg-muted mt-0.5 text-sm">{t('settings.data.locationBody')}</p>
          </div>
          <div>
            <h3 className="text-fg text-base font-semibold">{t('settings.data.transfer')}</h3>
            <p className="text-fg-muted mt-0.5 text-sm">{t('settings.data.transferBody')}</p>
            <Link href="/memory" className="text-accent-fg mt-1 inline-block text-base font-medium underline underline-offset-2">
              {t('settings.memory.openCenter')}
            </Link>
          </div>
          <div>
            <h3 className="text-fg text-base font-semibold">{t('settings.data.deletion')}</h3>
            <p className="text-fg-muted mt-0.5 text-sm">{t('settings.data.deletionBody')}</p>
          </div>
        </Rows>
      </Card>
      <div className="mt-4">
        <BackupPanel />
      </div>
    </>
  );
}

interface About {
  version: string;
  node: string;
  license: string;
  components: Array<{ name: string; version: string; license: string | null }>;
}

const LIMITATIONS = ['a', 'b', 'c', 'd', 'e'] as const;

export function AboutSection() {
  const { t } = useI18n();
  const toast = useToast();
  const about = useApi<About>('/api/system/about');
  const system = useApi<SystemInfo & { agents?: { isolation?: string } }>('/api/system');
  const [desktopVersion, setDesktopVersion] = useState<string | null>(null);

  useEffect(() => {
    void desktop()
      ?.version()
      .then(setDesktopVersion)
      .catch(() => {});
  }, []);

  if (!about.data || !system.data) return <Skeleton className="h-40 w-full" />;
  const s = system.data;
  const version = desktopVersion ?? about.data.version;

  // Deliberately small: versions and capacities only — no user name, computer name, folder, key or conversation text.
  const summary = [
    `CortexChat ${version}${desktopVersion ? ' (desktop)' : ' (web)'}`,
    `OS: ${s.hardware.osName} ${s.hardware.osVersion} ${s.hardware.arch}`,
    `Node.js: ${about.data.node}`,
    `Ollama: ${s.runtimes.ollama.reachable ? (s.runtimes.ollama.version ?? 'running') : 'not running'}; models installed: ${s.runtimes.ollama.installedModels}`,
    `CPU threads: ${s.hardware.cpu.logicalCores}; RAM MB: ${s.hardware.memory.totalMb}; acceleration: ${s.hardware.acceleration.kind}`,
    `Local only: ${s.privacy.localOnly}; hosted providers configured: ${s.privacy.hostedProvidersConfigured.length}`,
    `Program isolation: ${s.agents?.isolation ?? 'unknown'}`,
    `Setup completed: ${s.setupCompleted}`,
  ].join('\n');

  return (
    <>
      <Card>
        <dl className="grid grid-cols-1 gap-x-4 gap-y-2 text-sm sm:grid-cols-[14rem_1fr]">
          <dt className="text-fg-muted">{t('settings.about.version')}</dt>
          <dd data-testid="about-version">{version}</dd>
          <dt className="text-fg-muted">{t('settings.about.runtime')}</dt>
          <dd>{s.runtimes.ollama.reachable ? (s.runtimes.ollama.version ?? '—') : t('settings.about.notRunning')}</dd>
          <dt className="text-fg-muted">{t('settings.about.os')}</dt>
          <dd>
            {s.hardware.osName} {s.hardware.osVersion}
          </dd>
          <dt className="text-fg-muted">{t('settings.about.node')}</dt>
          <dd>{about.data.node}</dd>
        </dl>
      </Card>

      <Card className="mt-4">
        <h3 className="text-fg text-base font-semibold">{t('settings.about.diagnostics')}</h3>
        <p className="text-fg-muted mt-0.5 text-sm">{t('settings.about.diagnosticsHint')}</p>
        <pre className="border-line bg-code text-fg mt-2 overflow-x-auto rounded-md border p-3 font-mono text-xs" data-testid="diagnostics-summary">
          {summary}
        </pre>
        <Button
          className="mt-2"
          icon={<Copy size={14} aria-hidden />}
          onClick={() => {
            void navigator.clipboard.writeText(summary).then(() => toast({ tone: 'success', message: t('common.copied'), duration: 2000 }));
          }}
        >
          {t('settings.about.copyDiagnostics')}
        </Button>
      </Card>

      <Card className="mt-4">
        <h3 className="text-fg text-base font-semibold">{t('settings.about.limitations')}</h3>
        <ul className="text-fg-muted mt-1 list-disc pl-5 text-sm">
          {LIMITATIONS.map((key) => (
            <li key={key} className="mt-1">
              {t(`settings.about.limitationItems.${key}` as MessageKey)}
            </li>
          ))}
        </ul>
      </Card>

      <Card className="mt-4">
        <h3 className="text-fg text-base font-semibold">{t('settings.about.licenses')}</h3>
        <p className="text-fg-muted mt-0.5 text-sm">
          CortexChat — {about.data.license}. {t('settings.about.licensesHint')}
        </p>
        <details className="mt-2">
          <summary className="text-fg cursor-pointer text-sm font-medium">
            {t('common.details')} ({about.data.components.length})
          </summary>
          <ul className="divide-line mt-1 divide-y text-sm">
            {about.data.components.map((c) => (
              <li key={c.name} className="flex flex-wrap justify-between gap-2 py-1">
                <span className="font-mono text-xs">
                  {c.name} {c.version}
                </span>
                <span className="text-fg-muted">{c.license ?? t('settings.about.licenseUnknown')}</span>
              </li>
            ))}
          </ul>
        </details>
      </Card>
    </>
  );
}
