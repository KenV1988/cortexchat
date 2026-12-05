'use client';

import {
  AlertTriangle,
  Ban,
  CheckCircle2,
  Clock,
  Hand,
  Loader2,
  PauseCircle,
  XCircle,
} from 'lucide-react';
import type { TaskRow } from '../../lib/client/agentTypes';
import type { MessageKey } from '../../lib/i18n';
import { useT } from '../../lib/i18n/client';
import { Badge, cn } from '../ui';
import { STATE_TONE, STEP_MARK, STEP_TONE, type StepStatus, type TaskState } from './agentView';

const ICON: Record<TaskState, typeof CheckCircle2> = {
  CREATED: Clock,
  CLASSIFYING: Loader2,
  PLANNING: Loader2,
  WAITING_FOR_PERMISSION: Hand,
  RUNNING: Loader2,
  VERIFYING: Loader2,
  PAUSED: PauseCircle,
  COMPLETED: CheckCircle2,
  FAILED: XCircle,
  CANCELLED: Ban,
  INTERRUPTED: AlertTriangle,
};

const SPINS: readonly TaskState[] = ['CLASSIFYING', 'PLANNING', 'RUNNING', 'VERIFYING'];

/** A task's state: icon, label and colour together, so it does not depend on colour alone. */
export function TaskStateBadge({
  state,
  className,
  testid = true,
}: {
  state: TaskState;
  className?: string | undefined;
  testid?: boolean | undefined;
}) {
  const t = useT();
  const Icon = ICON[state];
  return (
    <span
      data-testid={testid ? 'task-state' : undefined}
      data-state={state}
      className={cn('inline-flex', className)}
    >
      <Badge
        tone={STATE_TONE[state]}
        icon={
          <Icon
            size={12}
            aria-hidden
            className={SPINS.includes(state) ? 'animate-spin-slow' : undefined}
          />
        }
      >
        {t(`agents.state.${state}` as MessageKey)}
      </Badge>
    </span>
  );
}

const MARK_TONE: Record<string, string> = {
  neutral: 'border-line-strong text-fg-muted bg-surface',
  info: 'border-info/50 text-info bg-info-soft',
  success: 'border-success/50 text-success bg-success-soft',
  warning: 'border-warning/50 text-warning bg-warning-soft',
  danger: 'border-danger/50 text-danger bg-danger-soft',
};

/** The mark of one step, as a text glyph in a small circle; the status in words is its accessible name. */
export function StepMark({ status }: { status: StepStatus }) {
  const t = useT();
  const label = t(`agents.timeline.status.${status}` as MessageKey);
  return (
    <span
      title={label}
      className={cn(
        'inline-flex size-6 shrink-0 items-center justify-center rounded-full border text-xs leading-none font-semibold',
        MARK_TONE[STEP_TONE[status]],
      )}
    >
      <span aria-hidden>{STEP_MARK[status]}</span>
      <span className="sr-only">{label}</span>
    </span>
  );
}

export function KindBadge({ kind }: { kind: TaskRow['kind'] }) {
  const t = useT();
  return (
    <Badge tone={kind === 'research' || kind === 'deep_research' ? 'accent' : 'neutral'}>
      {t(`agents.kind.${kind ?? 'agent'}` as MessageKey)}
    </Badge>
  );
}
