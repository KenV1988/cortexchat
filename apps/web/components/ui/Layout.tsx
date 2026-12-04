import type { ReactNode } from 'react';
import { cn } from './cn';

/** A scrolling page with a consistent width and padding. */
export function Page({ children, width = 'default', className }: { children: ReactNode; width?: 'narrow' | 'default' | 'wide' | 'full' | undefined; className?: string | undefined }) {
  const max = { narrow: 'max-w-2xl', default: 'max-w-4xl', wide: 'max-w-6xl', full: 'max-w-none' }[width];
  return (
    <div className="h-full overflow-y-auto">
      <div className={cn('mx-auto w-full px-4 py-6 sm:px-6 lg:px-8', max, className)}>{children}</div>
    </div>
  );
}

export function PageHeader({ title, description, actions, className }: { title: ReactNode; description?: ReactNode | undefined; actions?: ReactNode | undefined; className?: string | undefined }) {
  return (
    <header className={cn('mb-6 flex flex-wrap items-start justify-between gap-x-4 gap-y-3', className)}>
      <div className="min-w-0">
        <h1 className="text-fg text-xl font-semibold">{title}</h1>
        {description && <p className="text-fg-muted mt-1 max-w-2xl text-base">{description}</p>}
      </div>
      {actions && <div className="flex shrink-0 flex-wrap items-center gap-2">{actions}</div>}
    </header>
  );
}

export function Card({ children, className, padded = true, as: Tag = 'div', ...rest }: { children: ReactNode; className?: string | undefined; padded?: boolean | undefined; as?: 'div' | 'section' | 'article' | 'li' | undefined; 'data-testid'?: string | undefined; 'aria-labelledby'?: string | undefined }) {
  return (
    <Tag className={cn('border-line bg-surface rounded-lg border', padded && 'p-4', className)} {...rest}>
      {children}
    </Tag>
  );
}

/** A titled group inside a page. */
export function Section({ title, description, actions, children, className, id }: { title: ReactNode; description?: ReactNode | undefined; actions?: ReactNode | undefined; children: ReactNode; className?: string | undefined; id?: string | undefined }) {
  return (
    <section id={id} className={cn('mb-8', className)}>
      <div className="mb-3 flex flex-wrap items-end justify-between gap-2">
        <div className="min-w-0">
          <h2 className="text-fg text-md font-semibold">{title}</h2>
          {description && <p className="text-fg-muted mt-0.5 text-sm">{description}</p>}
        </div>
        {actions && <div className="flex items-center gap-2">{actions}</div>}
      </div>
      {children}
    </section>
  );
}

/** Rows separated by lines, for settings and lists inside a Card. */
export function Rows({ children, className }: { children: ReactNode; className?: string | undefined }) {
  return <div className={cn('divide-line divide-y [&>*]:py-3 [&>*:first-child]:pt-0 [&>*:last-child]:pb-0', className)}>{children}</div>;
}
