import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { RecommendationCard, SkillChip, StatusBadge } from '@/components/domain';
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
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { ApiError, apiFetch } from '@/lib/api';
import { clock, cn } from '@/lib/utils';
import type { Recommendation, Scored, Skill } from '@/sample/data';

// PRD F2 skill list in display order; the API sends the codes.
const SKILL_LABEL = {
  first_aid: 'First Aid',
  swimming: 'Swimming',
  boat_handling: 'Boat Handling',
  heavy_lifting: 'Heavy Lifting',
  driving: 'Driving',
  local_language: 'Local Language Proficiency',
} as const satisfies Record<string, Skill>;
type SkillCode = keyof typeof SKILL_LABEL;
const CODES = Object.keys(SKILL_LABEL) as SkillCode[];

// One ranked responder, from the recommendations route or a selection's snapshot.
interface Card {
  id: string;
  rank: number;
  name: string;
  km: number;
  skills: { skill: SkillCode; verified: boolean }[];
  reason: string;
  score: Scored;
}
interface Shortlists {
  requiredSkills: SkillCode[];
  volunteers: Card[];
  teams: Card[];
}

/** A request's latest F9 selection, as GET /api/queue sends it. */
export interface Selection {
  id: string;
  status: 'awaiting_approval' | 'approved' | 'sent_back';
  requiredSkills: SkillCode[];
  selectedBy: string;
  selectedAt: string;
  decidedBy: string | null;
  decidedAt: string | null;
  reason: string | null;
  volunteers: Card[];
  teams: Card[];
}

const toRec = (c: Card, kind: Recommendation['kind']): Recommendation => ({
  ...c,
  kind,
  skills: c.skills.map((s) => ({ skill: SKILL_LABEL[s.skill], verified: s.verified })),
});

const errorText = (e: unknown) => (e instanceof ApiError ? e.message : 'Something went wrong.');

const post = <T,>(path: string, body: object) =>
  apiFetch<T>(path, { method: 'POST', body: JSON.stringify(body) });

function Lists({
  lists,
  empty,
  picked,
  onPick,
  busy,
}: {
  lists: { volunteers: Card[]; teams: Card[] };
  empty: [string, string];
  picked?: string[];
  onPick?: (id: string, on: boolean) => void;
  busy?: boolean;
}) {
  return (
    [
      ['Volunteers', 'Volunteer', lists.volunteers, empty[0]],
      ['Rescue teams', 'Team', lists.teams, empty[1]],
    ] as const
  ).map(([title, kind, list, none]) => (
    <section key={title} className="space-y-2" aria-busy={busy}>
      <h3 className="text-base font-semibold">
        {title}{' '}
        <span className="text-muted-foreground font-normal tabular-nums">({list.length})</span>
      </h3>
      {list.length === 0 ? (
        <p className="text-muted-foreground">{none}</p>
      ) : (
        <ol className="space-y-3">
          {list.map((c) => (
            <RecommendationCard
              key={c.id}
              rank={c.rank}
              rec={toRec(c, kind)}
              checked={picked?.includes(c.id)}
              onCheckedChange={onPick && ((v) => onPick(c.id, v))}
            />
          ))}
        </ol>
      )}
    </section>
  ));
}

/**
 * PRD F7/F8 shortlists for one request, each with its score breakdown and reason. With
 * `selectable` (the on-site commander) the cards get checkboxes and the DecisionBar sends the
 * ticked responders for approval or rejects the recommendation (F9 level 1).
 */
