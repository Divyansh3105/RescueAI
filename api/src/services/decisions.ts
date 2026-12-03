import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import type { PublicUser } from '../auth/sessions.js';
import { db } from '../db/client.js';
import {
  assignments,
  auditEntries,
  rescueRequests,
  selectionResponders,
  selections,
  teams,
  users,
  volunteerProfiles,
} from '../db/schema.js';
import { defaultRequiredSkills, SHORTLIST, type Skill } from '../scoring/responder.js';
import { rankFor, type Card, type Db } from './recommendations.js';
import { refOf } from './requests.js';

// PRD F9: the ONLY code path that creates offers or deployments (ARCHITECTURE.md -> Decision
// service). Each action and its audit entry commit in one transaction (AD10); a DecisionError
// thrown inside rolls both back. Audit snapshots hold names, distances and scores, never
// citizen phone numbers or volunteer coordinates (F13).

export class DecisionError extends Error {
  constructor(
    readonly status: 403 | 404 | 409,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

/** The cards the on-site commander saw and sent; the office commander approves exactly these. */
interface Shown {
  request: string;
  requiredSkills: Skill[];
  volunteers: Card[];
  teams: Card[];
}

const noRequest = () => new DecisionError(404, 'not_found', 'No such request.');
const noSelection = () => new DecisionError(404, 'not_found', 'No such selection.');

async function lockRequest(tx: Db, where: ReturnType<typeof eq>) {
  const [r] = await tx.select().from(rescueRequests).where(where).for('update');
  return r;
}

async function awaiting(tx: Db, requestId: string) {
  const [s] = await tx
    .select({ id: selections.id })
    .from(selections)
    .where(and(eq(selections.requestId, requestId), eq(selections.status, 'awaiting_approval')));
  return s;
}

const sameSet = (a: Skill[], b: Skill[]) => a.length === b.length && a.every((x) => b.includes(x));

/**
 * Level 1, select or modify (PRD F9). Every responder must be eligible right now; any of them
 * may sit outside the top 10. Logged as `onsite_modify` when the required skills differ from
 * the hazard default or a responder is outside the shortlist, else `onsite_select`.
 */
export async function selectResponders(
  actor: PublicUser,
  seq: number,
  input: { requiredSkills: Skill[]; volunteerIds: string[]; teamIds: string[] },
  now: Date,
) {
  return db.transaction(async (tx) => {
    const request = await lockRequest(tx, eq(rescueRequests.seq, seq));
    if (!request) throw noRequest();
    if (request.status !== 'pending' && request.status !== 'in_progress') {
      throw new DecisionError(409, 'request_closed', 'This request is resolved or cancelled.');
    }
    if (await awaiting(tx, request.id)) {
      throw new DecisionError(
        409,
        'selection_pending',
        'A selection for this request is already awaiting approval.',
      );
    }
    const all = await rankFor(tx, request, input.requiredSkills, now, Infinity);
    const pick = (cards: Card[], ids: string[]) =>
      ids.map((id) => {
        const card = cards.find((c) => c.id === id);
        if (!card) {
          throw new DecisionError(
            409,
            'not_eligible',
            'A selected responder is no longer available. Refresh and choose again.',
          );
        }
        return card;
      });
    const shown: Shown = {
      request: refOf(request.seq),
      requiredSkills: input.requiredSkills,
      volunteers: pick(all.volunteers, input.volunteerIds),
      teams: pick(all.teams, input.teamIds),
    };
    const modified =
      !sameSet(input.requiredSkills, defaultRequiredSkills(request.hazard)) ||
      [...shown.volunteers, ...shown.teams].some((c) => c.rank > SHORTLIST);

    const [s] = await tx
      .insert(selections)
      .values({ requestId: request.id, requiredSkills: input.requiredSkills, selectedBy: actor.id })
      .returning({ id: selections.id });
    await tx
      .insert(selectionResponders)
      .values([
        ...input.volunteerIds.map((volunteerId) => ({ selectionId: s!.id, volunteerId })),
        ...input.teamIds.map((teamId) => ({ selectionId: s!.id, teamId })),
      ]);
    await tx.insert(auditEntries).values({
      actorId: actor.id,
      action: modified ? 'onsite_modify' : 'onsite_select',
      targetType: 'selection',
      targetId: s!.id,
      snapshot: shown,
    });
    return { id: s!.id };
  });
}

/** Level 1, reject (PRD F9, AC12): logs the shortlist that was dismissed; the request stays as it was. */
export async function rejectRecommendation(
  actor: PublicUser,
  seq: number,
  input: { requiredSkills?: Skill[]; reason?: string },
  now: Date,
) {
  await db.transaction(async (tx) => {
    const request = await lockRequest(tx, eq(rescueRequests.seq, seq));
    if (!request) throw noRequest();
    if (await awaiting(tx, request.id)) {
      throw new DecisionError(
        409,
        'selection_pending',
        'A selection for this request is already awaiting approval.',
      );
    }
    const requiredSkills = input.requiredSkills ?? defaultRequiredSkills(request.hazard);
    const shortlist = await rankFor(tx, request, requiredSkills, now);
    await tx.insert(auditEntries).values({
      actorId: actor.id,
      action: 'onsite_reject',
      targetType: 'request',
      targetId: refOf(request.seq),
      snapshot: {
        request: refOf(request.seq),
        requiredSkills,
        reason: input.reason ?? null,
        ...shortlist,
      },
    });
  });
}

/** Locks an awaiting selection that `actor` did not create (AC22, D-050). */
async function lockForDecision(tx: Db, actor: PublicUser, id: string) {
  const [s] = await tx.select().from(selections).where(eq(selections.id, id)).for('update');
  if (!s) throw noSelection();
  if (s.selectedBy === actor.id) {
    throw new DecisionError(
      403,
      'same_account',
      'A selection must be decided by a different account from the one that made it.',
    );
  }
  if (s.status !== 'awaiting_approval') {
    throw new DecisionError(409, 'not_awaiting', 'This selection is not awaiting approval.');
  }
  const [entry] = await tx
    .select({ snapshot: auditEntries.snapshot })
    .from(auditEntries)
    .where(
      and(
        eq(auditEntries.targetType, 'selection'),
        eq(auditEntries.targetId, id),
        inArray(auditEntries.action, ['onsite_select', 'onsite_modify']),
      ),
    );
  return { selection: s, shown: entry!.snapshot as Shown };
}

/**
 * Level 2, approve (PRD F9, AC11): all or nothing - the request body cannot name responders.
 * Eligible volunteers get offers and eligible teams become Deployed; anyone who stopped being
 * eligible since the selection is skipped and named in the result.
 */
export async function approveSelection(actor: PublicUser, id: string, now: Date) {
  return db.transaction(async (tx) => {
    const { selection, shown } = await lockForDecision(tx, actor, id);
    const request = (await lockRequest(tx, eq(rescueRequests.id, selection.requestId)))!;
    await tx
      .update(selections)
      .set({ status: 'approved', decidedBy: actor.id, decidedAt: now })
      .where(eq(selections.id, id));

    const current = await rankFor(tx, request, selection.requiredSkills, now, Infinity);
    const eligible = new Set([...current.volunteers, ...current.teams].map((c) => c.id));
    const vols = shown.volunteers.filter((c) => eligible.has(c.id));
    const tms = shown.teams.filter((c) => eligible.has(c.id));
    const skipped = [...shown.volunteers, ...shown.teams].filter((c) => !eligible.has(c.id));

    // ponytail: two approvals racing for one volunteer hit the one-active-assignment index and
    // the second rolls back with a 500; turn that into a 409 if it is ever seen in practice.
    if (vols.length || tms.length) {
      await tx.insert(assignments).values([
        ...vols.map((c) => ({
          requestId: request.id,
          selectionId: id,
          volunteerId: c.id,
          status: 'offered' as const,
        })),
        ...tms.map((c) => ({
          requestId: request.id,
          selectionId: id,
          teamId: c.id,
          status: 'deployed' as const,
        })),
      ]);
    }
    if (vols.length) {
      await tx
        .update(volunteerProfiles)
        .set({ offeredCount: sql`${volunteerProfiles.offeredCount} + 1` })
        .where(
          inArray(
            volunteerProfiles.userId,
            vols.map((c) => c.id),
          ),
        );
    }
    if (tms.length) {
      await tx
        .update(teams)
        .set({ status: 'deployed' })
        .where(
          inArray(
            teams.id,
            tms.map((c) => c.id),
          ),
        );
      // AC16: In Progress on the first deployment (or, later, the first acceptance).
      if (request.status === 'pending') {
        await tx
          .update(rescueRequests)
          .set({ status: 'in_progress' })
          .where(eq(rescueRequests.id, request.id));
      }
    }
    await tx.insert(auditEntries).values({
      actorId: actor.id,
      action: 'office_approve',
      targetType: 'selection',
      targetId: id,
      snapshot: { ...shown, skipped: skipped.map((c) => c.name) },
    });
    return { offered: vols.length, deployed: tms.length, skipped: skipped.map((c) => c.name) };
  });
}

/** Level 2, send back (PRD F9, AC22): nothing is dispatched and the reason is recorded. */
export async function sendBackSelection(actor: PublicUser, id: string, reason: string, now: Date) {
  await db.transaction(async (tx) => {
    const { shown } = await lockForDecision(tx, actor, id);
    await tx
      .update(selections)
      .set({ status: 'sent_back', decidedBy: actor.id, decidedAt: now, reason })
      .where(eq(selections.id, id));
    await tx.insert(auditEntries).values({
      actorId: actor.id,
      action: 'office_send_back',
      targetType: 'selection',
      targetId: id,
      snapshot: { ...shown, reason },
    });
  });
}

/** The latest selection of each request, with what the on-site commander sent, for the queue. */
export async function latestSelections(requestIds: string[]) {
  if (requestIds.length === 0) return new Map<string, never>();
  const rows = await db
    .select()
    .from(selections)
    .where(inArray(selections.requestId, requestIds))
    .orderBy(desc(selections.selectedAt));
  const latest = new Map<string, (typeof rows)[number]>();
  for (const r of rows) if (!latest.has(r.requestId)) latest.set(r.requestId, r);
  const picked = [...latest.values()];
  if (picked.length === 0) return new Map<string, never>();

  const people = await db
    .select({ id: users.id, name: users.name })
    .from(users)
    .where(
      inArray(users.id, [
        ...new Set(
          picked.flatMap((s) => (s.decidedBy ? [s.selectedBy, s.decidedBy] : [s.selectedBy])),
        ),
      ]),
    );
  const entries = await db
    .select({ id: auditEntries.targetId, snapshot: auditEntries.snapshot })
    .from(auditEntries)
    .where(
      and(
        eq(auditEntries.targetType, 'selection'),
        inArray(
          auditEntries.targetId,
          picked.map((s) => s.id),
        ),
        inArray(auditEntries.action, ['onsite_select', 'onsite_modify']),
      ),
    );
  const nameOf = (id: string | null) => people.find((p) => p.id === id)?.name ?? null;

  return new Map(
    picked.map((s) => {
      const shown = entries.find((e) => e.id === s.id)!.snapshot as Shown;
      return [
        s.requestId,
        {
          id: s.id,
          status: s.status,
          requiredSkills: s.requiredSkills,
          selectedBy: nameOf(s.selectedBy),
          selectedAt: s.selectedAt,
          decidedBy: nameOf(s.decidedBy),
          decidedAt: s.decidedAt,
          reason: s.reason,
          volunteers: shown.volunteers,
          teams: shown.teams,
        },
      ];
    }),
  );
}
