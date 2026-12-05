'use client';

import { ChevronDown, ChevronRight } from 'lucide-react';
import { useState } from 'react';
import type { StepRow } from '../../lib/client/agentTypes';
import { stepSummary } from '../../lib/client/stepSummary';
import type { MessageKey } from '../../lib/i18n';
import { useI18n } from '../../lib/i18n/client';
import { Checkbox, cn } from '../ui';
import { commandLine, parseCommandResult, prettyResult, shortHash } from './agentView';
import { DiffView, type Approval } from './ApprovalCard';
import { StepMark } from './status';

const KNOWN_ROLES = ['planner', 'executor', 'verifier', 'reviewer', 'writer', 'researcher'];

function Block({
  label,
  children,
  testid,
  tone,
}: {
  label: string;
  children: string;
  testid?: string | undefined;
  tone?: 'danger' | undefined;
}) {
  return (
    <div>
      <p className="text-fg-muted mb-1 text-xs font-medium">{label}</p>
      <pre
        className={cn(
          'border-line bg-code max-h-72 overflow-auto rounded-md border p-2 font-mono text-xs whitespace-pre-wrap break-words',
          tone === 'danger' && 'border-danger/40',
        )}
        data-testid={testid}
      >
        {children}
      </pre>
    </div>
  );
}

/** What a step asked for and what came back. Command output is shown as output; anything else as recorded. */
function StepDetail({ step, approval }: { step: StepRow; approval: Approval | undefined }) {
  const { t } = useI18n();
  const command = step.toolId === 'run_command' ? parseCommandResult(step.result) : undefined;
  const args = step.args as { program?: unknown; args?: unknown } | undefined;
  const program =
    typeof args?.program === 'string' && Array.isArray(args.args)
      ? [args.program, ...args.args.map(String)]
      : undefined;
  return (
    <div className="mt-2 space-y-2 pl-9">
      {approval?.preview.diff && (
        <div>
          <p className="text-fg-muted mb-1 text-xs font-medium">{t('agents.timeline.change')}</p>
          <DiffView diff={approval.preview.diff} />
        </div>
      )}
      {approval?.argsHash && (
        <p className="text-fg-muted text-xs">
          {t('permissions.history.hash', { hash: shortHash(approval.argsHash) })}
        </p>
      )}
      {program && <Block label={t('permissions.request.command')}>{commandLine(program)}</Block>}
      {step.args !== undefined && !program && (
        <Block label={t('agents.timeline.arguments')} testid="step-args">
          {JSON.stringify(step.args, null, 2)}
        </Block>
      )}
      {command ? (
        <div className="space-y-2" data-testid="step-result">
          <p className="flex flex-wrap gap-x-3 text-xs">
            <span
              className={cn('font-medium', command.exitCode === 0 ? 'text-success' : 'text-danger')}
            >
              {command.exitCode === null
                ? t('agents.outcome.exitNone')
                : t('agents.timeline.exitCode', { code: command.exitCode })}
            </span>
            {command.timedOut && (
              <span className="text-danger">{t('agents.timeline.timedOut')}</span>
            )}
          </p>
          <Block label={t('agents.timeline.stdout')}>
            {command.stdout || t('agents.timeline.noOutput')}
          </Block>
          {command.stderr && (
            <Block label={t('agents.timeline.stderr')} tone="danger">
              {command.stderr}
            </Block>
          )}
          {command.backend && (
            <p className="text-fg-muted text-xs" data-testid="step-backend">
              <span className="font-medium">{t('agents.timeline.ranAs')}: </span>
              {command.backend === 'local_process'
                ? t('agents.timeline.ranLocal')
                : command.networkIsolated
                  ? t('agents.timeline.ranIsolated', { backend: command.backend })
                  : t('agents.timeline.ranOther', { backend: command.backend })}
            </p>
          )}
        </div>
      ) : (
        step.result && (
          <Block label={t('agents.timeline.result')} testid="step-result">
            {prettyResult(step.result) +
              (step.resultTruncated
                ? `\n${t('agents.timeline.truncated', { count: step.resultLength ?? 0 })}`
                : '')}
          </Block>
        )
      )}
    </div>
  );
}

