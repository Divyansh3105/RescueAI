import bcrypt from 'bcryptjs';
import { eq } from 'drizzle-orm';
import request from 'supertest';
import { beforeEach, describe, expect, it } from 'vitest';
import { app } from '../app.js';
import { db } from '../db/client.js';
import {
  assignments,
  auditEntries,
  rescueRequests,
  teamCapabilities,
  teams,
  users,
  volunteerProfiles,
  volunteerSkills,
  type UserRole,
} from '../db/schema.js';
import { truncateAll } from '../test/reset.js';

const PASSWORD = 'correct-horse';
const hash = await bcrypt.hash(PASSWORD, 4);
let phoneSeq = 9300000000;

async function signIn(role: UserRole, name = `Test ${role}`) {
  const phone = String(phoneSeq++);
  const [u] = await db
    .insert(users)
    .values({ name, phone, passwordHash: hash, role })
    .returning({ id: users.id });
  const res = await request(app).post('/api/auth/login').send({ phone, password: PASSWORD });
  const raw = ([] as string[])
    .concat(res.headers['set-cookie'] ?? [])
    .find((c) => c.startsWith('sid='));
  return { cookie: raw!.split(';')[0]!, id: u!.id };
}

const SITE = { lat: 30.32, lon: 78.03 };

/**
 * A flood request with a contact name and description, two signed-in volunteers, a team,
 * and an approved selection: an offer to `vol` and a deployment of the team.
 */
async function approved() {
  const onsite = await signIn('onsite_commander');
  const office = await signIn('office_commander');
  const volunteer = async (name: string) => {
    const v = await signIn('volunteer', name);
    await db.insert(volunteerProfiles).values({
      userId: v.id,
      available: true,
      lat: SITE.lat + 0.01,
      lon: SITE.lon,
      locationAt: new Date(),
    });
    await db.insert(volunteerSkills).values({
      userId: v.id,
      skill: 'swimming',
      status: 'verified',
      verifiedBy: onsite.id,
      verifiedAt: new Date(),
    });
    return v;
  };
  const vol = await volunteer('Asha');
  const other = await volunteer('Ravi');
  const [t] = await db
    .insert(teams)
    .values({ name: 'SDRF Alpha', force: 'sdrf', ...SITE })
    .returning({ id: teams.id });
  await db.insert(teamCapabilities).values({ teamId: t!.id, skill: 'boat_handling' });
  const [r] = await db
    .insert(rescueRequests)
    .values({
      hazard: 'flood',
      ...SITE,
      phone: '9876543210',
      contactName: 'Citizen Name',
      description: 'Call me on 9876543210',
      trapped: 2,
      flagChildren: true,
      severity: 4,
    })
    .returning({ id: rescueRequests.id, seq: rescueRequests.seq });
  const ref = `RQ-${String(r!.seq)}`;
  const sel = await request(app)
    .post(`/api/requests/${ref}/selections`)
    .set('Cookie', onsite.cookie)
    .send({
      requiredSkills: ['swimming', 'boat_handling'],
      volunteerIds: [vol.id],
      teamIds: [t!.id],
    });
  await request(app)
    .post(`/api/selections/${(sel.body as { id: string }).id}/approve`)
    .set('Cookie', office.cookie)
    .send({});
  const rows = await db.select().from(assignments);
  const offer = rows.find((a) => a.volunteerId === vol.id)!.id;
  const deployment = rows.find((a) => a.teamId === t!.id)!.id;
  return { onsite, office, vol, other, team: t!.id, requestId: r!.id, ref, offer, deployment };
}

type F = Awaited<ReturnType<typeof approved>>;

const act = (id: string, action: string, cookie: string) =>
  request(app).post(`/api/assignments/${id}/${action}`).set('Cookie', cookie).send({});
const mine = (cookie: string) => request(app).get('/api/me/assignment').set('Cookie', cookie);
const profile = async (f: F) =>
  (await db.select().from(volunteerProfiles).where(eq(volunteerProfiles.userId, f.vol.id)))[0]!;
const requestRow = async (f: F) =>
  (await db.select().from(rescueRequests).where(eq(rescueRequests.id, f.requestId)))[0]!;
const statusOf = async (id: string) =>
  (await db.select().from(assignments).where(eq(assignments.id, id)))[0]!.status;
const actions = async () => (await db.select().from(auditEntries)).map((e) => e.action);
// Team first so the request is still Pending for the volunteer-only checks.
const freshRequest = async (f: F) => {
  await act(f.deployment, 'complete', f.onsite.cookie);
  await db
    .update(rescueRequests)
    .set({ status: 'pending' })
    .where(eq(rescueRequests.id, f.requestId));
};

interface Mine {
  assignment: {
    id: string;
    status: string;
    request: { ref: string; km: number; location: { lat: number } | null; flags: string[] };
    requiredSkills: { skill: string; verified: boolean }[];
  } | null;
}

