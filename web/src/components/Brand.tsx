import { cn } from '@/lib/utils';

/** Original logo mark: a ring with a cross, nothing borrowed from any emblem. */
export function BrandMark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 32 32" aria-hidden="true" className={cn('size-8 shrink-0', className)}>
      <circle cx="16" cy="16" r="14" fill="none" stroke="currentColor" strokeWidth="2.5" />
      <path d="M16 8v16M8 16h16" stroke="var(--brand)" strokeWidth="3" strokeLinecap="round" />
    </svg>
  );
}

export function Brand({ className }: { className?: string }) {
  return (
    <span className={cn('flex items-center gap-2 text-lg font-semibold tracking-tight', className)}>
      <BrandMark />
      RescueAI
    </span>
  );
}

/** The saffron brand rule under a navy header. Decorative only. */
export function BrandRule() {
  return <div aria-hidden="true" className="bg-brand h-0.75 w-full" />;
}
