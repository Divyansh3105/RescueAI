import type { ReactNode } from 'react';
import { Phone } from 'lucide-react';
import { Brand, BrandRule } from '@/components/Brand';
import { LangSwitch } from '@/components/LangSwitch';
import { Link } from '@/components/Link';
import { useLang } from '@/i18n/use-lang';
import { cn } from '@/lib/utils';
import { useTitle } from './use-title';

/**
 * Header band, the 112 notice and one content area, no navigation (DESIGN.md -> Layout: Citizen).
 * `wide` gives the request form its two-column page on large screens.
 */
export function CitizenShell({
  title,
  wide = false,
  children,
}: {
  title: string;
  wide?: boolean;
  children: ReactNode;
}) {
  const [, , t] = useLang();
  useTitle(title);
  return (
    <div className="bg-muted flex min-h-screen flex-col">
      <a
        href="#content"
        className="focus:bg-background sr-only focus:not-sr-only focus:absolute focus:z-50 focus:p-2"
      >
        {t.skipToContent}
      </a>
      <header className="bg-chrome text-chrome-foreground">
        <div className="mx-auto flex max-w-5xl items-center justify-between px-4">
          <Brand className="py-3" />
          <LangSwitch onDark />
        </div>
        <BrandRule />
      </header>
      <a
        href="tel:112"
        className="bg-destructive flex min-h-11 items-center justify-center gap-2 px-4 py-2 text-center text-sm font-medium text-white underline-offset-4 hover:underline focus-visible:ring-2 focus-visible:ring-white focus-visible:ring-inset focus-visible:outline-none"
      >
        <Phone aria-hidden="true" className="size-4 shrink-0" />
        {t.call112}
      </a>
      <main
        id="content"
        className={cn('mx-auto w-full flex-1 px-4 py-6 lg:py-10', wide ? 'max-w-5xl' : 'max-w-lg')}
      >
        {children}
        <p className="mt-8 border-t pt-4 text-sm">
          <Link to="/login" className="text-primary font-medium underline underline-offset-4">
            {t.staffSignIn}
          </Link>
        </p>
      </main>
    </div>
  );
}
