import { and, eq, inArray, isNull } from 'drizzle-orm';
import { db } from '../db/client.js';
import {
  assignments,
  rescueRequests,
  teamCapabilities,
  teams,
  users,
  volunteerProfiles,
  volunteerSkills,
} from '../db/schema.js';
import {
  defaultRequiredSkills,
  distanceKm,
  shortlistTeams,
  shortlistVolunteers,
  type Ranked,
  type Skill,
  type VolunteerInput,
} from '../scoring/responder.js';
import { getSettings } from './settings.js';

const round1 = (n: number) => Math.round(n * 10) / 10;

/**
 * PRD F7/F8: the top-10 volunteer and team shortlists for one request, each with its
 * contributions and reason. Commander-only: names and distances are personal data (AC18);
 * volunteer coordinates are left out entirely. Returns null for an unknown request.
 *
 * Records first_recommended_at the first time (F14) - the one GET side effect RULES.md allows.
 */
export async function recommend(seq: number, requiredSkills: Skill[] | undefined, now: Date) {
  const [request] = await db.select().from(rescueRequests).where(eq(rescueRequests.seq, seq));
  if (!request) return null;
  const required = requiredSkills ?? defaultRequiredSkills(request.hazard);
  const target = { lat: request.lat, lon: request.lon, requiredSkills: required };
  const s = await getSettings();
  const weights = { w1: s.w1, w2: s.w2, w3: s.w3, w4: s.w4, freshnessMinutes: s.freshnessMinutes };

  const [profiles, skills, busy, teamRows, caps] = await Promise.all([
    db
      .select({ p: volunteerProfiles, name: users.name })
      .from(volunteerProfiles)
      .innerJoin(users, eq(users.id, volunteerProfiles.userId))
      .where(eq(users.active, true)),
    db.select().from(volunteerSkills),
    db
      .select({ id: assignments.volunteerId })
      .from(assignments)
      .where(inArray(assignments.status, ['offered', 'accepted'])),
    db.select().from(teams),
    db.select().from(teamCapabilities),
  ]);
  // ponytail: loads every volunteer and scores in memory; pre-filter in SQL if a Phase 5
  // timing run against the largest scenario takes more than about a second (PLAN.md).
  const busyIds = new Set(busy.map((b) => b.id));
  const skillsOf = (id: string) => skills.filter((k) => k.userId === id);

  const volunteers: VolunteerInput[] = profiles.map(({ p }) => ({
    id: p.userId,
    available: p.available,
    activeAssignment: busyIds.has(p.userId),
    skills: skillsOf(p.userId).map((k) => ({ skill: k.skill, status: k.status })),
    location:
      p.lat !== null && p.lon !== null && p.locationAt
        ? { lat: p.lat, lon: p.lon, at: p.locationAt }
        : null,
    offered: p.offeredCount,
    withdrawn: p.withdrawnCount,
    completed: p.completedCount,
  }));
  const capsOf = (id: string) => caps.filter((c) => c.teamId === id).map((c) => c.skill);

  const vRanked = shortlistVolunteers(target, volunteers, weights, now);
  const tRanked = shortlistTeams(
    target,
    teamRows.map((t) => ({ ...t, capabilities: capsOf(t.id) })),
    weights,
  );

  await db
    .update(rescueRequests)
    .set({ firstRecommendedAt: now })
    .where(and(eq(rescueRequests.id, request.id), isNull(rescueRequests.firstRecommendedAt)));

  const card = (
    r: Ranked,
    name: string,
    km: number,
    chips: { skill: Skill; verified: boolean }[],
  ) => ({
    id: r.id,
    rank: r.rank,
    name,
    km: round1(km),
    skills: chips,
    reason: r.reason,
    score: r.score,
  });

  return {
    requiredSkills: required,
    volunteers: vRanked.map((r) => {
      const { p, name } = profiles.find((x) => x.p.userId === r.id)!;
      return card(
        r,
        name,
        distanceKm(request, { lat: p.lat!, lon: p.lon! }),
        skillsOf(r.id)
          .filter((k) => k.status !== 'rejected')
          .map((k) => ({ skill: k.skill, verified: k.status === 'verified' })),
      );
    }),
    teams: tRanked.map((r) => {
      const t = teamRows.find((x) => x.id === r.id)!;
      return card(
        r,
        t.name,
        distanceKm(request, t),
        capsOf(t.id).map((skill) => ({ skill, verified: true })),
      );
    }),
  };
}
