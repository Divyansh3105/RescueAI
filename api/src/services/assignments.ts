import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import type { PublicUser } from '../auth/sessions.js';
import { db } from '../db/client.js';
import {
  assignments,
  auditEntries,
  rescueRequests,
  selections,
  teams,
  users,
  volunteerProfiles,
  volunteerSkills,
} from '../db/schema.js';
import { distanceKm, SKILLS } from '../scoring/responder.js';
import { DecisionError } from './decisions.js';
import type { Db } from './recommendations.js';
import { FLAGS, refOf } from './requests.js';

// PRD F10. Every change and its audit entry commit together (AD10). A volunteer only ever
// reaches their own assignments; another volunteer's id answers 404, not 403, so ids leak nothing.

const ACTIVE = ['offered', 'accepted', 'deployed'] as const;
const notFound = () => new DecisionError(404, 'not_found', 'No such assignment.');
const round1 = (n: number) => Math.round(n * 10) / 10;

async function lock(tx: Db, id: string) {
  const [a] = await tx.select().from(assignments).where(eq(assignments.id, id)).for('update');
  return a;
}

async function requestOf(tx: Db, id: string) {
  const [r] = await tx.select().from(rescueRequests).where(eq(rescueRequests.id, id)).for('update');
  return r!;
}

const audit = (
  tx: Db,
  actor: PublicUser,
  action: 'offer_accept' | 'offer_decline' | 'offer_withdraw' | 'status_change',
  targetType: 'assignment' | 'request',
  targetId: string,
  snapshot: object,
) => tx.insert(auditEntries).values({ actorId: actor.id, action, targetType, targetId, snapshot });

/**
 * The volunteer's latest assignment and what they need to act on it (PRD F10, AC14): hazard,
 * counts, needed skills and distance, plus the exact location only once they have accepted.
 * Never the citizen's phone, name or free-text description.
 */
export async function myAssignment(volunteerId: string) {
  const [a] = await db
    .select()
    .from(assignments)
    .where(eq(assignments.volunteerId, volunteerId))
    .orderBy(desc(assignments.createdAt))
    .limit(1);
  if (!a) return null;
  const [[r], [s], [me], mine] = await Promise.all([
    db.select().from(rescueRequests).where(eq(rescueRequests.id, a.requestId)),
    db.select().from(selections).where(eq(selections.id, a.selectionId)),
    db.select().from(volunteerProfiles).where(eq(volunteerProfiles.userId, volunteerId)),
    db.select().from(volunteerSkills).where(eq(volunteerSkills.userId, volunteerId)),
  ]);
  const verified = mine.filter((k) => k.status === 'verified').map((k) => k.skill);
  const on = {
    children: r!.flagChildren,
    elderly: r!.flagElderly,
    injured: r!.flagInjured,
    disability: r!.flagDisability,
  };
  return {
    id: a.id,
    status: a.status,
    createdAt: a.createdAt,
    respondedAt: a.respondedAt,
    completedAt: a.completedAt,
    request: {
      ref: refOf(r!.seq),
      hazard: r!.hazard,
      severity: r!.severityOverride ?? r!.severity,
      trapped: r!.trapped,
      injured: r!.injured,
      affected: r!.affected,
      flags: FLAGS.filter((f) => on[f]),
      km:
        me?.lat != null && me.lon != null
          ? round1(distanceKm(r!, { lat: me.lat, lon: me.lon }))
          : null,
      // AC14: the place is shown after acceptance, for going there.
      location: a.status === 'accepted' ? { lat: r!.lat, lon: r!.lon } : null,
    },
    requiredSkills: SKILLS.filter((k) => s!.requiredSkills.includes(k)).map((skill) => ({
      skill,
      verified: verified.includes(skill),
    })),
  };
}

/** Volunteer accepts or declines their own offer (PRD F10, AC13, AC16). */
export async function respond(
  actor: PublicUser,
  id: string,
  answer: 'accept' | 'decline',
  now: Date,
) {
  await db.transaction(async (tx) => {
    const a = await lock(tx, id);
    if (!a || a.volunteerId !== actor.id) throw notFound();
    if (a.status !== 'offered') {
      throw new DecisionError(409, 'not_offered', 'This offer is no longer open.');
    }
    const accept = answer === 'accept';
    await tx
      .update(assignments)
      .set({ status: accept ? 'accepted' : 'declined', respondedAt: now })
      .where(eq(assignments.id, id));
    const counter = accept ? volunteerProfiles.acceptedCount : volunteerProfiles.declinedCount;
    await tx
      .update(volunteerProfiles)
      .set(accept ? { acceptedCount: sql`${counter} + 1` } : { declinedCount: sql`${counter} + 1` })
      .where(eq(volunteerProfiles.userId, actor.id));
    const r = await requestOf(tx, a.requestId);
    // AC16: In Progress on the first acceptance (or deployment). A decline leaves it assignable.
    if (accept && r.status === 'pending') {
      await tx
        .update(rescueRequests)
        .set({ status: 'in_progress' })
        .where(eq(rescueRequests.id, r.id));
    }
    await audit(tx, actor, accept ? 'offer_accept' : 'offer_decline', 'assignment', id, {
      request: refOf(r.seq),
    });
  });
}

