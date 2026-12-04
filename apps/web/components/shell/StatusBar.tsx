'use client';

import { AlertTriangle, CircleCheck, CloudOff, Cpu, Globe, ListChecks, PauseCircle, ShieldCheck } from 'lucide-react';
import Link from 'next/link';
import { useI18n } from '../../lib/i18n/client';
import { Spinner } from '../ui';
import type { SystemStatus } from './useSystemStatus';

/**
 * Unobtrusive global status: whether local AI can answer, which model is
 * loaded, whether anything may leave the computer, and running tasks.
 * Every item is text with an icon — never colour alone — and comes from
 * the app's status routes. Details live in Settings.
 */
export function StatusBar({ status }: { status: SystemStatus }) {
  const { t } = useI18n();
  const model = status.loadedModels[0] ?? status.defaultModel;

  return (
    <div role="status" aria-label={t('shell.status.label')} data-testid="status-bar" className="text-fg-muted flex min-w-0 items-center gap-x-4 gap-y-1 overflow-hidden text-xs">
      {status.runtime === 'checking' && (
        <span className="flex items-center gap-1.5">
          <Spinner size={12} />
          <span className="hidden sm:inline">{t('shell.status.runtimeChecking')}</span>
        </span>
      )}
      {status.runtime === 'ready' && (
        <Link href="/settings#models" title={t('shell.status.openDetails')} className="hover:text-fg flex min-w-0 items-center gap-1.5" data-testid="status-runtime">
          <CircleCheck size={13} className="text-success shrink-0" aria-hidden />
          <span className="hidden truncate md:inline">{t('shell.status.runtimeReady')}</span>
          {model && (
            <span className="flex min-w-0 items-center gap-1">
              <Cpu size={13} className="shrink-0 md:ml-2" aria-hidden />
              <span className="truncate font-mono">{model}</span>
            </span>
          )}
        </Link>
      )}
      {(status.runtime === 'down' || status.runtime === 'no-model') && (
        <Link href="/setup" className="text-warning flex items-center gap-1.5 font-medium underline-offset-2 hover:underline" data-testid="status-runtime">
          <AlertTriangle size={13} className="shrink-0" aria-hidden />
          <span className="truncate">{status.runtime === 'down' ? t('shell.status.runtimeDown') : t('shell.status.runtimeNoModel')}</span>
          <span className="hidden sm:inline">— {t('shell.status.fixRuntime')}</span>
        </Link>
      )}

      {status.localOnly ? (
        <Link href="/settings#privacy" title={t('shell.status.localOnlyHint')} className="hover:text-fg flex shrink-0 items-center gap-1.5" data-testid="status-privacy">
          <ShieldCheck size={13} className="text-local" aria-hidden />
          <span className="hidden sm:inline">{t('shell.status.localOnly')}</span>
          <CloudOff size={13} className="sm:hidden" aria-hidden />
        </Link>
      ) : (
        <Link href="/settings#privacy" title={t('shell.status.onlineHint')} className="hover:text-fg flex shrink-0 items-center gap-1.5" data-testid="status-privacy">
          <Globe size={13} className="text-cloud" aria-hidden />
          <span className="hidden lg:inline">{t('shell.status.online')}</span>
        </Link>
      )}

      {status.activeTasks > 0 && (
        <Link href="/agents" className="hover:text-fg flex shrink-0 items-center gap-1.5" data-testid="status-tasks">
          <ListChecks size={13} aria-hidden />
          <span>{t('shell.status.activeTasks', { count: status.activeTasks })}</span>
        </Link>
      )}
      {status.backgroundPaused && (
        <Link href="/settings#performance" className="hover:text-fg hidden shrink-0 items-center gap-1.5 lg:flex">
          <PauseCircle size={13} aria-hidden />
          <span>{t('shell.status.backgroundPaused')}</span>
        </Link>
      )}
    </div>
  );
}