export function Recommendations({
  requestRef,
  hazard,
  selectable,
  onSent,
}: {
  requestRef: string;
  hazard: string;
  selectable: boolean;
  /** Told what was sent, so the request detail can keep saying it once this list is replaced. */
  onSent?: (message: string) => void;
}) {
  const qc = useQueryClient();
  // Names of ticked responders, kept so a notice can name one that later drops off the list.
  const [names, setNames] = useState<Record<string, string>>({});
  // null = the hazard's default, chosen by the server.
  const [skills, setSkills] = useState<SkillCode[] | null>(null);
  const [picked, setPicked] = useState<string[]>([]);
  const [rejecting, setRejecting] = useState(false);
  const [reason, setReason] = useState('');
  const [notice, setNotice] = useState<string | null>(null);
  const q = useQuery({
    queryKey: ['recommendations', requestRef, skills],
    queryFn: () =>
      apiFetch<Shortlists>(
        `/api/requests/${requestRef}/recommendations${skills ? `?skills=${skills.join(',')}` : ''}`,
      ),
    refetchInterval: 5000,
    placeholderData: (prev) => prev,
  });
  const required = skills ?? q.data?.requiredSkills ?? [];
  const toggle = (code: SkillCode) =>
    setSkills(
      required.includes(code)
        ? required.filter((c) => c !== code)
        : CODES.filter((c) => c === code || required.includes(c)),
    );

  // Only ticked responders still on screen are sent; re-ranking can drop one.
  const volunteerIds = picked.filter((id) => q.data?.volunteers.some((c) => c.id === id));
  const teamIds = picked.filter((id) => q.data?.teams.some((c) => c.id === id));
  const count = volunteerIds.length + teamIds.length;
  const dropped = q.data
    ? picked.filter((id) => !volunteerIds.includes(id) && !teamIds.includes(id))
    : [];
  const pick = (id: string, on: boolean) => {
    setPicked((cur) => (on ? [...cur, id] : cur.filter((x) => x !== id)));
    const card = [...(q.data?.volunteers ?? []), ...(q.data?.teams ?? [])].find((c) => c.id === id);
    if (on && card) setNames((cur) => ({ ...cur, [id]: card.name }));
  };

  const send = useMutation({
    mutationFn: () =>
      post(`/api/requests/${requestRef}/selections`, {
        requiredSkills: required,
        volunteerIds,
        teamIds,
      }),
    onSuccess: () => {
      const n = count;
      onSent?.(
        `Sent ${String(n)} responder${n === 1 ? '' : 's'} for approval. Nothing is dispatched until an office commander approves.`,
      );
      setPicked([]);
      return qc.invalidateQueries({ queryKey: ['queue'] });
    },
  });
  const reject = useMutation({
    mutationFn: () =>
      post(`/api/requests/${requestRef}/rejections`, {
        requiredSkills: required,
        reason: reason.trim() || undefined,
      }),
    onSuccess: () => {
      setRejecting(false);
      setReason('');
      setPicked([]);
      setNotice('Recommendation rejected and logged. The request stays pending.');
    },
  });
  const error = send.error ?? reject.error;

  return (
    <div className="space-y-6">
      <section className="space-y-2">
        <h3 className="text-base font-semibold">Required skills</h3>
        <div className="flex flex-wrap gap-2" role="group" aria-label="Required skills">
          {CODES.map((code) => {
            const on = required.includes(code);
            const last = on && required.length === 1;
            return (
              <button
                key={code}
                type="button"
                aria-pressed={on}
                disabled={last || !q.data}
                title={last ? 'At least one skill is required.' : undefined}
                onClick={() => toggle(code)}
                className={cn(
                  'focus-visible:ring-ring min-h-9 rounded-full border px-3 text-sm focus-visible:ring-2 focus-visible:outline-none disabled:cursor-not-allowed',
                  on
                    ? 'border-primary bg-primary text-primary-foreground'
                    : 'border-input text-foreground hover:bg-muted',
                )}
              >
                {on ? '✓ ' : ''}
                {SKILL_LABEL[code]}
              </button>
            );
          })}
        </div>
        <p className="text-muted-foreground text-xs">
          {skills ? (
            <button
              type="button"
              onClick={() => setSkills(null)}
              className="text-primary underline-offset-4 hover:underline"
            >
              Reset to the {hazard.toLowerCase()} default
            </button>
          ) : (
            `Default for ${hazard.toLowerCase()}.`
          )}{' '}
          Only verified skills count.
        </p>
      </section>

      {q.isPending ? (
        <p className="text-muted-foreground">Ranking responders…</p>
      ) : q.error && !q.data ? (
        <p role="alert" className="text-destructive">
          {q.error instanceof ApiError ? q.error.message : 'Could not load recommendations.'}
        </p>
      ) : (
        <Lists
          lists={q.data}
          empty={[
            'No available volunteers with a verified skill within 25 km of the request.',
            'No available teams.',
          ]}
          picked={selectable ? picked : undefined}
          onPick={selectable ? pick : undefined}
          busy={q.isFetching}
        />
      )}

      {selectable && (
        <div
          className="bg-background sticky bottom-0 -mx-4 border-t p-4 lg:-mx-6 lg:px-6"
          aria-live="polite"
        >
          {error && (
            <p role="alert" className="mb-3 text-destructive">
              {errorText(error)}
            </p>
          )}
          {notice && !error && <p className="mb-3 text-success">{notice}</p>}
          {dropped.length > 0 && (
            <p className="mb-3 text-warning">
              {dropped.map((id) => names[id] ?? 'A responder').join(', ')} is no longer on the
              shortlist (unavailable, busy or out of range) and will not be sent.
            </p>
          )}
          {rejecting ? (
            <div className="space-y-2">
              <Label htmlFor={`reject-${requestRef}`}>Reason for rejecting (optional)</Label>
              <Textarea
                id={`reject-${requestRef}`}
                value={reason}
                maxLength={500}
                onChange={(e) => setReason(e.target.value)}
              />
              <div className="flex flex-wrap justify-end gap-2">
                <Button variant="outline" onClick={() => setRejecting(false)}>
                  Cancel
                </Button>
                <Button disabled={reject.isPending} onClick={() => reject.mutate()}>
                  Reject recommendation
                </Button>
              </div>
            </div>
          ) : (
            <div className="flex flex-wrap items-center justify-end gap-2">
              <span className="text-muted-foreground mr-auto">
                {count === 0 ? 'Tick the responders to send.' : `${String(count)} selected`}
              </span>
              <Button
                variant="outline"
                disabled={!q.data}
                onClick={() => {
                  setNotice(null);
                  setRejecting(true);
                }}
              >
                Reject
              </Button>
              <Button
                disabled={count === 0 || send.isPending}
                onClick={() => {
                  setNotice(null);
                  send.mutate();
                }}
              >
                {count === 0 ? 'Send for approval' : `Send ${String(count)} for approval`}
              </Button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

/**
 * A selection awaiting approval: the exact cards the on-site commander sent, read-only.
 * The office commander approves all of it or sends it back with a reason (F9 level 2, D-050).
 */
export function AwaitingApproval({
  requestRef,
  selection,
  canDecide,
  onDecided,
}: {
  requestRef: string;
  selection: Selection;
  canDecide: boolean;
  /** Told what happened, so the request detail can keep saying it after this panel closes. */
  onDecided: (message: string) => void;
}) {
  const qc = useQueryClient();
  const [sendingBack, setSendingBack] = useState(false);
  const [reason, setReason] = useState('');
  const done = () => qc.invalidateQueries({ queryKey: ['queue'] });
  const approve = useMutation({
    mutationFn: () =>
      post<{ offered: number; deployed: number; skipped: string[] }>(
        `/api/selections/${selection.id}/approve`,
        {},
      ),
    onSuccess: (r) => {
      const plural = (n: number, one: string) => `${String(n)} ${one}${n === 1 ? '' : 's'}`;
      onDecided(
        `Approved: ${plural(r.offered, 'offer')} sent, ${plural(r.deployed, 'team')} deployed.` +
          (r.skipped.length
            ? ` Not dispatched because no longer available: ${r.skipped.join(', ')}.`
            : ''),
      );
      return done();
    },
  });
  const sendBack = useMutation({
    mutationFn: () => post(`/api/selections/${selection.id}/send-back`, { reason: reason.trim() }),
    onSuccess: () => {
      onDecided('Sent back to the on-site commander.');
      return done();
    },
  });
  const all = [
    ...selection.volunteers.map((c) => toRec(c, 'Volunteer')),
    ...selection.teams.map((c) => toRec(c, 'Team')),
  ];
  const error = approve.error ?? sendBack.error;

  return (
    <div className="space-y-6">
      <section className="space-y-2">
        <h3 className="flex flex-wrap items-center gap-2 text-base font-semibold">
          Selection <StatusBadge status="Awaiting approval" />
        </h3>
        <p className="text-muted-foreground text-sm">
          Selected by {selection.selectedBy} at {clock(selection.selectedAt)} for these skills:
        </p>
        <div className="flex flex-wrap gap-1">
          {selection.requiredSkills.map((s) => (
            <SkillChip key={s} skill={SKILL_LABEL[s]} verified />
          ))}
        </div>
      </section>

      <Lists lists={selection} empty={['No volunteers selected.', 'No teams selected.']} />

      <div
        className="bg-background sticky bottom-0 -mx-4 border-t p-4 lg:-mx-6 lg:px-6"
        aria-live="polite"
      >
        {error && (
          <p role="alert" className="mb-3 text-destructive">
            {errorText(error)}
          </p>
        )}
        {!canDecide ? (
          <p className="text-muted-foreground">Waiting for an office commander to approve.</p>
        ) : sendingBack ? (
          <div className="space-y-2">
            <Label htmlFor={`sendback-${requestRef}`}>Reason for sending back (required)</Label>
            <Textarea
              id={`sendback-${requestRef}`}
              value={reason}
              maxLength={500}
              onChange={(e) => setReason(e.target.value)}
            />
            <div className="flex flex-wrap justify-end gap-2">
              <Button variant="outline" onClick={() => setSendingBack(false)}>
                Cancel
              </Button>
              <Button
                disabled={reason.trim() === '' || sendBack.isPending}
                onClick={() => sendBack.mutate()}
              >
                Send back
              </Button>
            </div>
          </div>
        ) : (
          <div className="flex flex-wrap items-center justify-end gap-2">
            <Button variant="outline" onClick={() => setSendingBack(true)}>
              Send back
            </Button>
            <AlertDialog>
              <AlertDialogTrigger asChild>
                <Button disabled={approve.isPending}>
                  Approve {all.length} responder{all.length === 1 ? '' : 's'}
                </Button>
              </AlertDialogTrigger>
              <AlertDialogContent>
                <AlertDialogHeader>
                  <AlertDialogTitle>Approve dispatch for {requestRef}?</AlertDialogTitle>
                  <AlertDialogDescription>
                    Volunteers get an offer they can accept or decline. Teams are marked Deployed.
                    This is recorded in the audit log and cannot be undone here.
                  </AlertDialogDescription>
                </AlertDialogHeader>
                <ul className="divide-y rounded-lg border text-sm">
                  {all.map((x) => (
                    <li key={x.id} className="flex justify-between gap-4 px-3 py-2">
                      <span className="font-medium">{x.name}</span>
                      <span className="text-muted-foreground">
                        {x.kind} · {x.km.toFixed(1)} km
                      </span>
                    </li>
                  ))}
                </ul>
                <AlertDialogFooter>
                  <AlertDialogCancel>Cancel</AlertDialogCancel>
                  <AlertDialogAction onClick={() => approve.mutate()}>
                    Approve {all.length}
                  </AlertDialogAction>
                </AlertDialogFooter>
              </AlertDialogContent>
            </AlertDialog>
          </div>
        )}
      </div>
    </div>
  );
}
