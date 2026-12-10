import bcrypt from 'bcryptjs';
import { eq } from 'drizzle-orm';
import request from 'supertest';
import { beforeEach, describe, expect, it } from 'vitest';
import { app } from '../app.js';
import { db } from '../db/client.js';
import { auditEntries, sessions, users, type UserRole } from '../db/schema.js';
import { truncateAll } from '../test/reset.js';

const PASSWORD = 'correct-horse';
const hash = await bcrypt.hash(PASSWORD, 4);
let phoneSeq = 9400000000;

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
  return { cookie: raw!.split(';')[0]!, id: u!.id, phone };
}

describe('/api/admin/users', () => {
  beforeEach(truncateAll);

  it('AC18: only the Admin may list users or reset a password', async () => {
    const target = await signIn('volunteer');
    const url = `/api/admin/users/${target.id}/reset-password`;
    expect((await request(app).get('/api/admin/users')).status).toBe(401);
    expect((await request(app).post(url)).status).toBe(401);
    for (const role of ['volunteer', 'onsite_commander', 'office_commander'] as const) {
      const { cookie } = await signIn(role);
      expect((await request(app).get('/api/admin/users').set('Cookie', cookie)).status).toBe(403);
      expect((await request(app).post(url).set('Cookie', cookie)).status).toBe(403);
    }
  });

  it('the list has no phone number or hash', async () => {
    const admin = await signIn('admin');
    await signIn('volunteer');
    const res = await request(app).get('/api/admin/users').set('Cookie', admin.cookie);
    const list = (res.body as { users: object[] }).users;
    expect(list).toHaveLength(2);
    for (const u of list) expect(Object.keys(u)).not.toEqual(expect.arrayContaining(['phone']));
    expect(JSON.stringify(res.body)).not.toMatch(/phone|passwordHash/);
  });

  it('AC25: reset issues a one-time password, ends their sessions, audits it', async () => {
    const admin = await signIn('admin');
    const target = await signIn('volunteer');
    const res = await request(app)
      .post(`/api/admin/users/${target.id}/reset-password`)
      .set('Cookie', admin.cookie);
    expect(res.status).toBe(200);
    const { temporaryPassword } = res.body as { temporaryPassword: string };
    expect(temporaryPassword).toHaveLength(10);

    // Old password and old session are dead; the temporary one signs in.
    expect(
      (await request(app).post('/api/auth/login').send({ phone: target.phone, password: PASSWORD }))
        .status,
    ).toBe(401);
    expect((await request(app).get('/api/auth/me').set('Cookie', target.cookie)).status).toBe(401);
    expect(
      (
        await request(app)
          .post('/api/auth/login')
          .send({ phone: target.phone, password: temporaryPassword })
      ).status,
    ).toBe(200);
    expect(await db.select().from(sessions).where(eq(sessions.userId, admin.id))).toHaveLength(1);

    const entries = await db.select().from(auditEntries);
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      actorId: admin.id,
      action: 'password_reset',
      targetId: target.id,
    });
    expect(JSON.stringify(entries)).not.toContain(temporaryPassword);
    expect(JSON.stringify(entries)).not.toContain(target.phone);
    expect(JSON.stringify(res.body)).not.toContain(target.phone);
  });

  it('an unknown user is 404 and the Admin cannot reset themselves', async () => {
    const admin = await signIn('admin');
    const missing = await request(app)
      .post('/api/admin/users/6f1c2f4e-8f5e-4c53-9a53-0f4b1b0d8f11/reset-password')
      .set('Cookie', admin.cookie);
    expect(missing.status).toBe(404);
    const self = await request(app)
      .post(`/api/admin/users/${admin.id}/reset-password`)
      .set('Cookie', admin.cookie);
    expect(self.status).toBe(400);
    expect(await db.select().from(auditEntries)).toHaveLength(0);
  });
});
