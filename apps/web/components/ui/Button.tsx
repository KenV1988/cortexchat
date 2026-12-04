import { forwardRef, type ButtonHTMLAttributes, type ReactNode } from 'react';
import { cn } from './cn';
import { Spinner } from './Feedback';

export type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger' | 'danger-ghost';
export type ButtonSize = 'sm' | 'md' | 'lg';

const VARIANT: Record<ButtonVariant, string> = {
  primary: 'bg-accent text-fg-on-accent hover:bg-accent-hover border border-transparent',
  secondary: 'bg-surface text-fg border border-line-strong hover:bg-surface-2',
  ghost: 'bg-transparent text-fg-muted border border-transparent hover:bg-surface-2 hover:text-fg',
  danger: 'bg-danger text-fg-on-accent hover:bg-danger-hover border border-transparent',
  'danger-ghost': 'bg-transparent text-danger border border-transparent hover:bg-danger-soft',
};
const SIZE: Record<ButtonSize, string> = {
  sm: 'h-control-sm px-2.5 text-sm gap-1.5',
  md: 'h-control px-3.5 text-base gap-2',
  lg: 'h-control-lg px-5 text-base gap-2',
};
const BASE =
  'inline-flex shrink-0 items-center justify-center rounded-md font-medium whitespace-nowrap select-none transition-colors duration-100 disabled:cursor-not-allowed disabled:opacity-50 aria-disabled:cursor-not-allowed aria-disabled:opacity-50';

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant | undefined;
  size?: ButtonSize | undefined;
  /** Shows a spinner and blocks clicks; the label stays readable. */
  busy?: boolean | undefined;
  icon?: ReactNode | undefined;
}

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { variant = 'secondary', size = 'md', busy = false, icon, className, children, disabled, type = 'button', ...rest },
  ref,
) {
  return (
    <button ref={ref} type={type} disabled={disabled || busy} aria-busy={busy || undefined} className={cn(BASE, VARIANT[variant], SIZE[size], className)} {...rest}>
      {busy ? <Spinner size={14} /> : icon}
      {children}
    </button>
  );
});

const ICON_SIZE: Record<ButtonSize, string> = { sm: 'size-control-sm', md: 'size-control', lg: 'size-control-lg' };

export interface IconButtonProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'aria-label'> {
  /** Required: an icon alone says nothing to a screen reader. Also shown as the tooltip. */
  label: string;
  variant?: ButtonVariant | undefined;
  size?: ButtonSize | undefined;
  pressed?: boolean | undefined;
}

export const IconButton = forwardRef<HTMLButtonElement, IconButtonProps>(function IconButton(
  { label, variant = 'ghost', size = 'md', pressed, className, children, type = 'button', title, ...rest },
  ref,
) {
  return (
    <button
      ref={ref}
      type={type}
      aria-label={label}
      title={title ?? label}
      aria-pressed={pressed}
      className={cn(BASE, VARIANT[variant], ICON_SIZE[size], pressed && 'bg-surface-3 text-fg', className)}
      {...rest}
    >
      {children}
    </button>
  );
});
