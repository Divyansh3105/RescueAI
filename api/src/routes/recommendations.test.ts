import bcrypt from 'bcryptjs';
import { eq } from 'drizzle-orm';
import request from 'supertest';
import { beforeEach, describe, expect, it } from 'vitest';
import { app } from '../app.js';
import { db } from '../db/client.js';
import {
  assignments,
  rescueRequests,
  selections,
  teamCapabilities,
  teams,
  users,
  volunteerProfiles,
  volunteerSkills,
  type UserRole,
} from '../db/schema.js';
import type { Skill } from '../scoring/responder.js';
import { truncateAll } from '../test/reset.js';

const PASSWORD = 'correct-horse';
const hash = await bcrypt.hash(PASSWORD, 4);
let phoneSeq = 9100000000;

async function addUser(role: UserRole, name: string = role, active = true): Promise<string> {
  const [row] = await db
    .insert(users)
    .values({ name, phone: String(phoneSeq++), passwordHash: hash, role, active })
    .returning({ id: users.id });
  return row!.id;
}

async function signIn(role: UserRole): Promise<string> {
  const phone = String(phoneSeq++);
  await db.insert(users).values({ name: role, phone, passwordHash: hash, role });
  const res = await request(app).post('/api/auth/login').send({ phone, password: PASSWORD });
  const raw = ([] as string[])
    .concat(res.headers['set-cookie'] ?? [])
    .find((c) => c.startsWith('sid='));
  return raw!.split(';')[0]!;
}

const SITE = { lat: 30.32, lon: 78.03 };

async function addVolunteer(
  name: string,
  opts: {
    available?: boolean;
    active?: boolean;
    skills?: [Skill, 'verified' | 'unverified' | 'rejected'][];
  } = {},
) {
  const id = await addUser('volunteer', name, opts.active ?? true);
  const verifier = await addUser('onsite_commander');
  await db.insert(volunteerProfiles).values({
    userId: id,
    available: opts.available ?? true,
    lat: SITE.lat + 0.01, // about 1.1 km north
    lon: SITE.lon,
    locationAt: new Date(),
  });
  for (const [skill, status] of opts.skills ?? [
    ['swimming', 'verified'],
    ['first_aid', 'verified'],
  ]) {
    const verified = status !== 'unverified';
    await db.insert(volunteerSkills).values({
      userId: id,
      skill,
      status,
      verifiedBy: verified ? verifier : null,
      verifiedAt: verified ? new Date() : null,
    });
  }
  return id;
}

async function addRequest(): Promise<{ id: string; ref: string }> {
  const [row] = await db
    .insert(rescueRequests)
    .values({ hazard: 'flood', ...SITE, phone: '9876543210', severity: 3 })
    .returning({ id: rescueRequests.id, seq: rescueRequests.seq });
  return { id: row!.id, ref: `RQ-${String(row!.seq)}` };
}

/** Gives a volunteer an active offer through an approved selection (AC7). */
async function offer(requestId: string, volunteerId: string) {
  const onsite = await addUser('onsite_commander');
  const office = await addUser('office_commander');
  const [s] = await db
    .insert(selections)
    .values({
      requestId,
      requiredSkills: ['first_aid'],
      selectedBy: onsite,
      status: 'approved',
      decidedBy: office,
      decidedAt: new Date(),
    })
    .returning({ id: selections.id });
  await db
    .insert(assignments)
    .values({ requestId, selectionId: s!.id, volunteerId, status: 'offered' });
}

async function addTeam(name: string, status: 'available' | 'deployed') {
  const [t] = await db
    .insert(teams)
    .values({ name, force: 'sdrf', lat: SITE.lat, lon: SITE.lon + 0.05, status })
    .returning({ id: teams.id });
  await db.insert(teamCapabilities).values([
    { teamId: t!.id, skill: 'swimming' },
    { teamId: t!.id, skill: 'boat_handling' },
  ]);
}

interface Card {
  id: string;
  rank: number;
  name: string;
  km: number;
  reason: string;
  skills: { skill: string; verified: boolean }[];
  score: { total: number; factors: { name: string; value: number; contribution: number }[] };
}
interface Body {
  requiredSkills: string[];
  volunteers: Card[];
  teams: Card[];
}

