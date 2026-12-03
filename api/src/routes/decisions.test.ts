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
  selections,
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
let phoneSeq = 9200000000;

async function signIn(role: UserRole): Promise<{ cookie: string; id: string }> {
  const phone = String(phoneSeq++);
  const [u] = await db
    .insert(users)
    .values({ name: `Test ${role}`, phone, passwordHash: hash, role })
    .returning({ id: users.id });
  const res = await request(app).post('/api/auth/login').send({ phone, password: PASSWORD });
  const raw = ([] as string[])
    .concat(res.headers['set-cookie'] ?? [])
    .find((c) => c.startsWith('sid='));
  return { cookie: raw!.split(';')[0]!, id: u!.id };
}

const SITE = { lat: 30.32, lon: 78.03 };

/** A request with one eligible volunteer, one unavailable volunteer and one available team. */
async function fixture() {
  const onsite = await signIn('onsite_commander');
  const office = await signIn('office_commander');
  const [req] = await db
    .insert(rescueRequests)
    .values({ hazard: 'flood', ...SITE, phone: '9876543210', severity: 3 })
    .returning({ id: rescueRequests.id, seq: rescueRequests.seq });
  const volunteer = async (name: string, available: boolean) => {
    const [u] = await db
      .insert(users)
      .values({ name, phone: String(phoneSeq++), passwordHash: hash, role: 'volunteer' })
      .returning({ id: users.id });
    await db.insert(volunteerProfiles).values({
      userId: u!.id,
      available,
      lat: SITE.lat + 0.01,
      lon: SITE.lon,
      locationAt: new Date(),
    });
    await db.insert(volunteerSkills).values({
      userId: u!.id,
      skill: 'swimming',
      status: 'verified',
      verifiedBy: onsite.id,
      verifiedAt: new Date(),
    });
    return u!.id;
  };
  const vol = await volunteer('Asha', true);
  const away = await volunteer('Ravi', false);
  const [t] = await db
    .insert(teams)
    .values({ name: 'SDRF Alpha', force: 'sdrf', lat: SITE.lat, lon: SITE.lon + 0.02 })
    .returning({ id: teams.id });
  await db.insert(teamCapabilities).values({ teamId: t!.id, skill: 'boat_handling' });
  return {
    onsite,
    office,
    requestId: req!.id,
    ref: `RQ-${String(req!.seq)}`,
    vol,
    away,
    team: t!.id,
  };
}

type Fixture = Awaited<ReturnType<typeof fixture>>;

const DEFAULT_FLOOD = ['swimming', 'boat_handling', 'first_aid'];

const select = (f: Fixture, body: object, cookie = f.onsite.cookie) =>
  request(app).post(`/api/requests/${f.ref}/selections`).set('Cookie', cookie).send(body);
const approve = (id: string, cookie: string, body: object = {}) =>
  request(app).post(`/api/selections/${id}/approve`).set('Cookie', cookie).send(body);
const sendBack = (id: string, cookie: string, body: object) =>
  request(app).post(`/api/selections/${id}/send-back`).set('Cookie', cookie).send(body);

async function selectBoth(f: Fixture): Promise<string> {
  const res = await select(f, {
    requiredSkills: DEFAULT_FLOOD,
    volunteerIds: [f.vol],
    teamIds: [f.team],
  });
  expect(res.status).toBe(201);
  return (res.body as { id: string }).id;
}

const audit = () => db.select().from(auditEntries);

