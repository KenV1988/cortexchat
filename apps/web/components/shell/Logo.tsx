/**
 * The CortexChat mark: a speech bubble whose inside is three linked nodes —
 * a conversation with something that connects what it knows. Drawn with
 * currentColor so it follows the theme.
 */
export function LogoMark({ size = 24, className }: { size?: number; className?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" className={className} aria-hidden>
      <path d="M5.5 3h13A3.5 3.5 0 0 1 22 6.5v8a3.5 3.5 0 0 1-3.5 3.5H12l-4.6 3.4a.6.6 0 0 1-.9-.5V18h-1A3.5 3.5 0 0 1 2 14.500v-8A3.5 3.5 0 0 1 5.500 3Z" fill="currentColor" />
      <path d="M8 12.500 12 8l4 4.500" stroke="var(--c-surface)" strokeWidth="1.400" strokeLinecap="round" strokeLinejoin="round" />
      <circle cx="8" cy="12.500" r="1.700" fill="var(--c-surface)" />
      <circle cx="12" cy="8" r="1.700" fill="var(--c-surface)" />
      <circle cx="16" cy="12.500" r="1.700" fill="var(--c-surface)" />
    </svg>
  );
}

export function Logo({ compact = false }: { compact?: boolean }) {
  return (
    <span className="text-fg flex items-center gap-2">
      <LogoMark className="text-accent shrink-0" />
      {!compact && <span className="text-md font-semibold tracking-tight">CortexChat</span>}
    </span>
  );
}
