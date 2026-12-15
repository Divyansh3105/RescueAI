import { useQuery } from '@tanstack/react-query';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { ApiError, apiFetch } from '@/lib/api';
import { CommanderShell } from '@/shells/CommanderShell';

// GET /api/audit (commanders and Admin; PRD F13). Newest 200 entries.
interface Entry {
  id: number;
  at: string;
  actor: string;
  role: string;
  action: string;
  targetType: string;
  targetId: string;
  request: string | null;
  snapshot: unknown;
}

const actions: Record<string, string> = {
  onsite_select: 'Selected responders, sent for approval',
  onsite_modify: 'Changed a selection',
  onsite_reject: 'Rejected the recommendation',
  office_approve: 'Approved the selection',
  office_send_back: 'Sent the selection back',
  severity_override: 'Overrode the severity',
  skill_verify: 'Verified a skill',
  location_request: 'Requested a location',
  offer_accept: 'Accepted an offer',
  offer_decline: 'Declined an offer',
  offer_withdraw: 'Withdrew an offer',
  status_change: 'Changed a status',
  password_reset: 'Reset a password',
};

const roles: Record<string, string> = {
  volunteer: 'Volunteer',
  onsite_commander: 'On-site commander',
  office_commander: 'Office commander',
  admin: 'Admin',
};

const target = (e: Entry) =>
  e.request ??
  (e.targetType === 'user' ? (e.snapshot as { user?: string })?.user : null) ??
  e.targetId;

const stamp = (iso: string) =>
  new Date(iso).toLocaleString('en-IN', {
    dateStyle: 'medium',
    timeStyle: 'short',
    hour12: false,
    timeZone: 'Asia/Kolkata',
  });

/** The append-only audit log, read-only (PRD F13). Shared by commanders and the Admin. */
export function AuditPage() {
  const q = useQuery({
    queryKey: ['audit'],
    queryFn: () => apiFetch<{ entries: Entry[] }>('/api/audit').then((r) => r.entries),
    refetchInterval: 5000,
  });
  return (
    <CommanderShell
      title="Audit Log"
      description="Every selection, approval and status change, newest first. Entries can't be edited or deleted."
    >
      <div className="space-y-4 px-4 pb-6 lg:px-6">
        {q.isPending ? (
          <p className="text-muted-foreground">Loading the audit log…</p>
        ) : q.error ? (
          <p role="alert" className="text-destructive">
            {q.error instanceof ApiError ? q.error.message : 'Could not load the audit log.'}
          </p>
        ) : q.data.length === 0 ? (
          <p className="text-muted-foreground">Nothing recorded yet.</p>
        ) : (
          <div className="rounded-lg border">
            <Table>
              <TableHeader className="bg-muted">
                <TableRow>
                  <TableHead>Time (IST)</TableHead>
                  <TableHead>Actor</TableHead>
                  <TableHead>Action</TableHead>
                  <TableHead>Target</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {q.data.map((e) => (
                  <TableRow key={e.id}>
                    <TableCell className="tabular-nums">{stamp(e.at)}</TableCell>
                    <TableCell>
                      <span className="font-medium">{e.actor}</span>
                      <span className="text-muted-foreground block text-xs">
                        {roles[e.role] ?? e.role}
                      </span>
                    </TableCell>
                    <TableCell className="whitespace-normal">
                      {actions[e.action] ?? e.action}
                      {e.snapshot != null && (
                        <details className="mt-1">
                          <summary className="text-muted-foreground cursor-pointer text-xs">
                            What was shown at the time
                          </summary>
                          <pre className="bg-muted mt-1 max-h-64 overflow-auto rounded p-2 text-xs whitespace-pre-wrap">
                            {JSON.stringify(e.snapshot, null, 2)}
                          </pre>
                        </details>
                      )}
                    </TableCell>
                    <TableCell>{target(e)}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        )}
      </div>
    </CommanderShell>
  );
}