describe('F9 level 1: on-site select, modify, reject', () => {
  beforeEach(truncateAll);

  it('AC22: only the on-site commander can select; office, volunteer and Admin are refused', async () => {
    const f = await fixture();
    const body = { requiredSkills: DEFAULT_FLOOD, volunteerIds: [f.vol] };
    expect((await request(app).post(`/api/requests/${f.ref}/selections`).send(body)).status).toBe(
      401,
    );
    expect((await select(f, body, f.office.cookie)).status).toBe(403);
    expect((await select(f, body, (await signIn('volunteer')).cookie)).status).toBe(403);
    expect((await select(f, body, (await signIn('admin')).cookie)).status).toBe(403);
    expect(await db.select().from(selections)).toHaveLength(0);
  });

  it('select creates an awaiting selection and an audit entry with what was shown, no personal data', async () => {
    const f = await fixture();
    const id = await selectBoth(f);
    const [s] = await db.select().from(selections);
    expect(s).toMatchObject({ id, status: 'awaiting_approval', selectedBy: f.onsite.id });
    const [entry] = await audit();
    expect(entry).toMatchObject({ action: 'onsite_select', targetId: id, actorId: f.onsite.id });
    const text = JSON.stringify(entry!.snapshot);
    expect(text).toContain('Asha');
    expect(text).toContain('"reason":"Ranked #1');
    expect(text).not.toContain('9876543210');
    expect(text).not.toMatch(/"lat"|"lon"/);
    expect(await db.select().from(assignments)).toHaveLength(0);
  });

  it('the queue shows the latest selection to both commanders', async () => {
    const f = await fixture();
    await selectBoth(f);
    const res = await request(app).get('/api/queue').set('Cookie', f.office.cookie);
    const [row] = (res.body as { requests: { selection: Record<string, unknown> }[] }).requests;
    expect(row!.selection).toMatchObject({
      status: 'awaiting_approval',
      selectedBy: 'Test onsite_commander',
      decidedBy: null,
    });
    expect((row!.selection.volunteers as { name: string }[]).map((v) => v.name)).toEqual(['Asha']);
  });

  it('changed required skills are logged as a modify', async () => {
    const f = await fixture();
    const res = await select(f, { requiredSkills: ['swimming'], volunteerIds: [f.vol] });
    expect(res.status).toBe(201);
    expect((await audit())[0]!.action).toBe('onsite_modify');
  });

  it('an ineligible responder, a second selection or no responder is refused with nothing written', async () => {
    const f = await fixture();
    expect(
      (await select(f, { requiredSkills: DEFAULT_FLOOD, volunteerIds: [f.away] })).status,
    ).toBe(409);
    expect((await select(f, { requiredSkills: DEFAULT_FLOOD })).status).toBe(400);
    expect(await db.select().from(selections)).toHaveLength(0);
    expect(await audit()).toHaveLength(0);
    await selectBoth(f);
    const again = await select(f, { requiredSkills: DEFAULT_FLOOD, volunteerIds: [f.vol] });
    expect(again.status).toBe(409);
    expect((again.body as { error: { code: string } }).error.code).toBe('selection_pending');
  });

  it('AC12: reject leaves the request Pending and records the optional reason', async () => {
    const f = await fixture();
    const res = await request(app)
      .post(`/api/requests/${f.ref}/rejections`)
      .set('Cookie', f.onsite.cookie)
      .send({ reason: 'Road blocked, waiting for a boat team.' });
    expect(res.status).toBe(204);
    const [entry] = await audit();
    expect(entry).toMatchObject({ action: 'onsite_reject', targetId: f.ref });
    expect(entry!.snapshot).toMatchObject({ reason: 'Road blocked, waiting for a boat team.' });
    const [r] = await db.select().from(rescueRequests);
    expect(r!.status).toBe('pending');
    expect(
      (
        await request(app)
          .post(`/api/requests/${f.ref}/rejections`)
          .set('Cookie', f.office.cookie)
          .send({})
      ).status,
    ).toBe(403);
  });
});