describe('F10 volunteer side', () => {
  beforeEach(truncateAll);

  it('AC14/AC18: the volunteer sees their own offer without the citizen’s contact or place', async () => {
    const f = await approved();
    const res = await mine(f.vol.cookie);
    expect(res.status).toBe(200);
    const a = (res.body as Mine).assignment!;
    expect(a).toMatchObject({ id: f.offer, status: 'offered' });
    expect(a.request).toMatchObject({ ref: f.ref, km: 1.1, location: null, flags: ['children'] });
    expect(a.requiredSkills).toEqual([
      { skill: 'swimming', verified: true },
      { skill: 'boat_handling', verified: false },
    ]);
    const text = JSON.stringify(res.body);
    for (const secret of ['9876543210', 'Citizen Name', 'Call me'])
      expect(text).not.toContain(secret);
    expect((await mine(f.other.cookie)).body).toEqual({ assignment: null });
    expect((await mine(f.onsite.cookie)).status).toBe(403);
  });

  it('a volunteer cannot act on another volunteer’s offer, or on a team', async () => {
    const f = await approved();
    expect((await act(f.offer, 'accept', f.other.cookie)).status).toBe(404);
    expect((await act(f.deployment, 'complete', f.vol.cookie)).status).toBe(404);
    expect((await act(f.offer, 'withdraw', f.vol.cookie)).status).toBe(403);
    expect(await statusOf(f.offer)).toBe('offered');
  });

  it('AC13/AC14/AC16: accepting moves the request to In Progress and reveals the location', async () => {
    const f = await approved();
    await freshRequest(f);
    expect((await act(f.offer, 'accept', f.vol.cookie)).status).toBe(204);
    expect(await statusOf(f.offer)).toBe('accepted');
    expect((await profile(f)).acceptedCount).toBe(1);
    expect((await requestRow(f)).status).toBe('in_progress');
    expect((await mine(f.vol.cookie)).body).toMatchObject({
      assignment: { status: 'accepted', request: { location: { lat: SITE.lat, lon: SITE.lon } } },
    });
    expect(await actions()).toContain('offer_accept');
    expect((await act(f.offer, 'accept', f.vol.cookie)).status).toBe(409);
  });

  it('AC13: a decline is visible to commanders and the request stays assignable', async () => {
    const f = await approved();
    await freshRequest(f);
    expect((await act(f.offer, 'decline', f.vol.cookie)).status).toBe(204);
    expect((await profile(f)).declinedCount).toBe(1);
    expect((await requestRow(f)).status).toBe('pending');
    const queue = await request(app).get('/api/queue').set('Cookie', f.onsite.cookie);
    const [row] = (
      queue.body as { requests: { assignments: { name: string; status: string }[] }[] }
    ).requests;
    expect(row!.assignments).toContainEqual(
      expect.objectContaining({ name: 'Asha', status: 'declined' }),
    );
    const again = await request(app)
      .post(`/api/requests/${f.ref}/selections`)
      .set('Cookie', f.onsite.cookie)
      .send({ requiredSkills: ['swimming'], volunteerIds: [f.other.id] });
    expect(again.status).toBe(201);
    expect(await actions()).toContain('offer_decline');
  });

  it('AC15: completing raises the completed count, and Reliability uses it', async () => {
    const f = await approved();
    expect((await act(f.offer, 'complete', f.vol.cookie)).status).toBe(409); // not accepted yet
    await act(f.offer, 'accept', f.vol.cookie);
    expect((await act(f.offer, 'complete', f.vol.cookie)).status).toBe(204);
    expect(await statusOf(f.offer)).toBe('completed');
    expect((await profile(f)).completedCount).toBe(1);
    // offered 1, withdrawn 0, completed 1 -> Reliability 1.0, and she is eligible again.
    const recs = await request(app)
      .get(`/api/requests/${f.ref}/recommendations?skills=swimming`)
      .set('Cookie', f.onsite.cookie);
    const asha = (
      recs.body as {
        volunteers: { name: string; score: { factors: { name: string; value: number }[] } }[];
      }
    ).volunteers.find((v) => v.name === 'Asha')!;
    expect(asha.score.factors.find((x) => x.name === 'Reliability')!.value).toBe(1);
  });
});

describe('F10 commander side', () => {
  beforeEach(truncateAll);

  it('a withdrawn offer does not count against the volunteer', async () => {
    const f = await approved();
    expect((await act(f.offer, 'withdraw', f.office.cookie)).status).toBe(204);
    expect(await statusOf(f.offer)).toBe('withdrawn');
    const p = await profile(f);
    expect(p.offeredCount - p.withdrawnCount).toBe(0); // Reliability falls back to 0.5
    expect((await act(f.offer, 'accept', f.vol.cookie)).status).toBe(409);
    expect((await act(f.offer, 'withdraw', f.onsite.cookie)).status).toBe(409);
    expect(await actions()).toContain('offer_withdraw');
  });

  it('a commander completes a team deployment and the team is Available again', async () => {
    const f = await approved();
    expect((await act(f.offer, 'complete', f.onsite.cookie)).status).toBe(404); // not a team
    expect((await act(f.deployment, 'complete', f.onsite.cookie)).status).toBe(204);
    expect(await statusOf(f.deployment)).toBe('completed');
    const [t] = await db.select().from(teams);
    expect(t!.status).toBe('available');
  });

  it('AC16: only commanders close a request, and only once nothing is active', async () => {
    const f = await approved();
    const close = (cookie: string, status: string) =>
      request(app).post(`/api/requests/${f.ref}/close`).set('Cookie', cookie).send({ status });
    expect((await close(f.vol.cookie, 'resolved')).status).toBe(403);
    const busy = await close(f.onsite.cookie, 'resolved');
    expect(busy.status).toBe(409);
    expect((busy.body as { error: { code: string } }).error.code).toBe('still_active');
    await act(f.offer, 'accept', f.vol.cookie);
    await act(f.offer, 'complete', f.vol.cookie);
    await act(f.deployment, 'complete', f.office.cookie);
    expect((await close(f.office.cookie, 'archived')).status).toBe(400);
    expect((await close(f.office.cookie, 'resolved')).status).toBe(204);
    expect((await requestRow(f)).status).toBe('resolved');
    expect((await close(f.office.cookie, 'cancelled')).status).toBe(409);
    const [last] = (await db.select().from(auditEntries)).filter(
      (e) => e.targetType === 'request' && e.action === 'status_change',
    );
    expect(last!.snapshot).toMatchObject({ from: 'in_progress', to: 'resolved' });
  });
});
