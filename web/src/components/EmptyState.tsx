import type { ComponentType, ReactNode } from 'react';

/** One sentence and an icon; DESIGN.md -> Empty States allows at most one action. */
export function EmptyState({
  icon: Icon,
  children,
}: {
  icon: ComponentType<{ className?: string; 'aria-hidden'?: boolean | 'true' }>;
  children: ReactNode;
}) {
  return (
    <div className="text-muted-foreground flex flex-col items-center gap-3 px-6 py-12 text-center">
      <span className="bg-muted grid size-12 place-items-center rounded-full">
        <Icon aria-hidden="true" className="size-6" />
      </span>
      <p>{children}</p>
    </div>
  );
}