describe('F9 level 2: office approve and send back', () => {
  beforeEach(truncateAll);

  it('AC11: approval offers the volunteer, deploys the team, and both steps are audited', async () => {
    const f = await fixture();
    const id = await selectBoth(f);
    const res = await approve(id, f.office.cookie);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ offered: 1, deployed: 1, skipped: [] });

    const rows = await db.select().from(assignments);
    expect(rows.map((a) => a.status).sort()).toEqual(['deployed', 'offered']);
    const [team] = await db.select().from(teams);
    expect(team!.status).toBe('deployed');
    const [profile] = await db
      .select()
      .from(volunteerProfiles)
      .where(eq(volunteerProfiles.userId, f.vol));
    expect(profile!.offeredCount).toBe(1);
    const [r] = await db.select().from(rescueRequests);
    expect(r!.status).toBe('in_progress'); // AC16: first deployment

    // Every assignment's selection is approved and has both audit entries.
    for (const a of rows) {
      const [s] = await db.select().from(selections).where(eq(selections.id, a.selectionId));
      expect(s).toMatchObject({ status: 'approved', decidedBy: f.office.id });
      const actions = (await audit()).filter((e) => e.targetId === s!.id).map((e) => e.action);
      expect(actions.sort()).toEqual(['office_approve', 'onsite_select']);
    }
  });

  it('AC22: the on-site commander cannot approve, and nothing awaiting cannot be approved', async () => {
    const f = await fixture();
    const id = await selectBoth(f);
    expect((await approve(id, f.onsite.cookie)).status).toBe(403);
    expect((await approve('00000000-0000-4000-8000-000000000000', f.office.cookie)).status).toBe(
      404,
    );
    expect((await approve(id, f.office.cookie)).status).toBe(200);
    const twice = await approve(id, f.office.cookie);
    expect(twice.status).toBe(409);
    expect((twice.body as { error: { code: string } }).error.code).toBe('not_awaiting');
  });

  it('AC22: approval is all-or-nothing - a body naming responders is refused', async () => {
    const f = await fixture();
    const id = await selectBoth(f);
    expect((await approve(id, f.office.cookie, { volunteerIds: [f.vol] })).status).toBe(400);
    expect(await db.select().from(assignments)).toHaveLength(0);
    const [s] = await db.select().from(selections);
    expect(s!.status).toBe('awaiting_approval');
  });

  it('AC22/D-050: the account that made a selection cannot approve it, and nothing rolls forward', async () => {
    const f = await fixture();
    // An office account that somehow created a selection (the route forbids it; seed it directly).
    const [s] = await db
      .insert(selections)
      .values({ requestId: f.requestId, requiredSkills: ['swimming'], selectedBy: f.office.id })
      .returning({ id: selections.id });
    await db.insert(auditEntries).values({
      actorId: f.office.id,
      action: 'onsite_select',
      targetType: 'selection',
      targetId: s!.id,
      snapshot: { request: f.ref, requiredSkills: ['swimming'], volunteers: [], teams: [] },
    });
    const res = await approve(s!.id, f.office.cookie);
    expect(res.status).toBe(403);
    expect((res.body as { error: { code: string } }).error.code).toBe('same_account');
    expect(await db.select().from(assignments)).toHaveLength(0);
    expect((await audit()).map((e) => e.action)).toEqual(['onsite_select']);
  });

  it('F9: a responder who became ineligible is skipped and named', async () => {
    const f = await fixture();
    const id = await selectBoth(f);
    await db
      .update(volunteerProfiles)
      .set({ available: false })
      .where(eq(volunteerProfiles.userId, f.vol));
    const res = await approve(id, f.office.cookie);
    expect(res.body).toEqual({ offered: 0, deployed: 1, skipped: ['Asha'] });
    const rows = await db.select().from(assignments);
    expect(rows.map((a) => a.teamId)).toEqual([f.team]);
  });

  it('AC22: send-back needs a reason, dispatches nothing, and the on-site commander can select again', async () => {
    const f = await fixture();
    const id = await selectBoth(f);
    expect((await sendBack(id, f.office.cookie, {})).status).toBe(400);
    expect((await sendBack(id, f.onsite.cookie, { reason: 'x' })).status).toBe(403);
    const res = await sendBack(id, f.office.cookie, { reason: 'Team Alpha is needed elsewhere.' });
    expect(res.status).toBe(204);
    const [s] = await db.select().from(selections);
    expect(s).toMatchObject({ status: 'sent_back', reason: 'Team Alpha is needed elsewhere.' });
    expect(await db.select().from(assignments)).toHaveLength(0);
    const [r] = await db.select().from(rescueRequests);
    expect(r!.status).toBe('pending');
    expect((await audit()).map((e) => e.action).sort()).toEqual([
      'office_send_back',
      'onsite_select',
    ]);
    expect((await approve(id, f.office.cookie)).status).toBe(409);
    expect((await select(f, { requiredSkills: DEFAULT_FLOOD, volunteerIds: [f.vol] })).status).toBe(
      201,
    );
  });
});
