'use client';

import * as RadixPopover from '@radix-ui/react-popover';
import * as RadixTooltip from '@radix-ui/react-tooltip';
import type { ReactNode } from 'react';
import { cn } from './cn';

export const TooltipProvider = RadixTooltip.Provider;

/** A hint on hover and keyboard focus. The trigger must already have an accessible name of its own. */
export function Tooltip({ content, children, side = 'top' }: { content: ReactNode; children: ReactNode; side?: 'top' | 'bottom' | 'left' | 'right' | undefined }) {
  return (
    <RadixTooltip.Root>
      <RadixTooltip.Trigger asChild>{children}</RadixTooltip.Trigger>
      <RadixTooltip.Portal>
        <RadixTooltip.Content side={side} sideOffset={6} collisionPadding={8} className="bg-fg text-surface animate-fade-in z-[60] max-w-xs rounded-sm px-2 py-1 text-xs shadow-pop">
          {content}
        </RadixTooltip.Content>
      </RadixTooltip.Portal>
    </RadixTooltip.Root>
  );
}

export function Popover({ trigger, children, align = 'start', side = 'bottom', className, open, onOpenChange }: { trigger: ReactNode; children: ReactNode; align?: 'start' | 'center' | 'end' | undefined; side?: 'top' | 'bottom' | 'left' | 'right' | undefined; className?: string | undefined; open?: boolean | undefined; onOpenChange?: ((open: boolean) => void) | undefined }) {
  return (
    <RadixPopover.Root {...(open !== undefined ? { open } : {})} {...(onOpenChange ? { onOpenChange } : {})}>
      <RadixPopover.Trigger asChild>{trigger}</RadixPopover.Trigger>
      <RadixPopover.Portal>
        <RadixPopover.Content align={align} side={side} sideOffset={6} collisionPadding={8} className={cn('border-line bg-surface shadow-pop animate-pop-in z-50 w-80 max-w-[calc(100vw-1rem)] rounded-lg border p-3 text-base', className)}>
          {children}
        </RadixPopover.Content>
      </RadixPopover.Portal>
    </RadixPopover.Root>
  );
}