const get = (cookie: string, ref: string, query = '') =>
  request(app).get(`/api/requests/${ref}/recommendations${query}`).set('Cookie', cookie);

describe('GET /api/requests/:ref/recommendations', () => {
  beforeEach(truncateAll);

  it('AC18: no session is 401; a volunteer and the Admin are refused', async () => {
    const { ref } = await addRequest();
    expect((await request(app).get(`/api/requests/${ref}/recommendations`)).status).toBe(401);
    expect((await get(await signIn('volunteer'), ref)).status).toBe(403);
    expect((await get(await signIn('admin'), ref)).status).toBe(403);
    expect((await get(await signIn('office_commander'), ref)).status).toBe(200);
  });

  it('404 for an unknown or malformed reference, 400 for an unknown skill', async () => {
    const cookie = await signIn('onsite_commander');
    const { ref } = await addRequest();
    expect((await get(cookie, 'RQ-99999')).status).toBe(404);
    expect((await get(cookie, 'nonsense')).status).toBe(404);
    const bad = await get(cookie, ref, '?skills=juggling');
    expect(bad.status).toBe(400);
    expect((bad.body as { error: { fields: { skills: string } } }).error.fields.skills).toEqual(
      expect.any(String),
    );
  });

  it('AC6/AC7: only Available, unassigned, active volunteers with a verified skill are ranked', async () => {
    const cookie = await signIn('onsite_commander');
    const req = await addRequest();
    const good = await addVolunteer('Good');
    await addVolunteer('Unverified', {
      skills: [
        ['swimming', 'unverified'],
        ['first_aid', 'rejected'],
      ],
    });
    await addVolunteer('Unavailable', { available: false });
    await addVolunteer('Deactivated', { active: false });
    await offer(req.id, await addVolunteer('Busy'));
    await addTeam('Ready', 'available');
    await addTeam('Out', 'deployed');

    const res = await get(cookie, req.ref);
    expect(res.status).toBe(200);
    const body = res.body as Body;
    expect(body.requiredSkills).toEqual(['swimming', 'boat_handling', 'first_aid']);
    expect(body.volunteers.map((v) => v.id)).toEqual([good]);
    expect(body.teams.map((t) => t.name)).toEqual(['Ready']);
  });

  it('AC9/F8: contributions add up, every card has a reason, no volunteer coordinates', async () => {
    const cookie = await signIn('onsite_commander');
    const { ref } = await addRequest();
    await addVolunteer('Asha');
    await addTeam('Ready', 'available');
    const body = (await get(cookie, ref)).body as Body;
    for (const card of [...body.volunteers, ...body.teams]) {
      const sum = card.score.factors.reduce((s, f) => s + f.contribution, 0);
      expect(card.score.total).toBeCloseTo(sum, 2);
      expect(card.reason).toMatch(/^Ranked #1: /);
    }
    const [v] = body.volunteers;
    expect(v).toMatchObject({ rank: 1, name: 'Asha', km: 1.1 });
    expect(Object.keys(v!)).not.toContain('lat');
    expect(v!.skills).toEqual([
      { skill: 'swimming', verified: true },
      { skill: 'first_aid', verified: true },
    ]);
  });

  it('F7: the commander can change the required skills', async () => {
    const cookie = await signIn('onsite_commander');
    const { ref } = await addRequest();
    await addVolunteer('Asha');
    const body = (await get(cookie, ref, '?skills=heavy_lifting,heavy_lifting')).body as Body;
    expect(body.requiredSkills).toEqual(['heavy_lifting']);
    expect(body.volunteers[0]!.score.factors.find((f) => f.name === 'Skill')!.value).toBe(0);
  });

  it('F14: records first_recommended_at once, and keeps the first time', async () => {
    const cookie = await signIn('onsite_commander');
    const req = await addRequest();
    const at = async () =>
      (
        await db
          .select({ t: rescueRequests.firstRecommendedAt })
          .from(rescueRequests)
          .where(eq(rescueRequests.id, req.id))
      )[0]!.t;
    expect(await at()).toBeNull();
    await get(cookie, req.ref);
    const first = await at();
    expect(first).toBeInstanceOf(Date);
    await get(cookie, req.ref);
    expect(await at()).toEqual(first);
  });
});
