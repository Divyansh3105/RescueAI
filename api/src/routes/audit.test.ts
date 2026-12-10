import bcrypt from 'bcryptjs';
import request from 'supertest';
import { beforeEach, describe, expect, it } from 'vitest';
import { app } from '../app.js';
import { db } from '../db/client.js';
import { auditEntries, users, type UserRole } from '../db/schema.js';
import { truncateAll } from '../test/reset.js';

const PASSWORD = 'correct-horse';
const hash = await bcrypt.hash(PASSWORD, 4);
let phoneSeq = 9300000000;

async function signIn(role: UserRole) {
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

interface Entry {
  actor: string;
  role: string;
  action: string;
  targetId: string;
  request: string | null;
}

describe('GET /api/audit', () => {
  beforeEach(truncateAll);

  it('F13: commanders and the Admin read it, newest first, with the actor named', async () => {
    const onsite = await signIn('onsite_commander');
    for (const targetId of ['RQ-1000', 'RQ-1001']) {
      await db.insert(auditEntries).values({
        actorId: onsite.id,
        action: 'onsite_select',
        targetType: 'request',
        targetId,
        snapshot: { responders: [] },
      });
    }
    for (const role of ['onsite_commander', 'office_commander', 'admin'] as const) {
      const { cookie } = await signIn(role);
      const res = await request(app).get('/api/audit').set('Cookie', cookie);
      expect(res.status).toBe(200);
      const { entries } = res.body as { entries: Entry[] };
      expect(entries.map((e) => e.targetId)).toEqual(['RQ-1001', 'RQ-1000']);
      expect(entries.map((e) => e.request)).toEqual(['RQ-1001', 'RQ-1000']);
      expect(entries[0]).toMatchObject({
        actor: 'Test onsite_commander',
        role: 'onsite_commander',
        action: 'onsite_select',
      });
    }
  });

  it('AC18: a volunteer and an anonymous caller cannot read it', async () => {
    expect((await request(app).get('/api/audit')).status).toBe(401);
    const { cookie } = await signIn('volunteer');
    expect((await request(app).get('/api/audit').set('Cookie', cookie)).status).toBe(403);
  });

  it('AC17: there is no route that changes an entry', async () => {
    const { cookie } = await signIn('admin');
    for (const method of ['post', 'put', 'patch', 'delete'] as const) {
      const res = await request(app)[method]('/api/audit').set('Cookie', cookie).send({});
      expect(res.status).toBe(404);
    }
  });
});