/**
 * Completion (PRD F10, AC15). A volunteer completes their own accepted assignment, which raises
 * their completed count and so their Reliability; a commander completes a deployed team, which
 * makes the team Available again.
 */
export async function complete(actor: PublicUser, id: string, now: Date) {
  await db.transaction(async (tx) => {
    const a = await lock(tx, id);
    const volunteer = actor.role === 'volunteer';
    if (!a || (volunteer ? a.volunteerId !== actor.id : a.teamId === null)) throw notFound();
    if (a.status !== (volunteer ? 'accepted' : 'deployed')) {
      throw new DecisionError(409, 'not_active', 'This assignment is not active.');
    }
    await tx
      .update(assignments)
      .set({ status: 'completed', completedAt: now })
      .where(eq(assignments.id, id));
    if (volunteer) {
      await tx
        .update(volunteerProfiles)
        .set({ completedCount: sql`${volunteerProfiles.completedCount} + 1` })
        .where(eq(volunteerProfiles.userId, actor.id));
    } else {
      await tx.update(teams).set({ status: 'available' }).where(eq(teams.id, a.teamId!));
    }
    const r = await requestOf(tx, a.requestId);
    await audit(tx, actor, 'status_change', 'assignment', id, {
      request: refOf(r.seq),
      from: a.status,
      to: 'completed',
    });
  });
}

/** A commander withdraws an offer the volunteer has not answered; it doesn't count against them. */
export async function withdraw(actor: PublicUser, id: string) {
  await db.transaction(async (tx) => {
    const a = await lock(tx, id);
    if (!a || a.volunteerId === null) throw notFound();
    if (a.status !== 'offered') {
      throw new DecisionError(409, 'not_offered', 'Only an unanswered offer can be withdrawn.');
    }
    await tx.update(assignments).set({ status: 'withdrawn' }).where(eq(assignments.id, id));
    await tx
      .update(volunteerProfiles)
      .set({ withdrawnCount: sql`${volunteerProfiles.withdrawnCount} + 1` })
      .where(eq(volunteerProfiles.userId, a.volunteerId));
    const r = await requestOf(tx, a.requestId);
    await audit(tx, actor, 'offer_withdraw', 'assignment', id, { request: refOf(r.seq) });
  });
}

/**
 * A commander resolves or cancels a request (PRD F10, AC16). Refused while anyone is still
 * offered, accepted or deployed, or a selection is awaiting approval, so nothing is left dangling.
 */
export async function closeRequest(
  actor: PublicUser,
  seq: number,
  status: 'resolved' | 'cancelled',
) {
  await db.transaction(async (tx) => {
    const [r] = await tx
      .select()
      .from(rescueRequests)
      .where(eq(rescueRequests.seq, seq))
      .for('update');
    if (!r) throw new DecisionError(404, 'not_found', 'No such request.');
    if (r.status !== 'pending' && r.status !== 'in_progress') {
      throw new DecisionError(409, 'request_closed', 'This request is already closed.');
    }
    const [busy] = await tx
      .select({ id: assignments.id })
      .from(assignments)
      .where(and(eq(assignments.requestId, r.id), inArray(assignments.status, [...ACTIVE])));
    const [waiting] = await tx
      .select({ id: selections.id })
      .from(selections)
      .where(and(eq(selections.requestId, r.id), eq(selections.status, 'awaiting_approval')));
    if (busy || waiting) {
      throw new DecisionError(
        409,
        'still_active',
        'Complete or withdraw every active assignment, and decide any selection, first.',
      );
    }
    await tx.update(rescueRequests).set({ status }).where(eq(rescueRequests.id, r.id));
    await audit(tx, actor, 'status_change', 'request', refOf(r.seq), {
      request: refOf(r.seq),
      from: r.status,
      to: status,
    });
  });
}

/** Every assignment of each request, for the commanders' queue (PRD F10: declines are visible). */
export async function assignmentsFor(requestIds: string[]) {
  if (requestIds.length === 0) return new Map<string, never[]>();
  const rows = await db
    .select({
      a: assignments,
      volunteer: users.name,
      team: teams.name,
    })
    .from(assignments)
    .leftJoin(users, eq(users.id, assignments.volunteerId))
    .leftJoin(teams, eq(teams.id, assignments.teamId))
    .where(inArray(assignments.requestId, requestIds))
    .orderBy(assignments.createdAt);
  const out = new Map<string, ReturnType<typeof view>[]>();
  function view(x: (typeof rows)[number]) {
    return {
      id: x.a.id,
      kind: x.a.teamId ? ('team' as const) : ('volunteer' as const),
      name: (x.team ?? x.volunteer)!,
      status: x.a.status,
      createdAt: x.a.createdAt,
      respondedAt: x.a.respondedAt,
      completedAt: x.a.completedAt,
    };
  }
  for (const x of rows) out.set(x.a.requestId, [...(out.get(x.a.requestId) ?? []), view(x)]);
  return out;
}
