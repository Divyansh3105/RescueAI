import { useEffect, type ReactNode } from 'react';
import {
  Database,
  KeyRound,
  ListChecks,
  Map,
  Menu,
  ScrollText,
  ShieldCheck,
  SlidersHorizontal,
  Users,
} from 'lucide-react';
import { Brand, BrandRule } from '@/components/Brand';
import { useLogout, useSession } from '@/auth/session';
import { Link } from '@/components/Link';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { usePath } from '@/router';
import { roleLabel, type Role } from '@/routes';
import { useTitle } from './use-title';

const ICONS = {
  list: ListChecks,
  map: Map,
  person: Users,
  shield: ShieldCheck,
  doc: ScrollText,
  key: KeyRound,
  sliders: SlidersHorizontal,
  db: Database,
};

type Section = [to: string, label: string, icon: keyof typeof ICONS];

const commanderSections: Section[] = [
  ['/commander/queue', 'Queue', 'list'],
  ['/commander/map', 'Map', 'map'],
  ['/commander/volunteers', 'Volunteers', 'person'],
  ['/commander/teams', 'Teams', 'shield'],
  ['/commander/audit', 'Audit Log', 'doc'],
];

// AC18: the Admin never sees citizen phones or volunteer locations, so no Queue or Map.
const adminSections: Section[] = [
  ['/admin/commanders', 'Commanders', 'shield'],
  ['/admin/users', 'Users', 'key'],
  ['/admin/weights', 'Weights', 'sliders'],
  ['/admin/data', 'Data', 'db'],
  ['/admin/audit', 'Audit Log', 'doc'],
];

const sectionsFor = (role: Role) => (role === 'admin' ? adminSections : commanderSections);

function Nav({ role, path }: { role: Role; path: string }) {
  return (
    <ul className="space-y-1">
      {sectionsFor(role).map(([to, label, ic]) => {
        const Icon = ICONS[ic];
        return (
          <li key={to}>
            <Link
              to={to}
              aria-current={path === to ? 'page' : undefined}
              onClick={(e) => e.currentTarget.closest('details')?.removeAttribute('open')}
              className={cn(
                'flex items-center gap-3 rounded-md border-l-4 px-3 py-2 transition-colors focus-visible:ring-2 focus-visible:ring-white focus-visible:outline-none',
                path === to
                  ? 'border-brand bg-white/10 font-medium text-white'
                  : 'text-chrome-muted border-transparent hover:bg-white/5 hover:text-white',
              )}
            >
              <Icon aria-hidden="true" className="size-4 shrink-0" />
              {label}
            </Link>
          </li>
        );
      })}
    </ul>
  );
}

/**
 * Sidebar shell for commanders and the Admin; English only (DESIGN.md -> Layout).
 * `fill` makes the content fill the viewport, for the queue split view and the map.
 */
export function CommanderShell({
  title,
  description,
  actions,
  fill = false,
  children,
}: {
  title: string;
  description?: string;
  actions?: ReactNode;
  fill?: boolean;
  children: ReactNode;
}) {
  const { user } = useSession();
  const { path } = usePath();
  const logout = useLogout();
  useTitle(title);
  useEffect(() => {
    document.documentElement.lang = 'en';
  }, []);
  if (!user) return null;

  const who = (
    <>
      <p className="font-medium">{user.name}</p>
      <p className="text-chrome-muted text-xs">{roleLabel[user.role]}</p>
    </>
  );

  return (
    <div className={cn('flex min-h-screen text-sm', fill && 'lg:h-screen')}>
      <a
        href="#content"
        className="focus:bg-background sr-only focus:not-sr-only focus:absolute focus:z-50 focus:p-2"
      >
        Skip to content
      </a>
      <aside className="bg-chrome text-chrome-foreground hidden w-56 shrink-0 flex-col lg:flex">
        <Brand className="px-4 py-4" />
        <BrandRule />
        <div className="flex flex-1 flex-col p-3 pt-4">
          <nav aria-label="Sections">
            <Nav role={user.role} path={path} />
          </nav>
          <div className="mt-auto space-y-3 border-t border-white/15 px-3 pt-4">
            <div>{who}</div>
            <Button
              variant="outline"
              className="w-full border-white/30 bg-transparent text-white hover:bg-white/10 hover:text-white"
              onClick={() => logout.mutate()}
            >
              Sign out
            </Button>
          </div>
        </div>
      </aside>

      <div className="flex min-w-0 flex-1 flex-col">
        <details className="bg-chrome text-chrome-foreground lg:hidden">
          <summary className="flex min-h-12 cursor-pointer items-center gap-3 px-4 font-semibold focus-visible:ring-2 focus-visible:ring-white focus-visible:outline-none focus-visible:ring-inset">
            <Menu aria-hidden="true" className="size-5" />
            <Brand />
          </summary>
          <nav aria-label="Sections" className="px-3 pt-2">
            <Nav role={user.role} path={path} />
          </nav>
          <div className="mt-3 flex items-center justify-between gap-3 border-t border-white/15 p-4">
            <div>{who}</div>
            <Button
              variant="outline"
              className="border-white/30 bg-transparent text-white hover:bg-white/10 hover:text-white"
              onClick={() => logout.mutate()}
            >
              Sign out
            </Button>
          </div>
        </details>
        <div className="lg:hidden">
          <BrandRule />
        </div>

        <main id="content" className="flex min-h-0 min-w-0 flex-1 flex-col">
          <div className="flex flex-wrap items-end justify-between gap-3 px-4 pt-4 pb-3 lg:px-6">
            <div>
              <h1 className="text-2xl font-semibold tracking-tight">{title}</h1>
              {description && <p className="text-muted-foreground">{description}</p>}
            </div>
            {actions}
          </div>
          {children}
        </main>
      </div>
    </div>
  );
}