function StepItem({ step, approval }: { step: StepRow; approval: Approval | undefined }) {
  const { t, fmt } = useI18n();
  const [open, setOpen] = useState(false);
  const hasDetail =
    step.args !== undefined || Boolean(step.result) || Boolean(approval?.preview.diff);
  const Chevron = open ? ChevronDown : ChevronRight;
  return (
    <li
      className="border-line border-b py-2 last:border-b-0"
      data-testid="timeline-step"
      data-kind={step.kind}
      data-status={step.status}
    >
      <button
        type="button"
        disabled={!hasDetail}
        onClick={() => setOpen((v) => !v)}
        className="hover:bg-surface-2 flex w-full items-start gap-3 rounded-md px-1 py-1 text-left disabled:cursor-default disabled:hover:bg-transparent"
        aria-expanded={hasDetail ? open : undefined}
        title={
          hasDetail
            ? open
              ? t('agents.timeline.hideDetail')
              : t('agents.timeline.showDetail')
            : undefined
        }
      >
        <StepMark status={step.status} />
        <span className="min-w-0 flex-1 text-sm">
          <span className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
            {step.toolId && (
              <span className="bg-surface-2 text-fg rounded-xs px-1 font-mono text-xs">
                {step.toolId}
              </span>
            )}
            {step.role && step.kind !== 'tool' && (
              <span className="text-fg-muted text-xs">
                [
                {KNOWN_ROLES.includes(step.role)
                  ? t(`agents.timeline.role.${step.role}` as MessageKey)
                  : step.role}
                ]
              </span>
            )}
            <span className="text-fg break-words">{stepSummary(t, step.summary)}</span>
          </span>
          {step.status !== 'ok' && (
            <span
              className={cn(
                'mt-0.5 block text-xs',
                step.status === 'unknown' ? 'text-warning' : 'text-fg-muted',
              )}
            >
              {step.status === 'unknown'
                ? t('agents.timeline.unknownNote')
                : t(`agents.timeline.status.${step.status}` as MessageKey)}
            </span>
          )}
        </span>
        <span className="text-fg-muted flex shrink-0 items-center gap-1 text-xs tabular-nums">
          <span className="hidden sm:inline">
            {step.durationMs !== undefined ? `${fmt.duration(step.durationMs)} · ` : ''}
            {fmt.date(step.createdAt, 'time')}
          </span>
          {hasDetail && <Chevron size={14} aria-hidden />}
        </span>
      </button>
      {open && <StepDetail step={step} approval={approval} />}
    </li>
  );
}

/** Every recorded step. State changes can be hidden; their number is shown so nothing disappears silently. */
export function Timeline({ steps, approvals }: { steps: StepRow[]; approvals: Approval[] }) {
  const { t } = useI18n();
  const [showState, setShowState] = useState(false);
  const byStep = new Map(approvals.filter((a) => a.stepId).map((a) => [a.stepId!, a]));
  const hidden = showState ? 0 : steps.filter((s) => s.kind === 'state').length;
  const shown = showState ? steps : steps.filter((s) => s.kind !== 'state');
  return (
    <section aria-labelledby="timeline-title">
      <div className="mb-2 flex flex-wrap items-end justify-between gap-2">
        <div className="min-w-0">
          <h2 id="timeline-title" className="text-fg text-md font-semibold">
            {t('agents.timeline.title')}
          </h2>
          <p className="text-fg-muted mt-0.5 text-sm">{t('agents.timeline.hint')}</p>
        </div>
        <label className="text-fg-muted flex items-center gap-2 text-sm">
          <Checkbox
            checked={showState}
            onChange={(e) => setShowState(e.target.checked)}
            data-testid="timeline-show-state"
          />
          {t('agents.timeline.showAll')}
        </label>
      </div>
      <ol className="border-line bg-surface rounded-lg border px-3 py-1" data-testid="timeline">
        {steps.length === 0 && (
          <li className="text-fg-muted py-3 text-sm">{t('agents.timeline.empty')}</li>
        )}
        {shown.map((step) => (
          <StepItem key={step.id} step={step} approval={byStep.get(step.id)} />
        ))}
      </ol>
      {hidden > 0 && (
        <p className="text-fg-subtle mt-1 text-xs">
          {t('agents.timeline.hidden', { count: hidden })}
        </p>
      )}
      <p className="text-fg-subtle mt-1 text-xs">{t('agents.timeline.rolesNote')}</p>
    </section>
  );
}
