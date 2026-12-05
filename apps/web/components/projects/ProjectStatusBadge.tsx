'use client';

import { Archive, CheckCircle2, CirclePause, CirclePlay } from 'lucide-react';
import type { ProjectRow } from '../../lib/client/memoryTypes';
import type { MessageKey } from '../../lib/i18n';
import { useT } from '../../lib/i18n/client';
import { Badge, type Tone } from '../ui';

const STYLE: Record<ProjectRow['status'], { icon: typeof Archive; tone: Tone }> = {
  active: { icon: CirclePlay, tone: 'success' },
  paused: { icon: CirclePause, tone: 'warning' },
  done: { icon: CheckCircle2, tone: 'neutral' },
  archived: { icon: Archive, tone: 'neutral' },
};

/** A project's status in words with an icon; colour only repeats it. */
export function ProjectStatusBadge({ status }: { status: ProjectRow['status'] }) {
  const t = useT();
  const { icon: Icon, tone } = STYLE[status] ?? STYLE.active;
  return (
    <Badge tone={tone} icon={<Icon size={12} aria-hidden />} className="shrink-0">
      {t(`projects.status.${status}` as MessageKey)}
    </Badge>
  );
}
