'use client';

import * as RadixTabs from '@radix-ui/react-tabs';
import type { ReactNode } from 'react';
import { cn } from './cn';

export interface TabItem<T extends string> {
  value: T;
  label: ReactNode;
  count?: number | undefined;
}

/** Tabs with arrow-key navigation. Panels are given as `TabPanel` children. */
export function Tabs<T extends string>({ value, onChange, items, children, label, className }: { value: T; onChange: (value: T) => void; items: Array<TabItem<T>>; children: ReactNode; label: string; className?: string | undefined }) {
  return (
    <RadixTabs.Root value={value} onValueChange={(next) => onChange(next as T)} className={cn('flex min-h-0 flex-col', className)}>
      <RadixTabs.List aria-label={label} className="border-line flex shrink-0 gap-1 overflow-x-auto border-b">
        {items.map((item) => (
          <RadixTabs.Trigger
            key={item.value}
            value={item.value}
            data-testid={`tab-${item.value}`}
            className="text-fg-muted hover:text-fg data-[state=active]:text-fg data-[state=active]:border-accent -mb-px flex h-control shrink-0 items-center gap-1.5 border-b-2 border-transparent px-3 text-base font-medium whitespace-nowrap"
          >
            {item.label}
            {item.count !== undefined && <span className="bg-surface-2 text-fg-muted rounded-full px-1.5 text-xs">{item.count}</span>}
          </RadixTabs.Trigger>
        ))}
      </RadixTabs.List>
      {children}
    </RadixTabs.Root>
  );
}

export function TabPanel({ value, children, className }: { value: string; children: ReactNode; className?: string | undefined }) {
  return (
    <RadixTabs.Content value={value} className={cn('min-h-0 flex-1 pt-4', className)}>
      {children}
    </RadixTabs.Content>
  );
}

/** A small set of exclusive choices shown side by side (theme, view mode). */
export function Segmented<T extends string>({ value, onChange, options, label, size = 'md' }: { value: T; onChange: (value: T) => void; options: Array<{ value: T; label: ReactNode; icon?: ReactNode }>; label: string; size?: 'sm' | 'md' | undefined }) {
  return (
    <div role="radiogroup" aria-label={label} className="border-line-strong bg-surface-2 inline-flex rounded-md border p-0.5">
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          role="radio"
          aria-checked={value === option.value}
          onClick={() => onChange(option.value)}
          className={cn(
            'text-fg-muted flex items-center gap-1.5 rounded-sm px-2.5 font-medium whitespace-nowrap',
            size === 'sm' ? 'h-6 text-sm' : 'h-7 text-base',
            value === option.value && 'bg-surface text-fg shadow-raised',
          )}
        >
          {option.icon}
          {option.label}
        </button>
      ))}
    </div>
  );
}
