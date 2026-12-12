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
  SHORTLIST,
  type Point,
  type Ranked,
  type Skill,
  type VolunteerInput,
} from '../scoring/responder.js';
import type { Scored } from '../scoring/request.js';
import { getSettings } from './settings.js';

const round1 = (n: number) => Math.round(n * 10) / 10;

/** The database or an open transaction, so the decision service can rank inside its own. */
export type Db = typeof db | Parameters<Parameters<typeof db.transaction>[0]>[0];

/** One ranked responder as commanders see it: no coordinates, only the distance (AC18). */
export interface Card {
  id: string;
  rank: number;
  name: string;
  km: number;
  skills: { skill: Skill; verified: boolean }[];
  reason: string;
  score: Scored;
}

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
  const lists = await rankFor(db, request, required, now);
  await db
    .update(rescueRequests)
    .set({ firstRecommendedAt: now })
    .where(and(eq(rescueRequests.id, request.id), isNull(rescueRequests.firstRecommendedAt)));
  return { requiredSkills: required, ...lists };
}

/**
 * Ranks every eligible volunteer and team for a location (AC6, AC7): the top 10 by default,
 * all of them with `limit` = Infinity (F9 Modify picks responders outside the shortlist).
 */
export async function rankFor(
  q: Db,
  at: Point,
  required: Skill[],
  now: Date,
  limit = SHORTLIST,
): Promise<{ volunteers: Card[]; teams: Card[] }> {
  const target = { lat: at.lat, lon: at.lon, requiredSkills: required };
  const s = await getSettings(q);
  const weights = { w1: s.w1, w2: s.w2, w3: s.w3, w4: s.w4, freshnessMinutes: s.freshnessMinutes };

  const [profiles, skills, busy, teamRows, caps] = await Promise.all([
    q
      .select({ p: volunteerProfiles, name: users.name })
      .from(volunteerProfiles)
      .innerJoin(users, eq(users.id, volunteerProfiles.userId))
      .where(eq(users.active, true)),
    q.select().from(volunteerSkills),
    q
      .select({ id: assignments.volunteerId })
      .from(assignments)
      .where(inArray(assignments.status, ['offered', 'accepted'])),
    q.select().from(teams),
    q.select().from(teamCapabilities),
  ]);
  // ponytail: loads every volunteer and scores in memory; pre-filter in SQL if a Phase 5
  // timing run against the largest scenario takes more than about a second (PLAN.md).
  const busyIds = new Set(busy.map((b) => b.id));
  const skillMap = new Map<string, typeof skills>();
  for (const k of skills) skillMap.set(k.userId, [...(skillMap.get(k.userId) ?? []), k]);
  const skillsOf = (id: string) => skillMap.get(id) ?? [];
  const profileById = new Map(profiles.map((x) => [x.p.userId, x]));
  const teamById = new Map(teamRows.map((t) => [t.id, t]));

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
  const capMap = new Map<string, Skill[]>();
  for (const c of caps) capMap.set(c.teamId, [...(capMap.get(c.teamId) ?? []), c.skill]);
  const capsOf = (id: string) => capMap.get(id) ?? [];

  const vRanked = shortlistVolunteers(target, volunteers, weights, now, limit);
  const tRanked = shortlistTeams(
    target,
    teamRows.map((t) => ({ ...t, capabilities: capsOf(t.id) })),
    weights,
    limit,
  );

  const card = (
    r: Ranked,
    name: string,
    km: number,
    chips: { skill: Skill; verified: boolean }[],
  ): Card => ({
    id: r.id,
    rank: r.rank,
    name,
    km: round1(km),
    skills: chips,
    reason: r.reason,
    score: r.score,
  });

  return {
    volunteers: vRanked.map((r) => {
      const { p, name } = profileById.get(r.id)!;
      return card(
        r,
        name,
        distanceKm(at, { lat: p.lat!, lon: p.lon! }),
        skillsOf(r.id)
          .filter((k) => k.status !== 'rejected')
          .map((k) => ({ skill: k.skill, verified: k.status === 'verified' })),
      );
    }),
    teams: tRanked.map((r) => {
      const t = teamById.get(r.id)!;
      return card(
        r,
        t.name,
        distanceKm(at, t),
        capsOf(t.id).map((skill) => ({ skill, verified: true })),
      );
    }),
  };
}
