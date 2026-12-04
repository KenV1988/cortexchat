import { AlertTriangle, CheckCircle2, Info, XCircle } from 'lucide-react';
import type { ReactNode } from 'react';
import { cn } from './cn';

export function Spinner({ size = 16, className, label }: { size?: number | undefined; className?: string | undefined; label?: string | undefined }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      className={cn('animate-spin-slow shrink-0', className)}
      role={label ? 'status' : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
    >
      <circle cx="12" cy="12" r="9" stroke="currentColor" strokeOpacity="0.25" strokeWidth="3" />
      <path d="M21 12a9 9 0 0 0-9-9" stroke="currentColor" strokeWidth="3" strokeLinecap="round" />
    </svg>
  );
}

export type Tone = 'neutral' | 'accent' | 'info' | 'success' | 'warning' | 'danger' | 'local' | 'cloud';

const BADGE_TONE: Record<Tone, string> = {
  neutral: 'bg-surface-2 text-fg-muted border-line',
  accent: 'bg-accent-soft text-accent-fg border-transparent',
  info: 'bg-info-soft text-info border-transparent',
  success: 'bg-success-soft text-success border-transparent',
  warning: 'bg-warning-soft text-warning border-transparent',
  danger: 'bg-danger-soft text-danger border-transparent',
  local: 'bg-local-soft text-local border-transparent',
  cloud: 'bg-cloud-soft text-cloud border-transparent',
};

/** A short label. Tone is never the only signal: the text (and an optional icon) carries the meaning. */
export function Badge({ tone = 'neutral', icon, children, className, title }: { tone?: Tone | undefined; icon?: ReactNode | undefined; children: ReactNode; className?: string | undefined; title?: string | undefined }) {
  return (
    <span title={title} className={cn('inline-flex h-5 max-w-full items-center gap-1 rounded-sm border px-1.5 text-xs font-medium whitespace-nowrap', BADGE_TONE[tone], className)}>
      {icon}
      <span className="truncate">{children}</span>
    </span>
  );
}

const NOTICE_TONE: Record<'info' | 'success' | 'warning' | 'danger', { box: string; icon: ReactNode }> = {
  info: { box: 'border-line bg-surface-2 text-fg', icon: <Info size={16} className="text-info mt-0.5 shrink-0" aria-hidden /> },
  success: { box: 'border-success/40 bg-success-soft text-fg', icon: <CheckCircle2 size={16} className="text-success mt-0.5 shrink-0" aria-hidden /> },
  warning: { box: 'border-warning/40 bg-warning-soft text-fg', icon: <AlertTriangle size={16} className="text-warning mt-0.5 shrink-0" aria-hidden /> },
  danger: { box: 'border-danger/40 bg-danger-soft text-fg', icon: <XCircle size={16} className="text-danger mt-0.5 shrink-0" aria-hidden /> },
};

/** An inline message. `danger` and `warning` are announced to screen readers. */
export function Notice({
  tone = 'info',
  title,
  children,
  actions,
  className,
  ...rest
}: {
  tone?: 'info' | 'success' | 'warning' | 'danger' | undefined;
  title?: ReactNode | undefined;
  children?: ReactNode | undefined;
  actions?: ReactNode | undefined;
  className?: string | undefined;
  'data-testid'?: string | undefined;
}) {
  const style = NOTICE_TONE[tone];
  return (
    <div role={tone === 'danger' ? 'alert' : tone === 'warning' ? 'status' : undefined} className={cn('flex gap-2.5 rounded-lg border px-3 py-2.5 text-sm', style.box, className)} {...rest}>
      {style.icon}
      <div className="min-w-0 flex-1">
        {title && <p className="font-medium">{title}</p>}
        {children && <div className={cn('text-fg-muted', title ? 'mt-0.5' : 'text-fg')}>{children}</div>}
        {actions && <div className="mt-2 flex flex-wrap gap-2">{actions}</div>}
      </div>
    </div>
  );
}

export function EmptyState({ icon, title, children, action, className }: { icon?: ReactNode | undefined; title: ReactNode; children?: ReactNode | undefined; action?: ReactNode | undefined; className?: string | undefined }) {
  return (
    <div className={cn('flex flex-col items-center justify-center gap-2 px-6 py-12 text-center', className)}>
      {icon && <div className="text-fg-subtle mb-1">{icon}</div>}
      <p className="text-fg text-base font-medium">{title}</p>
      {children && <p className="text-fg-muted max-w-md text-sm">{children}</p>}
      {action && <div className="mt-3">{action}</div>}
    </div>
  );
}

export function Skeleton({ className }: { className?: string | undefined }) {
  return <div aria-hidden className={cn('bg-surface-3 animate-pulse-soft rounded-sm', className)} />;
}

/** Keyboard key, e.g. Ctrl. */
export function Kbd({ children }: { children: ReactNode }) {
  return <kbd className="border-line-strong bg-surface-2 text-fg-muted inline-flex h-5 min-w-5 items-center justify-center rounded-xs border px-1 font-sans text-2xs font-medium">{children}</kbd>;
}
