import bcrypt from 'bcryptjs';
import request from 'supertest';
import { beforeEach, describe, expect, it } from 'vitest';
import { app } from '../app.js';
import { db } from '../db/client.js';
import { scoringWeights, users, type UserRole } from '../db/schema.js';
import { truncateAll } from '../test/reset.js';

const PASSWORD = 'correct-horse';
const hash = await bcrypt.hash(PASSWORD, 4);

async function signIn(role: UserRole, phone: string): Promise<string> {
  await db.insert(users).values({ name: `Test ${role}`, phone, passwordHash: hash, role });
  const res = await request(app).post('/api/auth/login').send({ phone, password: PASSWORD });
  const raw = ([] as string[])
    .concat(res.headers['set-cookie'] ?? [])
    .find((c) => c.startsWith('sid='));
  return raw!.split(';')[0]!;
}

const URL = '/api/admin/weights';
const valid = {
  w1: 0.4,
  w2: 0.3,
  w3: 0.2,
  w4: 0.1,
  alpha: 1,
  beta: 0,
  gamma: 0,
  freshnessMinutes: 90,
};

interface ErrorBody {
  error: { code: string; fields?: Record<string, string> };
}
const put = (sid: string, body: object) => request(app).put(URL).set('Cookie', sid).send(body);

describe('/api/admin/weights', () => {
  beforeEach(truncateAll);

  it('AC18: only the Admin may read or change weights', async () => {
    const calls = (sid?: string) => {
      const withCookie = (r: request.Test) => (sid ? r.set('Cookie', sid) : r);
      return [withCookie(request(app).get(URL)), withCookie(request(app).put(URL).send(valid))];
    };
    for (const res of await Promise.all(calls())) expect(res.status).toBe(401);
    for (const [role, phone] of [
      ['volunteer', '9000000001'],
      ['onsite_commander', '9000000002'],
      ['office_commander', '9000000003'],
    ] as const) {
      const sid = await signIn(role, phone);
      for (const res of await Promise.all(calls(sid))) expect(res.status).toBe(403);
    }
    const [row] = await db.select().from(scoringWeights);
    expect(row!.w1).toBe(0.25);
  });

  it('AC10: the Admin reads the defaults and saves new weights, and the queue uses them at once', async () => {
    const admin = await signIn('admin', '9000000004');
    const before = await request(app).get(URL).set('Cookie', admin);
    expect(before.status).toBe(200);
    expect(before.body).toMatchObject({ weights: { w1: 0.25, freshnessMinutes: 120 } });
    expect(Object.keys((before.body as { weights: object }).weights)).not.toContain(
      'locationRequestedBy',
    );

    const saved = await put(admin, valid);
    expect(saved.status).toBe(200);
    expect(saved.body).toMatchObject({ weights: valid });

    // Severity 3 -> (3 - 1) / 4 = 0.5, and with alpha = 1 only severity counts.
    await request(app)
      .post('/api/requests')
      .send({ lat: 30.32, lon: 78.03, hazard: 'flood', phone: '9876543210', trapped: 1 });
    const commander = await signIn('onsite_commander', '9000000002');
    const queue = await request(app).get('/api/queue').set('Cookie', commander);
    const [row] = (queue.body as { requests: { score: { total: number } }[] }).requests;
    expect(row!.score.total).toBe(0.5);
  });

  it('AC10: weights that do not add up to 1 are refused and nothing is saved', async () => {
    const admin = await signIn('admin', '9000000004');
    const volunteerSum = await put(admin, { ...valid, w4: 0.5 });
    expect(volunteerSum.status).toBe(400);
    expect((volunteerSum.body as ErrorBody).error.fields).toHaveProperty('w1');

    const prioritySum = await put(admin, { ...valid, beta: 0.2 });
    expect(prioritySum.status).toBe(400);
    expect((prioritySum.body as ErrorBody).error.fields).toHaveProperty('alpha');

    const [row] = await db.select().from(scoringWeights);
    expect(row).toMatchObject({ w1: 0.25, alpha: 1 / 3, freshnessMinutes: 120 });
  });

  it('D-054: w1 + w2 = 0, a weight outside [0, 1] and a bad Freshness window are refused', async () => {
    const admin = await signIn('admin', '9000000004');
    const cases: [object, string][] = [
      [{ ...valid, w1: 0, w2: 0, w3: 0.5, w4: 0.5 }, 'w2'],
      [{ ...valid, w1: 1.2, w2: -0.2, w3: 0, w4: 0 }, 'w1'],
      [{ ...valid, freshnessMinutes: 0 }, 'freshnessMinutes'],
      [{ ...valid, freshnessMinutes: 12.5 }, 'freshnessMinutes'],
      [{ ...valid, gamma: '0' }, 'gamma'],
    ];
    for (const [body, field] of cases) {
      const res = await put(admin, body);
      expect(res.status).toBe(400);
      expect((res.body as ErrorBody).error.fields).toHaveProperty(field);
    }
  });
});
