'use client';

import * as RadixSwitch from '@radix-ui/react-switch';
import { useId, type ReactNode } from 'react';
import { cn } from './cn';

/** An on/off setting with its label and explanation. The whole row is not clickable — only the switch and its label. */
export function Switch({
  checked,
  onChange,
  label,
  description,
  disabled,
  className,
  ...rest
}: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  label: ReactNode;
  description?: ReactNode | undefined;
  disabled?: boolean | undefined;
  className?: string | undefined;
  'data-testid'?: string | undefined;
}) {
  const id = useId();
  return (
    <div className={cn('flex items-start justify-between gap-4', className)}>
      <div className="min-w-0">
        <label htmlFor={id} className="text-fg text-base font-medium">
          {label}
        </label>
        {description && (
          <p id={`${id}-d`} className="text-fg-muted mt-0.5 text-sm">
            {description}
          </p>
        )}
      </div>
      <RadixSwitch.Root
        id={id}
        checked={checked}
        onCheckedChange={onChange}
        disabled={disabled}
        aria-describedby={description ? `${id}-d` : undefined}
        className="border-line-strong bg-surface-3 data-[state=checked]:bg-accent data-[state=checked]:border-accent relative mt-0.5 h-5 w-9 shrink-0 rounded-full border transition-colors duration-100 disabled:cursor-not-allowed disabled:opacity-50"
        {...rest}
      >
        <RadixSwitch.Thumb className="bg-surface block size-3.5 translate-x-0.5 rounded-full shadow-raised transition-transform duration-100 data-[state=checked]:translate-x-[18px]" />
      </RadixSwitch.Root>
    </div>
  );
}
