import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { ClipboardCheck, Inbox } from 'lucide-react';
import { useSession } from '@/auth/session';
import { EmptyState } from '@/components/EmptyState';
import { Skeleton } from '@/components/ui/skeleton';
import { PriorityBadge, ScoreBreakdown, StatusBadge, type Status } from '@/components/domain';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import { ApiError, apiFetch } from '@/lib/api';
import { clock, cn } from '@/lib/utils';
import { navigate, usePath } from '@/router';
import type { Band, Scored } from '@/sample/data';
import { CommanderShell } from '@/shells/CommanderShell';
import { AwaitingApproval, Recommendations, type Selection } from './Recommendations';

// One row of GET /api/queue. The server does all the scoring; this screen only shows it.
interface QueueRow {
  ref: string;
  hazard: 'flood' | 'landslide';
  lat: number;
  lon: number;
  affected: number | null;
  trapped: number | null;
  injured: number | null;
  flags: string[];
  description: string | null;
  contactName: string | null;
  phone: string;
  status: 'pending' | 'in_progress';
  severity: number;
  createdAt: string;
  score: Scored;
  band: Band;
  selection: Selection | null;
  assignments: Assigned[];
}

// PRD F10: every offer and deployment on the request, declines included.
interface Assigned {
  id: string;
  kind: 'team' | 'volunteer';
  name: string;
  status: 'offered' | 'accepted' | 'declined' | 'completed' | 'withdrawn' | 'deployed';
  createdAt: string;
  respondedAt: string | null;
  completedAt: string | null;
}

const assignedStatus: Record<Assigned['status'], Status> = {
  offered: 'Offered',
  accepted: 'Accepted',
  declined: 'Declined',
  completed: 'Completed',
  withdrawn: 'Withdrawn',
  deployed: 'Deployed',
};

const POLL_MS = 5000; // ARCHITECTURE.md -> API Architecture: polling, about every 5 s.

const waited = (m: number) =>
  m < 60 ? `${String(m)} min` : `${String(Math.floor(m / 60))} h ${String(m % 60)} min`;
/** Plain-language reasons behind each factor, so the commander need not decode the table. */
function PriorityReason({ r, minutes }: { r: QueueRow; minutes: number }) {
  const trapped = r.trapped ?? 0;
  const injured = r.injured ?? 0;
  const drivers = [
    trapped > 0 && `${String(trapped)} trapped`,
    injured > 0 && `${String(injured)} injured`,
    r.hazard === 'landslide' && 'landslide (adds 1: more likely to worsen)',
  ].filter(Boolean);
  const [sev, , wait] = r.score.factors;
  const top = [...r.score.factors].sort((a, b) => b.contribution - a.contribution)[0]!;
  const gap =
    r.band === 'Normal' ? 0.5 - r.score.total : r.band === 'High' ? 0.7 - r.score.total : 0;
  return (
    <div className="space-y-1">
      <p>
        <strong>{r.band} priority.</strong>{' '}
        {top.contribution > 0
          ? `The biggest driver is ${top.name.toLowerCase()}.`
          : 'Nothing reported so far raises it, so it is ranked only by order of arrival.'}
        {gap > 0 &&
          ` It needs ${gap.toFixed(2)} more points to reach ${r.band === 'Normal' ? 'High' : 'Critical'}.`}
      </p>
      <ul className="text-muted-foreground list-disc space-y-0.5 pl-5">
        <li>
          <strong className="text-foreground">Severity {r.severity} of 5:</strong>{' '}
          {drivers.length ? drivers.join(', ') : 'no one reported trapped or injured'}.
          {sev && sev.value === 0 && ' Severity 1 is the lowest, so it adds nothing yet.'}
        </li>
        <li>
          <strong className="text-foreground">Vulnerability {r.flags.length} of 4:</strong>{' '}
          {r.flags.length
            ? `${r.flags.join(', ')} reported; each group adds a quarter.`
            : 'no children, elderly, injured or disabled people reported.'}
        </li>
        <li>
          <strong className="text-foreground">Waiting {waited(minutes)}:</strong>{' '}
          {wait && wait.value >= 1
            ? 'at the 60-minute maximum, so it gets the full waiting score.'
            : 'the score grows until 60 minutes so older requests are not left behind.'}
        </li>
      </ul>
    </div>
  );
}

