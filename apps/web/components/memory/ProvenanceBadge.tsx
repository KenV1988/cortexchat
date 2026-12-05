'use client';

import {
  Archive,
  BadgeCheck,
  CircleDashed,
  CircleHelp,
  Cpu,
  GitMerge,
  History,
  Hourglass,
  Lightbulb,
  MessageSquareQuote,
  Wrench,
  type LucideIcon,
} from 'lucide-react';
import type { MessageKey } from '../../lib/i18n';
import { useT } from '../../lib/i18n/client';
import { Badge, type Tone } from '../ui';
import { PROVENANCE_IDS, type ProvenanceId } from './provenance';

/** Every state has its own icon and words; the colour only repeats what they say. */
const STYLE: Record<ProvenanceId, { icon: LucideIcon; tone: Tone }> = {
  confirmed: { icon: BadgeCheck, tone: 'success' },
  stated: { icon: MessageSquareQuote, tone: 'accent' },
  inferred: { icon: Lightbulb, tone: 'warning' },
  tool: { icon: Wrench, tone: 'info' },
  unverified: { icon: CircleHelp, tone: 'warning' },
  pending: { icon: Hourglass, tone: 'warning' },
  unconfirmed: { icon: CircleDashed, tone: 'neutral' },
  system: { icon: Cpu, tone: 'neutral' },
  historical: { icon: History, tone: 'neutral' },
  archived: { icon: Archive, tone: 'neutral' },
  merged: { icon: GitMerge, tone: 'neutral' },
};

export function ProvenanceBadge({ id }: { id: ProvenanceId }) {
  const t = useT();
  const { icon: Icon, tone } = STYLE[id];
  return (
    <Badge
      tone={tone}
      icon={<Icon size={12} aria-hidden />}
      title={t(`memory.prov.${id}.hint` as MessageKey)}
    >
      {t(`memory.prov.${id}.label` as MessageKey)}
    </Badge>
  );
}

/** The legend: every label with what it means, so nothing depends on a tooltip. */
export function ProvenanceLegend() {
  const t = useT();
  return (
    <details
      className="border-line bg-surface rounded-lg border px-3 py-2 text-sm"
      data-testid="provenance-legend"
    >
      <summary className="text-fg-muted hover:text-fg flex cursor-pointer items-center gap-1.5 font-medium">
        {t('memory.prov.legend')}
      </summary>
      <dl className="mt-2 grid gap-x-4 gap-y-2 sm:grid-cols-2">
        {PROVENANCE_IDS.map((id) => (
          <div key={id} className="flex flex-col items-start gap-1">
            <dt>
              <ProvenanceBadge id={id} />
            </dt>
            <dd className="text-fg-muted text-xs">{t(`memory.prov.${id}.hint` as MessageKey)}</dd>
          </div>
        ))}
      </dl>
    </details>
  );
}
