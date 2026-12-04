'use client';

import * as RadixMenu from '@radix-ui/react-dropdown-menu';
import { Check } from 'lucide-react';
import type { ReactNode } from 'react';
import { cn } from './cn';

const CONTENT = 'border-line bg-surface shadow-pop animate-pop-in z-50 min-w-44 max-w-xs rounded-lg border p-1 text-base';
const ITEM =
  'flex min-h-8 cursor-default items-center gap-2 rounded-sm px-2 py-1 text-fg outline-none select-none data-[highlighted]:bg-surface-2 data-[disabled]:opacity-50 data-[disabled]:pointer-events-none';

/** A dropdown menu with arrow-key navigation and type-ahead. `trigger` must be a single button element. */
export function Menu({ trigger, children, align = 'start', side = 'bottom' }: { trigger: ReactNode; children: ReactNode; align?: 'start' | 'center' | 'end' | undefined; side?: 'top' | 'bottom' | 'left' | 'right' | undefined }) {
  return (
    <RadixMenu.Root>
      <RadixMenu.Trigger asChild>{trigger}</RadixMenu.Trigger>
      <RadixMenu.Portal>
        <RadixMenu.Content align={align} side={side} sideOffset={4} collisionPadding={8} className={CONTENT}>
          {children}
        </RadixMenu.Content>
      </RadixMenu.Portal>
    </RadixMenu.Root>
  );
}

export function MenuItem({ icon, children, onSelect, danger, disabled, hint, ...rest }: { icon?: ReactNode | undefined; children: ReactNode; onSelect?: (() => void) | undefined; danger?: boolean | undefined; disabled?: boolean | undefined; hint?: ReactNode | undefined; 'data-testid'?: string | undefined }) {
  return (
    <RadixMenu.Item disabled={disabled} onSelect={onSelect} className={cn(ITEM, danger && 'text-danger data-[highlighted]:bg-danger-soft')} {...rest}>
      {icon && <span className="flex size-4 shrink-0 items-center justify-center">{icon}</span>}
      <span className="min-w-0 flex-1 truncate">{children}</span>
      {hint && <span className="text-fg-subtle text-xs">{hint}</span>}
    </RadixMenu.Item>
  );
}

export function MenuCheckItem({ checked, onChange, children }: { checked: boolean; onChange: (checked: boolean) => void; children: ReactNode }) {
  return (
    <RadixMenu.CheckboxItem checked={checked} onCheckedChange={onChange} onSelect={(event) => event.preventDefault()} className={ITEM}>
      <span className="flex size-4 shrink-0 items-center justify-center">{checked && <Check size={14} aria-hidden />}</span>
      <span className="min-w-0 flex-1">{children}</span>
    </RadixMenu.CheckboxItem>
  );
}

export function MenuRadioGroup<T extends string>({ value, onChange, options }: { value: T; onChange: (value: T) => void; options: Array<{ value: T; label: ReactNode; hint?: ReactNode }> }) {
  return (
    <RadixMenu.RadioGroup value={value} onValueChange={(next) => onChange(next as T)}>
      {options.map((option) => (
        <RadixMenu.RadioItem key={option.value} value={option.value} className={cn(ITEM, 'items-start')}>
          <span className="mt-1 flex size-4 shrink-0 items-center justify-center">{value === option.value && <Check size={14} aria-hidden />}</span>
          <span className="min-w-0 flex-1">
            <span className="block">{option.label}</span>
            {option.hint && <span className="text-fg-muted block text-xs">{option.hint}</span>}
          </span>
        </RadixMenu.RadioItem>
      ))}
    </RadixMenu.RadioGroup>
  );
}

export function MenuLabel({ children }: { children: ReactNode }) {
  return <RadixMenu.Label className="text-fg-subtle px-2 pt-1.5 pb-1 text-xs font-medium">{children}</RadixMenu.Label>;
}

export function MenuSeparator() {
  return <RadixMenu.Separator className="bg-line -mx-1 my-1 h-px" />;
}
