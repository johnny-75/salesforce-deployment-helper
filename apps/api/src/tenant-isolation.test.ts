import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { ROLES, type Role } from '@sfdh/types';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from './app.factory.js';
import { DEV_USER_HEADER } from './auth/authenticator.js';
import { EMAIL_QUEUE_TOKEN, type MemoryEmailQueue } from './email/email-queue.js';

const appUrl = process.env.DATABASE_URL;
const ownerUrl = process.env.MIGRATE_DATABASE_URL;
if (process.env.CI && (!appUrl || !ownerUrl)) {
  throw new Error('CI must run the database tests: set DATABASE_URL and MIGRATE_DATABASE_URL.');
}

interface Fixture {
  tenantId: string;
  users: Record<Role | 'invited', string>;
  emails: Record<Role | 'invited', string>;
}

function fixture(label: string): Fixture {
  const tenantId = randomUUID();
  const keys = [...ROLES, 'invited'] as const;
  const users = Object.fromEntries(keys.map((k) => [k, randomUUID()])) as Fixture['users'];
  const emails = Object.fromEntries(
    keys.map((k) => [k, `${k}-${tenantId.slice(0, 8)}@${label}.test`]),
  ) as Fixture['emails'];
  return { tenantId, users, emails };
}

// Needs a migrated database and the app role (pnpm db:setup). CI provides both.
describe.skipIf(!appUrl || !ownerUrl)('API tenant isolation and RBAC', () => {
  const a = fixture('tenant-a');
  const b = fixture('tenant-b');
  let owner: pg.Client;
  let app: NestFastifyApplication;

  async function call(
    as: string | undefined,
    method: 'GET' | 'POST' | 'PATCH',
    url: string,
    payload?: object,
  ) {
    const res = await app.inject({
      method,
      url,
      headers: as ? { [DEV_USER_HEADER]: as } : {},
      ...(payload && { payload }),
    });
    return { status: res.statusCode, body: res.json() as Record<string, unknown> };
  }

  beforeAll(async () => {
    owner = new pg.Client({ connectionString: ownerUrl });
    await owner.connect();
    for (const f of [a, b]) {
      await owner.query(
        `INSERT INTO tenants (id, slug, name, updated_at) VALUES ($1::uuid, $1::text, $1::text, now())`,
        [f.tenantId],
      );
      for (const key of [...ROLES, 'invited'] as const) {
        await owner.query(
          `INSERT INTO users (id, tenant_id, email, role, status, updated_at)
           VALUES ($1, $2, $3, $4, $5, now())`,
          [
            f.users[key],
            f.tenantId,
            f.emails[key],
            key === 'invited' ? 'viewer' : key,
            key === 'invited' ? 'invited' : 'active',
          ],
        );
      }
    }
    app = await createApp();
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
  });

  afterAll(async () => {
    await app?.close();
    const tenants = [a.tenantId, b.tenantId];
    await owner?.query('DELETE FROM users WHERE tenant_id = ANY($1::uuid[])', [tenants]);
    await owner?.query('DELETE FROM tenants WHERE id = ANY($1::uuid[])', [tenants]);
    await owner?.end();
  });

  describe('authentication', () => {
    it('keeps /health public', async () => {
      expect((await call(undefined, 'GET', '/health')).status).toBe(200);
    });

    it.each([
      ['no user', undefined],
      ['an unknown user', randomUUID()],
      ['a malformed user id', 'not-a-uuid'],
      ['a user who has not accepted their invitation', a.users.invited],
    ])('rejects %s with a cause and a fix', async (_, as) => {
      const res = await call(as, 'GET', '/v1/me');
      expect(res.status).toBe(401);
      expect(res.body.error).toMatchObject({
        code: 'unauthenticated',
        cause: expect.any(String),
        fix: expect.any(String),
      });
    });
  });

  describe('tenant isolation', () => {
    it.each(ROLES)('GET /v1/users as %s of tenant A returns only tenant A users', async (role) => {
      const res = await call(a.users[role], 'GET', '/v1/users');
      expect(res.status).toBe(200);
      const ids = (res.body.users as { id: string }[]).map((u) => u.id).sort();
      expect(ids).toEqual(Object.values(a.users).sort());
    });

    it('GET /v1/me returns the caller’s own tenant', async () => {
      const res = await call(a.users.viewer, 'GET', '/v1/me');
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ user: { id: a.users.viewer }, tenant: { id: a.tenantId } });
    });

    it('cannot change a user in another tenant (404, unchanged)', async () => {
      const res = await call(a.users.admin, 'PATCH', `/v1/users/${b.users.developer}`, {
        role: 'admin',
      });
      expect(res.status).toBe(404);
      const { rows } = await owner.query('SELECT role FROM users WHERE id = $1', [
        b.users.developer,
      ]);
      expect(rows[0].role).toBe('developer');
    });

    it('inviting an email that exists in another tenant creates a separate user', async () => {
      const res = await call(a.users.admin, 'POST', '/v1/users/invitations', {
        email: b.emails.admin,
        role: 'viewer',
      });
      expect(res.status).toBe(201);
      const { rows } = await owner.query(
        'SELECT tenant_id, role FROM users WHERE email = $1 ORDER BY tenant_id',
        [b.emails.admin],
      );
      expect(rows).toHaveLength(2);
      expect(rows.find((r) => r.tenant_id === b.tenantId)?.role).toBe('admin');
    });

    it('never returns invitation token hashes', async () => {
      const res = await call(a.users.admin, 'GET', '/v1/users');
      expect(JSON.stringify(res.body)).not.toMatch(/inviteTokenHash|invite_token_hash/);
    });
  });

  describe('RBAC', () => {
    const allowed: Record<string, readonly Role[]> = {
      'GET /v1/me': ROLES,
      'GET /v1/users': ROLES,
      'POST /v1/users/invitations': ['admin'],
      'PATCH /v1/users/:id': ['admin'],
    };

    for (const [route, roles] of Object.entries(allowed)) {
      for (const role of ROLES) {
        const expected = roles.includes(role);
        it(`${role} ${expected ? 'can' : 'cannot'} ${route}`, async () => {
          const [method, path] = route.split(' ') as ['GET' | 'POST' | 'PATCH', string];
          const url = path.replace(':id', a.users.viewer);
          const payload =
            method === 'POST'
              ? { email: `rbac-${role}-${randomUUID().slice(0, 8)}@tenant-a.test`, role: 'viewer' }
              : method === 'PATCH'
                ? { role: 'viewer' }
                : undefined;
          const res = await call(a.users[role], method, url, payload);
          if (expected) {
            expect(res.status).toBeLessThan(300);
          } else {
            expect(res.status).toBe(403);
            expect(res.body.error).toMatchObject({ code: 'forbidden', fix: expect.any(String) });
          }
        });
      }
    }
  });

  describe('user management', () => {
    it('invites a user and returns a one-time link', async () => {
      const res = await call(a.users.admin, 'POST', '/v1/users/invitations', {
        email: '  New.Person@Tenant-A.test ',
        role: 'developer',
      });
      expect(res.status).toBe(201);
      expect(res.body).toMatchObject({
        user: { email: 'new.person@tenant-a.test', role: 'developer', status: 'invited' },
        inviteUrl: expect.stringMatching(/^https:\/\/app\.test\/invite\/[\w-]{43}$/),
        email: 'queued',
      });
      // The worker sends the email; the job carries the same token as the returned link.
      const queue = app.get<MemoryEmailQueue>(EMAIL_QUEUE_TOKEN);
      const token = String(res.body.inviteUrl).split('/invite/')[1];
      expect(queue.jobs.at(-1)).toEqual({
        template: 'invitation',
        tenantId: a.tenantId,
        userId: (res.body.user as { id: string }).id,
        token,
        requestId: expect.any(String),
      });
    });

    it('still invites, and returns the link, when the email cannot be queued', async () => {
      const queue = app.get<MemoryEmailQueue>(EMAIL_QUEUE_TOKEN);
      queue.failing = true;
      try {
        const res = await call(a.users.admin, 'POST', '/v1/users/invitations', {
          email: 'no-email@tenant-a.test',
          role: 'viewer',
        });
        expect(res.status).toBe(201);
        expect(res.body).toMatchObject({
          user: { email: 'no-email@tenant-a.test', status: 'invited' },
          inviteUrl: expect.stringMatching(/\/invite\/[\w-]{43}$/),
          email: 'not_queued',
        });
      } finally {
        queue.failing = false;
      }
    });

    it('re-inviting replaces the previous link', async () => {
      const first = await call(a.users.admin, 'POST', '/v1/users/invitations', {
        email: a.emails.invited,
        role: 'viewer',
      });
      const second = await call(a.users.admin, 'POST', '/v1/users/invitations', {
        email: a.emails.invited,
        role: 'developer',
      });
      expect(second.status).toBe(201);
      expect(second.body.inviteUrl).not.toBe(first.body.inviteUrl);
      // A new email goes out with the new link.
      const queue = app.get<MemoryEmailQueue>(EMAIL_QUEUE_TOKEN);
      expect(queue.jobs.at(-1)?.token).toBe(String(second.body.inviteUrl).split('/invite/')[1]);
      expect(second.body.user).toMatchObject({ id: a.users.invited, role: 'developer' });
    });

    it('refuses to invite an existing member', async () => {
      const res = await call(a.users.admin, 'POST', '/v1/users/invitations', {
        email: a.emails.developer,
        role: 'viewer',
      });
      expect(res.status).toBe(409);
    });

    it('rejects invalid input with field-level detail', async () => {
      const res = await call(a.users.admin, 'POST', '/v1/users/invitations', {
        email: 'nope',
        role: 'owner',
      });
      expect(res.status).toBe(400);
      expect((res.body.error as { cause: string }).cause).toMatch(/email.*role/s);
    });

    it('changes a role', async () => {
      const res = await call(a.users.admin, 'PATCH', `/v1/users/${a.users.developer}`, {
        role: 'release_manager',
      });
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ role: 'release_manager' });
      await call(a.users.admin, 'PATCH', `/v1/users/${a.users.developer}`, { role: 'developer' });
    });

    it('will not demote the last active admin, but allows it once there is another', async () => {
      const blocked = await call(a.users.admin, 'PATCH', `/v1/users/${a.users.admin}`, {
        role: 'viewer',
      });
      expect(blocked.status).toBe(409);

      await call(a.users.admin, 'PATCH', `/v1/users/${a.users.release_manager}`, { role: 'admin' });
      const ok = await call(a.users.release_manager, 'PATCH', `/v1/users/${a.users.admin}`, {
        role: 'release_manager',
      });
      expect(ok.status).toBe(200);

      // Restore the fixture.
      await call(a.users.release_manager, 'PATCH', `/v1/users/${a.users.admin}`, { role: 'admin' });
      await call(a.users.admin, 'PATCH', `/v1/users/${a.users.release_manager}`, {
        role: 'release_manager',
      });
    });
  });
});
