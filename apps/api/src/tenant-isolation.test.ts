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
    method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
    url: string,
    payload?: object,
  ) {
    const res = await app.inject({
      method,
      url,
      headers: as ? { [DEV_USER_HEADER]: as } : {},
      ...(payload && { payload }),
    });
    return {
      status: res.statusCode,
      body: (res.body ? res.json() : {}) as Record<string, unknown>,
    };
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
      expect(queue.jobs.at(-1)).toMatchObject({ template: 'invitation' });
      expect((queue.jobs.at(-1) as { token?: string } | undefined)?.token).toBe(
        String(second.body.inviteUrl).split('/invite/')[1],
      );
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
    it.each(['release_manager', 'developer', 'viewer'] as const)(
      '%s cannot deactivate, reactivate or cancel invitations',
      async (role) => {
        for (const [method, url] of [
          ['POST', `/v1/users/${a.users.developer}/deactivate`],
          ['POST', `/v1/users/${a.users.developer}/reactivate`],
          ['DELETE', `/v1/users/${a.users.invited}/invitation`],
        ] as const) {
          const res = await call(a.users[role], method, url);
          expect(res.status).toBe(403);
          expect(res.body.error).toMatchObject({ code: 'forbidden', fix: expect.any(String) });
        }
      },
    );

    describe('deactivation', () => {
      async function status(id: string): Promise<string | undefined> {
        const { rows } = await owner.query('SELECT status FROM users WHERE id = $1', [id]);
        return rows[0]?.status;
      }

      it('deactivates and reactivates a user, keeping them in the list', async () => {
        const off = await call(a.users.admin, 'POST', `/v1/users/${a.users.viewer}/deactivate`);
        expect(off.status).toBe(200);
        expect(off.body).toMatchObject({ id: a.users.viewer, status: 'disabled' });
        // Deactivating twice is harmless.
        expect(
          (await call(a.users.admin, 'POST', `/v1/users/${a.users.viewer}/deactivate`)).body,
        ).toMatchObject({ status: 'disabled' });

        const blocked = await call(a.users.viewer, 'GET', '/v1/me');
        expect(blocked.status).toBe(401);
        expect((blocked.body.error as { fix: string }).fix).toMatch(/reactivate/);
        const list = await call(a.users.admin, 'GET', '/v1/users');
        expect(list.body.users).toContainEqual(
          expect.objectContaining({ id: a.users.viewer, status: 'disabled' }),
        );

        const reinvite = await call(a.users.admin, 'POST', '/v1/users/invitations', {
          email: a.emails.viewer,
          role: 'viewer',
        });
        expect(reinvite.status).toBe(409);
        expect((reinvite.body.error as { fix: string }).fix).toMatch(/Reactivate the user instead/);

        const on = await call(a.users.admin, 'POST', `/v1/users/${a.users.viewer}/reactivate`);
        expect(on.status).toBe(200);
        expect(on.body).toMatchObject({ status: 'active' });
        expect((await call(a.users.viewer, 'GET', '/v1/me')).status).toBe(200);
      });

      it('never deactivates the last active admin, even by themselves', async () => {
        const res = await call(a.users.admin, 'POST', `/v1/users/${a.users.admin}/deactivate`);
        expect(res.status).toBe(409);
        expect(res.body.error).toMatchObject({
          cause: expect.stringMatching(/only active admin/),
          fix: expect.stringMatching(/^Make another user an admin first/),
        });
        expect(await status(a.users.admin)).toBe('active');
      });

      it('refuses self-deactivation; another admin must do it', async () => {
        await call(a.users.admin, 'PATCH', `/v1/users/${a.users.release_manager}`, {
          role: 'admin',
        });
        try {
          const self = await call(a.users.admin, 'POST', `/v1/users/${a.users.admin}/deactivate`);
          expect(self.status).toBe(409);
          expect((self.body.error as { fix: string }).fix).toMatch(/another admin/);

          // Another admin may deactivate them, and the last remaining admin is then protected.
          const other = await call(
            a.users.release_manager,
            'POST',
            `/v1/users/${a.users.admin}/deactivate`,
          );
          expect(other.status).toBe(200);
          const last = await call(
            a.users.release_manager,
            'POST',
            `/v1/users/${a.users.release_manager}/deactivate`,
          );
          expect(last.status).toBe(409);
          expect((last.body.error as { fix: string }).fix).toMatch(/Make another user an admin/);
        } finally {
          await call(a.users.release_manager, 'POST', `/v1/users/${a.users.admin}/reactivate`);
          await call(a.users.admin, 'PATCH', `/v1/users/${a.users.release_manager}`, {
            role: 'release_manager',
          });
        }
        expect(await status(a.users.admin)).toBe('active');
      });

      it('cannot deactivate a user of another workspace', async () => {
        const res = await call(a.users.admin, 'POST', `/v1/users/${b.users.viewer}/deactivate`);
        expect(res.status).toBe(404);
        expect(await status(b.users.viewer)).toBe('active');
      });

      it('points invited users at cancelling instead', async () => {
        const res = await call(a.users.admin, 'POST', `/v1/users/${a.users.invited}/deactivate`);
        expect(res.status).toBe(409);
        expect((res.body.error as { fix: string }).fix).toMatch(/Cancel the invitation/);
      });
    });

    describe('cancelling invitations', () => {
      it('removes the invitation, kills the link, and allows a fresh invitation later', async () => {
        const email = `cancel-${randomUUID().slice(0, 8)}@tenant-a.test`;
        const invite = await call(a.users.admin, 'POST', '/v1/users/invitations', {
          email,
          role: 'developer',
        });
        const id = (invite.body.user as { id: string }).id;
        const token = String(invite.body.inviteUrl).split('/invite/')[1];

        const res = await call(a.users.admin, 'DELETE', `/v1/users/${id}/invitation`);
        expect(res.status).toBe(204);
        const list = await call(a.users.admin, 'GET', '/v1/users');
        expect((list.body.users as { id: string }[]).map((u) => u.id)).not.toContain(id);

        const accept = await app.inject({
          method: 'POST',
          url: '/v1/auth/invitations/accept',
          payload: { token, password: 'correct horse battery staple', name: 'Late' },
        });
        expect(accept.statusCode).toBe(404);

        const again = await call(a.users.admin, 'POST', '/v1/users/invitations', {
          email,
          role: 'viewer',
        });
        expect(again.status).toBe(201);
        expect(again.body.user).toMatchObject({ email, role: 'viewer', status: 'invited' });
        expect((again.body.user as { id: string }).id).not.toBe(id);

        const { rows } = await owner.query(
          `SELECT actor_id, before, after FROM audit_events
           WHERE tenant_id = $1 AND action = 'user.invitation.cancelled' AND target_id = $2`,
          [a.tenantId, id],
        );
        expect(rows).toEqual([
          {
            actor_id: a.users.admin,
            before: { email, role: 'developer', status: 'invited' },
            after: { status: 'cancelled' },
          },
        ]);
      });

      it('refuses to cancel for someone who already accepted', async () => {
        const res = await call(
          a.users.admin,
          'DELETE',
          `/v1/users/${a.users.developer}/invitation`,
        );
        expect(res.status).toBe(409);
        expect((res.body.error as { fix: string }).fix).toMatch(/Deactivate the user instead/);
        expect((await call(a.users.admin, 'GET', '/v1/users')).body.users).toContainEqual(
          expect.objectContaining({ id: a.users.developer }),
        );
      });

      it('cannot cancel an invitation in another workspace', async () => {
        const res = await call(a.users.admin, 'DELETE', `/v1/users/${b.users.invited}/invitation`);
        expect(res.status).toBe(404);
      });
    });

    it('audits deactivation and reactivation with before and after status', async () => {
      const { rows } = await owner.query(
        `SELECT action, actor_id, before, after FROM audit_events
         WHERE tenant_id = $1 AND target_id = $2 AND action IN ('user.deactivated', 'user.reactivated')
         ORDER BY occurred_at, id`,
        [a.tenantId, a.users.viewer],
      );
      expect(rows.slice(0, 2)).toEqual([
        {
          action: 'user.deactivated',
          actor_id: a.users.admin,
          before: { status: 'active' },
          after: { status: 'disabled' },
        },
        {
          action: 'user.reactivated',
          actor_id: a.users.admin,
          before: { status: 'disabled' },
          after: { status: 'active' },
        },
      ]);
    });
  });
});