const minutesSince = (iso: string) =>
  Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 60_000));
const hazardLabel = (h: QueueRow['hazard']) => (h === 'flood' ? 'Flood' : 'Landslide');
const statusLabel = (s: QueueRow['status']) => (s === 'pending' ? 'Pending' : 'In Progress');
const count = (n: number | null) => (n === null ? 'Not given' : n);

/**
 * The prioritized queue (PRD F6) for both commanders, with each request's recommendations
 * (F7, F8) and two-level decision (F9). The on-site commander selects; the office commander
 * gets an "Awaiting approval" filter, on by default, and approves or sends back (D-042).
 */
export function LiveQueue() {
  const { path, search } = usePath();
  const office = useSession().user?.role === 'office_commander';
  const q = useQuery({
    queryKey: ['queue'],
    queryFn: () => apiFetch<{ requests: QueueRow[] }>('/api/queue').then((r) => r.requests),
    refetchInterval: POLL_MS,
  });
  const all = q.data ?? [];
  const isAwaiting = (r: QueueRow) => r.selection?.status === 'awaiting_approval';
  const filter = search.get('filter') ?? (office ? 'awaiting' : 'all');
  const rows = filter === 'awaiting' ? all.filter(isAwaiting) : all;
  const selectedRef = search.get('r');
  const selected = all.find((r) => r.ref === selectedRef) ?? null;
  const go = (ref: string | null, f: string) => {
    const p = new URLSearchParams();
    if (ref) p.set('r', ref);
    p.set('filter', f);
    navigate(`${path}?${p.toString()}`, { replace: true });
  };
  const select = (ref: string | null) => go(ref, filter);

  const summary: [string, number, string, string][] = [
    ['Open requests', all.length, '', 'border-t-primary'],
    [
      'Critical',
      all.filter((r) => r.band === 'Critical').length,
      'text-destructive',
      'border-t-destructive',
    ],
    ['High', all.filter((r) => r.band === 'High').length, 'text-warning', 'border-t-warning'],
    ['Awaiting approval', all.filter(isAwaiting).length, 'text-warning', 'border-t-warning'],
  ];

  return (
    <CommanderShell
      title="Queue"
      description="Pending and in-progress requests, highest priority first."
      fill
    >
      {q.isError && q.data && (
        <p role="alert" className="border-b border-warning bg-amber-50 px-4 py-2 text-warning">
          Connection lost. The queue below is from {clock(new Date(q.dataUpdatedAt).toISOString())}{' '}
          and may be out of date. Retrying every few seconds.
        </p>
      )}
      <dl className="bg-muted grid grid-cols-2 gap-3 border-y px-4 py-3 sm:grid-cols-4 lg:px-6">
        {summary.map(([label, value, tone, edge]) => (
          <div
            key={label}
            className={cn('bg-background rounded-md border border-t-4 px-4 py-2', edge)}
          >
            <dt className="text-muted-foreground text-xs font-medium">{label}</dt>
            <dd className={cn('text-2xl font-semibold tabular-nums', tone)}>{value}</dd>
          </div>
        ))}
      </dl>

      <div className="grid min-h-0 flex-1 lg:grid-cols-2 xl:grid-cols-5">
        <section
          aria-label="Requests"
          className={cn('border-r lg:overflow-y-auto xl:col-span-2', selected && 'hidden lg:block')}
        >
          <div className="flex gap-2 border-b px-4 py-2" role="group" aria-label="Filter">
            {(
              [
                ['all', `All (${String(all.length)})`],
                ['awaiting', `Awaiting approval (${String(all.filter(isAwaiting).length)})`],
              ] as const
            ).map(([f, label]) => (
              <button
                key={f}
                type="button"
                aria-pressed={filter === f}
                onClick={() => go(selectedRef, f)}
                className={cn(
                  'focus-visible:ring-ring min-h-9 rounded-full border px-3 text-sm focus-visible:ring-2 focus-visible:outline-none',
                  filter === f
                    ? 'border-primary bg-primary text-primary-foreground'
                    : 'border-input text-foreground hover:bg-muted',
                )}
              >
                {label}
              </button>
            ))}
          </div>
          {q.isPending ? (
            <div role="status" aria-label="Loading the queue" className="space-y-3 p-4">
              {[0, 1, 2, 3].map((i) => (
                <Skeleton key={i} className="h-14 w-full" />
              ))}
            </div>
          ) : q.error && !q.data ? (
            <p role="alert" className="p-6 text-destructive">
              {q.error instanceof ApiError ? q.error.message : 'Could not load the queue.'}
            </p>
          ) : rows.length === 0 ? (
            <EmptyState icon={filter === 'awaiting' ? ClipboardCheck : Inbox}>
              {filter === 'awaiting' ? 'Nothing is awaiting approval.' : 'No pending requests.'}
            </EmptyState>
          ) : (
            <table className="w-full tabular-nums">
              <thead className="bg-muted text-muted-foreground sticky top-0 text-xs">
                <tr>
                  <th className="px-4 py-2 text-left font-medium">Request</th>
                  <th className="px-2 py-2 text-right font-medium">Sev</th>
                  <th className="hidden px-2 py-2 text-right font-medium xl:table-cell">Vul</th>
                  <th className="px-2 py-2 text-right font-medium">Waiting</th>
                  <th className="px-4 py-2 text-left font-medium">Status</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr
                    key={r.ref}
                    onClick={() => select(r.ref)}
                    className={cn(
                      'focus-within:bg-muted hover:bg-muted cursor-pointer border-t border-l-4 align-top',
                      r.band === 'Critical'
                        ? 'border-l-destructive'
                        : r.band === 'High'
                          ? 'border-l-warning'
                          : 'border-l-transparent',
                      r.ref === selectedRef && 'bg-accent',
                    )}
                  >
                    <td className="w-full px-4 py-3">
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                        {/* A real button: Enter and Space both work, and screen readers announce it. */}
                        <button
                          type="button"
                          aria-current={r.ref === selectedRef ? 'true' : undefined}
                          aria-label={`Open ${r.ref}`}
                          className="focus-visible:ring-ring font-semibold whitespace-nowrap focus-visible:ring-2 focus-visible:outline-none"
                        >
                          {r.ref}
                        </button>
                        <PriorityBadge band={r.band} score={r.score.total} />
                      </div>
                      <div className="text-muted-foreground mt-1 text-xs">
                        {hazardLabel(r.hazard)} · {r.lat.toFixed(4)}, {r.lon.toFixed(4)}
                      </div>
                    </td>
                    <td className="px-2 py-3 text-right">{r.severity}</td>
                    <td className="hidden px-2 py-3 text-right xl:table-cell">
                      {r.flags.length}/4
                    </td>
                    <td className="px-2 py-3 text-right whitespace-nowrap">
                      {waited(minutesSince(r.createdAt))}
                    </td>
                    <td className="px-4 py-3">
                      <StatusBadge
                        status={isAwaiting(r) ? 'Awaiting approval' : statusLabel(r.status)}
                      />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </section>

        <section aria-label="Request detail" className="min-w-0 lg:overflow-y-auto xl:col-span-3">
          {selected ? (
            <Detail key={selected.ref} r={selected} office={office} onBack={() => select(null)} />
          ) : (
            <div className="hidden lg:block">
              <EmptyState icon={Inbox}>Select a request to see its details.</EmptyState>
            </div>
          )}
        </section>
      </div>
    </CommanderShell>
  );
}

function Detail({ r, office, onBack }: { r: QueueRow; office: boolean; onBack: () => void }) {
  const minutes = minutesSince(r.createdAt);
  const sel = r.selection;
  // What this commander just decided, kept while the queue still shows that selection.
  const [decided, setDecided] = useState<{ id: string; text: string } | null>(null);
  const justDecided = decided && decided.id === sel?.id ? decided.text : null;
  // What the on-site commander just sent, shown while that selection awaits approval.
  const [sent, setSent] = useState<string | null>(null);
  return (
    <div className="space-y-6 p-4 lg:p-6">
      <button
        type="button"
        onClick={onBack}
        className="text-primary underline-offset-4 hover:underline lg:hidden"
      >
        ← Back to queue
      </button>

      <header className="space-y-1">
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="text-xl font-semibold tracking-tight">
            {r.ref} · {hazardLabel(r.hazard)}
          </h2>
          <PriorityBadge band={r.band} score={r.score.total} />
          <StatusBadge status={statusLabel(r.status)} />
        </div>
        <p className="text-muted-foreground">
          <a
            className="text-primary underline-offset-4 hover:underline"
            href={`https://www.openstreetmap.org/?mlat=${String(r.lat)}&mlon=${String(r.lon)}#map=15/${String(r.lat)}/${String(r.lon)}`}
            target="_blank"
            rel="noreferrer"
          >
            {r.lat.toFixed(5)}, {r.lon.toFixed(5)}
          </a>{' '}
          · reported <time dateTime={r.createdAt}>{waited(minutes)} ago</time>
        </p>
      </header>

      <div className="grid gap-4 xl:grid-cols-3">
        <dl className="grid grid-cols-2 gap-x-4 gap-y-2 sm:grid-cols-4 xl:col-span-2">
          {(
            [
              ['Severity', `${String(r.severity)} of 5`],
              ['Trapped', count(r.trapped)],
              ['Injured', count(r.injured)],
              ['Affected', count(r.affected)],
            ] as const
          ).map(([k, v]) => (
            <div key={k}>
              <dt className="text-muted-foreground text-xs">{k}</dt>
              <dd className="text-base font-medium tabular-nums">{v}</dd>
            </div>
          ))}
          <div className="col-span-2 sm:col-span-4">
            <dt className="text-muted-foreground text-xs">Vulnerable people</dt>
            <dd>{r.flags.length ? r.flags.join(', ') : 'None reported'}</dd>
          </div>
        </dl>
        {/* AC14/AC18: the API only sends the citizen's phone number to commander roles. */}
        <div className="rounded-lg border px-4 py-3">
          <p className="text-muted-foreground text-xs">Contact · commanders only</p>
          <p className="font-medium">{r.contactName ?? 'Name not given'}</p>
          <a
            href={`tel:${r.phone}`}
            className="text-primary tabular-nums underline-offset-4 hover:underline"
          >
            {r.phone}
          </a>
        </div>
      </div>
      {r.description && (
        <blockquote className="border-l-2 border-input pl-3">“{r.description}”</blockquote>
      )}

      <section className="space-y-2">
        <h3 className="text-base font-semibold">Why this priority</h3>
        <ScoreBreakdown reason={<PriorityReason r={r} minutes={minutes} />} score={r.score} />
      </section>

      {justDecided ? (
        <p role="status" className="rounded-md border border-success px-3 py-2 text-success">
          {justDecided}
        </p>
      ) : sent && sel?.status === 'awaiting_approval' ? (
        <p role="status" className="rounded-md border border-success px-3 py-2 text-success">
          {sent}
        </p>
      ) : sel?.status === 'sent_back' ? (
        <p role="status" className="rounded-md border border-warning px-3 py-2 text-warning">
          {sel.decidedBy} sent back the selection by {sel.selectedBy} at {clock(sel.decidedAt!)}: “
          {sel.reason}”
        </p>
      ) : sel?.status === 'approved' ? (
        <p role="status" className="rounded-md border px-3 py-2">
          <StatusBadge status="Approved" /> {sel.decidedBy} approved {sel.selectedBy}'s selection at{' '}
          {clock(sel.decidedAt!)}.
        </p>
      ) : null}

      <Responders r={r} />

      {sel?.status === 'awaiting_approval' ? (
        <AwaitingApproval
          requestRef={r.ref}
          selection={sel}
          canDecide={office}
          onDecided={(text) => {
            setSent(null);
            setDecided({ id: sel.id, text });
          }}
        />
      ) : (
        <Recommendations
          requestRef={r.ref}
          hazard={hazardLabel(r.hazard)}
          selectable={!office}
          onSent={setSent}
        />
      )}
    </div>
  );
}

/**
 * Who was offered or deployed and where each stands (PRD F10, AC13, AC16). A commander withdraws
 * an unanswered offer, completes a team's deployment, and resolves or cancels the request once
 * nothing is active; the API refuses anything else.
 */
function Responders({ r }: { r: QueueRow }) {
  const qc = useQueryClient();
  const post = useMutation({
    mutationFn: ({ path, body = {} }: { path: string; body?: object }) =>
      apiFetch<undefined>(path, { method: 'POST', body: JSON.stringify(body) }),
    onSettled: () => qc.invalidateQueries({ queryKey: ['queue'] }),
  });
  const close = (status: 'resolved' | 'cancelled') =>
    post.mutate({ path: `/api/requests/${r.ref}/close`, body: { status } });
  const confirm = (status: 'resolved' | 'cancelled', label: string, text: string) => (
    <AlertDialog>
      <AlertDialogTrigger asChild>
        <Button variant={status === 'resolved' ? 'default' : 'outline'} disabled={post.isPending}>
          {label}
        </Button>
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>
            {label} {r.ref}?
          </AlertDialogTitle>
          <AlertDialogDescription>{text}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Keep open</AlertDialogCancel>
          <AlertDialogAction onClick={() => close(status)}>{label}</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );

  return (
    <section className="space-y-3">
      <h3 className="text-base font-semibold">Responders</h3>
      {r.assignments.length === 0 ? (
        <p className="text-muted-foreground">No one has been offered or deployed yet.</p>
      ) : (
        <ul className="divide-y rounded-lg border">
          {r.assignments.map((a) => (
            <li key={a.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-2">
              <span className="font-medium">{a.name}</span>
              <span className="text-muted-foreground text-sm">
                {a.kind === 'team' ? 'Team' : 'Volunteer'}
              </span>
              <StatusBadge status={assignedStatus[a.status]} />
              <time
                className="text-muted-foreground text-sm tabular-nums"
                dateTime={a.completedAt ?? a.respondedAt ?? a.createdAt}
              >
                {clock(a.completedAt ?? a.respondedAt ?? a.createdAt)}
              </time>
              <span className="ml-auto">
                {a.status === 'offered' && a.kind === 'volunteer' && (
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={post.isPending}
                    onClick={() => post.mutate({ path: `/api/assignments/${a.id}/withdraw` })}
                  >
                    Withdraw offer
                  </Button>
                )}
                {a.status === 'deployed' && (
                  <Button
                    size="sm"
                    disabled={post.isPending}
                    onClick={() => post.mutate({ path: `/api/assignments/${a.id}/complete` })}
                  >
                    Mark team done
                  </Button>
                )}
              </span>
            </li>
          ))}
        </ul>
      )}
      {post.error && (
        <p role="alert" className="text-destructive text-sm">
          {post.error instanceof ApiError ? post.error.message : 'Something went wrong.'}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        {confirm(
          'resolved',
          'Mark resolved',
          'The request leaves the queue as Resolved. This is logged and cannot be undone.',
        )}
        {confirm(
          'cancelled',
          'Cancel request',
          'The request leaves the queue as Cancelled, for a duplicate or false request. This is logged and cannot be undone.',
        )}
      </div>
    </section>
  );
}
