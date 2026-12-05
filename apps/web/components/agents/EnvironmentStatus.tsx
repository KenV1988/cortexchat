'use client';

import { Cpu, Globe, HardDrive, ShieldOff, ShieldCheck } from 'lucide-react';
import type { ReactNode } from 'react';
import { useI18n } from '../../lib/i18n/client';
import { Badge, Card, cn, type Tone } from '../ui';

/** The parts of `GET /api/system` the agent pages show. Everything is reported by the server; nothing is assumed here. */
export interface SystemStatus {
  privacy?: { localOnly: boolean; hostedProvidersConfigured?: string[] };
  research?: {
    available: boolean;
    reason?: string;
    provider?: { name: string; destination: string };
  };
  agents?: {
    isolationStatus?: {
      active: string | null;
      backends: Array<{ id: string; label: string; state: string }>;
    };
  };
}

function Item({
  icon,
  label,
  value,
  tone,
  hint,
  testid,
}: {
  icon: ReactNode;
  label: string;
  value: string;
  tone: Tone;
  hint: string;
  testid: string;
}) {
  return (
    <div className="flex min-w-0 gap-3" data-testid={testid}>
      <span className="text-fg-muted mt-0.5 shrink-0" aria-hidden>
        {icon}
      </span>
      <div className="min-w-0">
        <p className="text-fg-muted text-xs font-medium">{label}</p>
        <Badge tone={tone} className="mt-1" title={value}>
          {value}
        </Badge>
        <p className="text-fg-muted mt-1 text-xs">{hint}</p>
      </div>
    </div>
  );
}

/**
 * Three separate facts, each from the server: where models run (local only
 * or hosted allowed), whether internet research is available and why not,
 * and whether programs can be isolated. A plain process is never called a
 * sandbox.
 */
export function EnvironmentStatus({
  system,
  className,
}: {
  system: SystemStatus | undefined;
  className?: string | undefined;
}) {
  const { t } = useI18n();
  if (!system) return null;
  const localOnly = system.privacy?.localOnly === true;
  const hostedConfigured = (system.privacy?.hostedProvidersConfigured?.length ?? 0) > 0;
  const research = system.research;
  const isolation = system.agents?.isolationStatus;
  const active = isolation?.backends.find((b) => b.id === isolation.active);

  return (
    <Card
      className={cn('grid gap-4 sm:grid-cols-3', className)}
      data-testid="agent-environment"
      aria-labelledby="agent-env-title"
    >
      <h2 id="agent-env-title" className="sr-only">
        {t('agents.env.title')}
      </h2>
      <Item
        testid="env-inference"
        icon={<Cpu size={16} />}
        label={t('agents.env.inference')}
        tone={localOnly || !hostedConfigured ? 'local' : 'neutral'}
        value={
          localOnly
            ? t('agents.env.localOnly')
            : hostedConfigured
              ? t('agents.env.hostedPossible')
              : t('agents.env.noHosted')
        }
        hint={
          localOnly
            ? t('agents.env.localOnlyHint')
            : hostedConfigured
              ? t('agents.env.hostedPossibleHint')
              : t('agents.env.noHostedHint')
        }
      />
      <Item
        testid="env-internet"
        icon={<Globe size={16} />}
        label={t('agents.env.internet')}
        tone={research?.available ? 'info' : 'neutral'}
        value={
          research === undefined
            ? t('agents.env.unknown')
            : research.available && research.provider
              ? t('agents.env.internetOn')
              : t('agents.env.internetOff')
        }
        hint={
          research === undefined
            ? ''
            : research.available && research.provider
              ? t('agents.env.internetOnHint', {
                  service: research.provider.name,
                  destination: research.provider.destination,
                })
              : localOnly
                ? t('agents.env.internetOffOffline')
                : t('agents.env.internetOffNoProvider')
        }
      />
      <Item
        testid="env-isolation"
        icon={
          active ? (
            <ShieldCheck size={16} />
          ) : isolation ? (
            <ShieldOff size={16} />
          ) : (
            <HardDrive size={16} />
          )
        }
        label={t('agents.env.isolation')}
        tone={active ? 'success' : 'warning'}
        value={
          isolation === undefined
            ? t('agents.env.unknown')
            : active
              ? t('agents.env.isolationActive', { backend: active.label })
              : t('agents.env.isolationNone')
        }
        hint={
          isolation === undefined
            ? ''
            : active
              ? t('agents.env.isolationActiveHint', { backend: active.label })
              : t('agents.env.isolationNoneHint')
        }
      />
    </Card>
  );
}
