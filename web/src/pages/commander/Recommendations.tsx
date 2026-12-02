import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { RecommendationCard } from '@/components/domain';
import { ApiError, apiFetch } from '@/lib/api';
import { cn } from '@/lib/utils';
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

// One card of GET /api/requests/:ref/recommendations.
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

const toRec = (c: Card, kind: Recommendation['kind']): Recommendation => ({
  ...c,
  kind,
  skills: c.skills.map((s) => ({ skill: SKILL_LABEL[s.skill], verified: s.verified })),
});

/**
 * PRD F7/F8: the ranked volunteer and team shortlists for one request, each with its score
 * breakdown and reason. Selecting responders (F9) is not connected yet, so there are no
 * checkboxes.
 */
export function Recommendations({ requestRef, hazard }: { requestRef: string; hazard: string }) {
  // null = the hazard's default, chosen by the server.
  const [skills, setSkills] = useState<SkillCode[] | null>(null);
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

  return (
    <>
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
                    : 'border-input text-slate-700 hover:bg-slate-50',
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
        <p role="alert" className="text-red-700">
          {q.error instanceof ApiError ? q.error.message : 'Could not load recommendations.'}
        </p>
      ) : (
        (
          [
            [
              'Volunteers',
              q.data.volunteers.map((c) => toRec(c, 'Volunteer')),
              'No available volunteers with a verified skill.',
            ],
            ['Rescue teams', q.data.teams.map((c) => toRec(c, 'Team')), 'No available teams.'],
          ] as const
        ).map(([title, list, empty]) => (
          <section key={title} className="space-y-2" aria-busy={q.isFetching}>
            <h3 className="text-base font-semibold">
              {title}{' '}
              <span className="text-muted-foreground font-normal tabular-nums">
                ({list.length})
              </span>
            </h3>
            {list.length === 0 ? (
              <p className="text-muted-foreground">{empty}</p>
            ) : (
              <ol className="space-y-3">
                {list.map((rec, i) => (
                  <RecommendationCard key={rec.id} rank={i + 1} rec={rec} />
                ))}
              </ol>
            )}
          </section>
        ))
      )}
    </>
  );
}
