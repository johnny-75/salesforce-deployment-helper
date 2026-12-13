import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { createOperator, disableOperator } from '@sfdh/db';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../app.factory.js';
import { DEV_USER_HEADER } from '../auth/authenticator.js';
import { hashPassword } from '../auth/crypto.js';
import { base32Decode, totpCode, totpStep } from '../auth/totp.js';
import { EMAIL_QUEUE_TOKEN, type MemoryEmailQueue } from '../email/email-queue.js';

const appUrl = process.env.DATABASE_URL;
const ownerUrl = process.env.MIGRATE_DATABASE_URL;
if (process.env.CI && (!appUrl || !ownerUrl)) {
  throw new Error('CI must run the database tests: set DATABASE_URL and MIGRATE_DATABASE_URL.');
}

const OPERATOR_PASSWORD = 'operator password long enough';
const USER_PASSWORD = 'correct horse battery staple';
const COOKIE = 'sfdh_operator_session';

interface Res {
  status: number;
  body: Record<string, unknown>;
  cookies: Record<string, { value: string; raw: string }>;
}

describe.skipIf(!appUrl || !ownerUrl)('operator console', () => {
  const run = randomUUID().slice(0, 8);
  const operatorEmail = `ops-${run}@sfdh.test`;
  const otherOperatorEmail = `ops2-${run}@sfdh.test`;
  // An existing customer workspace with an admin, to prove customers cannot reach the console.
  const customerTenant = randomUUID();
  const customerSlug = `cust-${run}`;
  const customerAdmin = randomUUID();
  const customerAdminEmail = `admin-${run}@cust.test`;
  const createdTenants: string[] = [customerTenant];
  let owner: pg.Client;
  let app: NestFastifyApplication;
  let queue: MemoryEmailQueue;
  let secret = '';
  let session = '';

  async function call(
    method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
    url: string,
    options: { cookie?: string; customerCookie?: string; as?: string; payload?: object } = {},
  ): Promise<Res> {
    const headers: Record<string, string> = {};
    const cookies = [
      options.cookie && `${COOKIE}=${options.cookie}`,
      options.customerCookie && `sfdh_session=${options.customerCookie}`,
    ].filter(Boolean);
    if (cookies.length) headers.cookie = cookies.join('; ');
    if (options.as) headers[DEV_USER_HEADER] = options.as;
    const res = await app.inject({
      method,
      url,
      headers,
      ...(options.payload !== undefined && { payload: options.payload }),
    });
    const out: Res['cookies'] = {};
    const raw = res.headers['set-cookie'];
    for (const line of Array.isArray(raw) ? raw : raw ? [raw] : []) {
      const [pair = ''] = line.split(';');
      const eq = pair.indexOf('=');
      out[pair.slice(0, eq)] = { value: decodeURIComponent(pair.slice(eq + 1)), raw: line };
    }
    let body: Record<string, unknown> = {};
    try {
      body = res.json();
    } catch {
      // 204
    }
    return { status: res.statusCode, body, cookies: out };
  }

  const code = (offset = 0) => totpCode(base32Decode(secret), totpStep(Date.now()) + offset);

  /** Password + current code; clears the last-used step so tests can sign in again quickly. */
  async function signIn(email = operatorEmail): Promise<string> {
    await owner.query('UPDATE operators SET mfa_last_step = NULL WHERE email = $1', [email]);
    const login = await call('POST', '/v1/operator/auth/login', {
      payload: { email, password: OPERATOR_PASSWORD },
    });
    expect(login.body).toEqual({ status: 'mfa_required' });
    const verify = await call('POST', '/v1/operator/auth/mfa/verify', {
      cookie: login.cookies[COOKIE]?.value ?? '',
      payload: { code: code() },
    });
    expect(verify.status).toBe(200);
    return verify.cookies[COOKIE]?.value ?? '';
  }

  async function tenantEvents(tenantId: string, action: string) {
    const { rows } = await owner.query(
      `SELECT actor_type, actor_email, target_id, target_label, metadata FROM audit_events
       WHERE tenant_id = $1 AND action = $2 ORDER BY occurred_at, id`,
      [tenantId, action],
    );
    return rows as {
      actor_type: string;
      actor_email: string;
      target_id: string;
      target_label: string;
      metadata: Record<string, unknown>;
    }[];
  }

  async function operatorEvents(action: string, targetId?: string) {
    const { rows } = await owner.query(
      `SELECT operator_email, target_id, target_label, metadata FROM operator_audit_events
       WHERE action = $1 AND ($2::text IS NULL OR target_id = $2) ORDER BY occurred_at, id`,
      [action, targetId ?? null],
    );
    return rows as {
      operator_email: string;
      target_id: string;
      metadata: Record<string, unknown>;
    }[];
  }

  async function createWorkspace(
    slug: string,
    adminEmail = `first-${slug.replace(/[^a-z0-9-]/gi, 'x').slice(0, 40)}@new.test`,
  ) {
    const res = await call('POST', '/v1/operator/workspaces', {
      cookie: session,
      payload: { name: `Company ${slug}`, slug, adminEmail },
    });
    const id = (res.body.workspace as { id?: string } | undefined)?.id;
    if (id) createdTenants.push(id);
    return res;
  }

  beforeAll(async () => {
    owner = new pg.Client({ connectionString: ownerUrl });
    await owner.connect();
    await owner.query(
      `INSERT INTO tenants (id, slug, name, updated_at) VALUES ($1, $2, $2, now())`,
      [customerTenant, customerSlug],
    );
    await owner.query(
      `INSERT INTO users (id, tenant_id, email, role, status, password_hash, updated_at)
       VALUES ($1, $2, $3, 'admin', 'active', $4, now())`,
      [customerAdmin, customerTenant, customerAdminEmail, await hashPassword(USER_PASSWORD)],
    );
    app = await createApp();
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
    queue = app.get<MemoryEmailQueue>(EMAIL_QUEUE_TOKEN);
  });

  afterAll(async () => {
    await app?.close();
    for (const table of ['sessions', 'mfa_recovery_codes', 'users']) {
      await owner?.query(`DELETE FROM ${table} WHERE tenant_id = ANY($1::uuid[])`, [
        createdTenants,
      ]);
    }
    await owner?.query('DELETE FROM tenants WHERE id = ANY($1::uuid[])', [createdTenants]);
    // Audit events (both logs) are append-only and stay.
    await owner?.query(
      `DELETE FROM operator_sessions WHERE operator_id IN (SELECT id FROM operators WHERE email = ANY($1))`,
      [[operatorEmail, otherOperatorEmail]],
    );
    await owner?.query('DELETE FROM operators WHERE email = ANY($1)', [
      [operatorEmail, otherOperatorEmail],
    ]);
    await owner?.end();
  });

  describe('operator sign-in', () => {
    let setupToken = '';

    it('is set up from a one-time link printed by create-operator, with MFA required', async () => {
      const created = await createOperator(ownerUrl ?? '', {
        email: operatorEmail,
        name: 'Olive Operator',
        reset: false,
      });
      setupToken = created.token;

      const check = await call('POST', '/v1/operator/auth/setup/check', {
        payload: { token: setupToken },
      });
      expect(check.status).toBe(200);
      expect(check.body).toMatchObject({ email: operatorEmail, name: 'Olive Operator' });

      const weak = await call('POST', '/v1/operator/auth/setup', {
        payload: { token: setupToken, password: 'too short' },
      });
      expect(weak.status).toBe(400);

      const setup = await call('POST', '/v1/operator/auth/setup', {
        payload: { token: setupToken, password: OPERATOR_PASSWORD },
      });
      expect(setup.status).toBe(200);
      expect(setup.body.status).toBe('mfa_setup_required');
      secret = setup.body.secret as string;
      const pending = setup.cookies[COOKIE];
      expect(pending?.raw).toMatch(/HttpOnly/);
      expect(pending?.raw).toMatch(/SameSite=Strict/);

      // The password alone does not reach the console.
      const early = await call('GET', '/v1/operator/workspaces', { cookie: pending?.value ?? '' });
      expect(early.status).toBe(401);
      expect(early.body.error).toMatchObject({ code: 'mfa_required' });

      const verify = await call('POST', '/v1/operator/auth/mfa/verify', {
        cookie: pending?.value ?? '',
        payload: { code: code() },
      });
      expect(verify.status).toBe(200);
      expect(verify.body).toEqual({ status: 'signed_in' });
      session = verify.cookies[COOKIE]?.value ?? '';

      const me = await call('GET', '/v1/operator/me', { cookie: session });
      expect(me.status).toBe(200);
      expect(me.body).toMatchObject({
        operator: { email: operatorEmail, name: 'Olive Operator' },
        idleTimeoutMinutes: 60,
      });
      expect(await operatorEvents('operator.mfa.enrolled')).not.toHaveLength(0);
    });

    it('refuses a setup link that was already used', async () => {
      const again = await call('POST', '/v1/operator/auth/setup', {
        payload: { token: setupToken, password: OPERATOR_PASSWORD },
      });
      expect(again.status).toBe(404);
      expect(again.body.error).toMatchObject({ code: 'setup_link_invalid' });
      expect((again.body.error as { fix: string }).fix).toMatch(/create-operator/);
    });

    it('always asks for an authenticator code after the password', async () => {
      await owner.query('UPDATE operators SET mfa_last_step = NULL WHERE email = $1', [
        operatorEmail,
      ]);
      const login = await call('POST', '/v1/operator/auth/login', {
        payload: { email: operatorEmail, password: OPERATOR_PASSWORD },
      });
      expect(login.body).toEqual({ status: 'mfa_required' });
      const wrong = await call('POST', '/v1/operator/auth/mfa/verify', {
        cookie: login.cookies[COOKIE]?.value ?? '',
        payload: { code: '000000' === code() ? '111111' : '000000' },
      });
      expect(wrong.status).toBe(401);
      expect(wrong.body.error).toMatchObject({ code: 'invalid_mfa_code' });
    });

    it('rejects a wrong password and an unknown email the same way', async () => {
      const wrong = await call('POST', '/v1/operator/auth/login', {
        payload: { email: operatorEmail, password: 'not the password' },
      });
      const unknown = await call('POST', '/v1/operator/auth/login', {
        payload: { email: `nobody-${run}@sfdh.test`, password: 'whatever' },
      });
      expect(wrong.status).toBe(401);
      expect(unknown.status).toBe(401);
      expect(wrong.body.error).toMatchObject({ code: 'invalid_credentials' });
      expect((unknown.body.error as { cause: string }).cause).toBe(
        (wrong.body.error as { cause: string }).cause,
      );
      await owner.query('UPDATE operators SET failed_logins = 0 WHERE email = $1', [operatorEmail]);
    });

    it('ends a session after 1 hour without activity', async () => {
      const idle = await signIn();
      await owner.query(
        `UPDATE operator_sessions SET last_seen_at = now() - interval '61 minutes'
         WHERE token_hash = encode(sha256($1::bytea), 'hex')`,
        [idle],
      );
      const res = await call('GET', '/v1/operator/me', { cookie: idle });
      expect(res.status).toBe(401);
      expect((res.body.error as { cause: string }).cause).toMatch(/1 hour without activity/);
    });

    it('signs out', async () => {
      const temp = await signIn();
      const out = await call('POST', '/v1/operator/auth/logout', { cookie: temp });
      expect(out.status).toBe(204);
      expect((await call('GET', '/v1/operator/me', { cookie: temp })).status).toBe(401);
    });
  });

  describe('separation from customer sign-in', () => {
    it('refuses a customer admin, by session cookie or development header', async () => {
      const byHeader = await call('GET', '/v1/operator/workspaces', { as: customerAdmin });
      expect(byHeader.status).toBe(401);
      expect(byHeader.body.error).toMatchObject({ code: 'operator_unauthenticated' });

      const login = await call('POST', '/v1/auth/login', {
        payload: { email: customerAdminEmail, password: USER_PASSWORD },
      });
      const customerSecret = login.body.secret as string;
      const verify = await call('POST', '/v1/auth/mfa/verify', {
        customerCookie: login.cookies.sfdh_session?.value ?? '',
        payload: { code: totpCode(base32Decode(customerSecret), totpStep(Date.now())) },
      });
      const customerCookie = verify.cookies.sfdh_session?.value ?? '';
      expect(customerCookie).not.toBe('');
      for (const [method, url] of [
        ['GET', '/v1/operator/workspaces'],
        ['POST', '/v1/operator/workspaces'],
        ['GET', '/v1/operator/me'],
        ['GET', '/v1/operator/audit-events'],
      ] as const) {
        const res = await call(method, url, {
          customerCookie,
          ...(method === 'POST' && { payload: { name: 'x', slug: 'xyz', adminEmail: 'a@b.test' } }),
        });
        expect(res.status, `${method} ${url}`).toBe(401);
      }
      // A customer cookie whose value is an operator token is not an operator session either.
      const swapped = await call('GET', '/v1/operator/me', { customerCookie: session });
      expect(swapped.status).toBe(401);
    });

    it('does not accept an operator session on customer routes', async () => {
      const res = await call('GET', '/v1/users', { cookie: session });
      expect(res.status).toBe(401);
    });
  });

  describe('workspaces', () => {
    const slug = `acme-${run}`;
    let tenantId = '';
    let firstToken = '';

    it('refuses invalid, reserved and taken slugs with a cause and a fix', async () => {
      for (const [bad, codeName] of [
        ['Acme', 'slug_invalid'],
        ['ab', 'slug_invalid'],
        ['-acme', 'slug_invalid'],
        ['acme corp', 'slug_invalid'],
        ['a'.repeat(41), 'slug_invalid'],
        ['admin', 'slug_reserved'],
        ['api', 'slug_reserved'],
        ['operator', 'slug_reserved'],
        [customerSlug, 'slug_taken'],
      ]) {
        const res = await createWorkspace(bad ?? '');
        expect(res.status, bad).toBe(codeName === 'slug_taken' ? 409 : 400);
        const error = res.body.error as { code: string; cause: string; fix: string };
        expect(error.code, bad).toBe(codeName);
        expect(error.cause.length).toBeGreaterThan(10);
        expect(error.fix.length).toBeGreaterThan(10);
      }
    });

    it('creates a workspace and invites its first admin, emailing the link and showing it once', async () => {
      const before = queue.jobs.length;
      const res = await createWorkspace(slug, `First.Admin-${run}@New.test`);
      expect(res.status).toBe(201);
      const workspace = res.body.workspace as Record<string, unknown>;
      const invitation = res.body.invitation as Record<string, string>;
      tenantId = workspace.id as string;
      expect(workspace).toMatchObject({
        slug,
        name: `Company ${slug}`,
        userCount: 1,
        firstAdmin: { email: `first.admin-${run}@new.test`, status: 'invited', accepted: false },
      });
      expect(invitation).toMatchObject({
        email: `first.admin-${run}@new.test`,
        emailDelivery: 'queued',
      });
      firstToken = invitation.inviteUrl?.split('/invite/')[1] ?? '';
      expect(invitation.inviteUrl).toBe(`https://app.test/invite/${firstToken}`);
      expect(queue.jobs.slice(before)).toEqual([
        expect.objectContaining({ template: 'invitation', tenantId, token: firstToken }),
      ]);

      const { rows } = await owner.query(
        'SELECT role, status, invited_by_id FROM users WHERE tenant_id = $1',
        [tenantId],
      );
      expect(rows).toEqual([{ role: 'admin', status: 'invited', invited_by_id: null }]);

      const created = await tenantEvents(tenantId, 'workspace.created');
      expect(created).toEqual([
        expect.objectContaining({ actor_type: 'operator', actor_email: operatorEmail }),
      ]);
      const invited = await tenantEvents(tenantId, 'user.invited');
      expect(invited[0]).toMatchObject({ actor_type: 'operator', actor_email: operatorEmail });
      expect(await operatorEvents('workspace.created', tenantId)).toEqual([
        expect.objectContaining({ operator_email: operatorEmail }),
      ]);
    });

    it('lists workspaces with details only', async () => {
      const res = await call('GET', '/v1/operator/workspaces', { cookie: session });
      expect(res.status).toBe(200);
      const list = res.body.workspaces as Record<string, unknown>[];
      const mine = list.find((w) => w.id === tenantId);
      expect(Object.keys(mine ?? {}).sort()).toEqual(
        ['createdAt', 'firstAdmin', 'id', 'name', 'slug', 'userCount'].sort(),
      );
      expect(mine).toMatchObject({ userCount: 1, firstAdmin: { accepted: false } });
      expect(list.find((w) => w.id === customerTenant)).toMatchObject({
        slug: customerSlug,
        userCount: 1,
        firstAdmin: { email: customerAdminEmail, accepted: true },
      });
    });

    it('sends the invitation again with a new link; the old one stops working', async () => {
      const res = await call('POST', `/v1/operator/workspaces/${tenantId}/invitation`, {
        cookie: session,
      });
      expect(res.status).toBe(201);
      const newToken = String(res.body.inviteUrl).split('/invite/')[1] ?? '';
      expect(newToken).not.toBe(firstToken);
      expect(queue.jobs.at(-1)).toMatchObject({ template: 'invitation', token: newToken });

      const old = await call('POST', '/v1/auth/invitations/accept', {
        payload: { token: firstToken, password: USER_PASSWORD },
      });
      expect(old.status).toBe(404);
      const accepted = await call('POST', '/v1/auth/invitations/accept', {
        payload: { token: newToken, password: USER_PASSWORD },
      });
      expect(accepted.status).toBe(200);
      expect(await operatorEvents('workspace.invitation.resent', tenantId)).toHaveLength(1);
    });

    it('refuses to send the invitation again once it is accepted', async () => {
      const res = await call('POST', `/v1/operator/workspaces/${tenantId}/invitation`, {
        cookie: session,
      });
      expect(res.status).toBe(409);
      expect((res.body.error as { fix: string }).fix).toMatch(/Users page/);
    });

    it('offers no way to manage a workspace’s users outside emergency recovery', async () => {
      for (const [method, url] of [
        ['POST', `/v1/operator/workspaces/${tenantId}/users`],
        ['PATCH', `/v1/operator/workspaces/${tenantId}/users/${randomUUID()}`],
        ['POST', `/v1/operator/workspaces/${tenantId}/users/${randomUUID()}/sign-out`],
        ['POST', `/v1/operator/workspaces/${tenantId}/users/${randomUUID()}/mfa/reset`],
      ] as const) {
        const res = await call(method, url, { cookie: session, payload: {} });
        expect(res.status, `${method} ${url}`).toBe(404);
      }
      // Customer user routes ignore the operator session entirely.
      const viaUsers = await call('PATCH', `/v1/users/${customerAdmin}`, {
        cookie: session,
        payload: { role: 'viewer' },
      });
      expect(viaUsers.status).toBe(401);
    });
  });

  describe('emergency admin recovery', () => {
    const slug = `locked-${run}`;
    let tenantId = '';
    let adminId = '';
    let developerId = '';

    beforeAll(async () => {
      const res = await createWorkspace(slug, `boss-${run}@locked.test`);
      tenantId = (res.body.workspace as { id: string }).id;
      const { rows } = await owner.query('SELECT id FROM users WHERE tenant_id = $1', [tenantId]);
      adminId = rows[0].id;
      developerId = randomUUID();
      // The admin accepted long ago and set up MFA; a developer joined too.
      await owner.query(
        `UPDATE users SET status = 'active', invite_token_hash = NULL, mfa_secret = 'x',
           mfa_enabled_at = now(), password_hash = $2 WHERE id = $1`,
        [adminId, await hashPassword(USER_PASSWORD)],
      );
      await owner.query(
        `INSERT INTO users (id, tenant_id, email, role, status, updated_at)
         VALUES ($1, $2, $3, 'developer', 'active', now())`,
        [developerId, tenantId, `dev-${run}@locked.test`],
      );
    });

    it('lists only the workspace’s admins', async () => {
      const res = await call('GET', `/v1/operator/workspaces/${tenantId}/recovery/admins`, {
        cookie: session,
      });
      expect(res.status).toBe(200);
      expect(res.body.admins).toEqual([
        expect.objectContaining({ id: adminId, status: 'active', mfaEnabled: true }),
      ]);
    });

    it('requires a note saying how the request was confirmed', async () => {
      const res = await call(
        'POST',
        `/v1/operator/workspaces/${tenantId}/recovery/password-reset`,
        {
          cookie: session,
          payload: { userId: adminId },
        },
      );
      expect(res.status).toBe(400);
      expect((res.body.error as { cause: string }).cause).toMatch(/confirmation/);
    });

    it('cannot reach a non-admin', async () => {
      const res = await call(
        'POST',
        `/v1/operator/workspaces/${tenantId}/recovery/password-reset`,
        {
          cookie: session,
          payload: { userId: developerId, confirmation: 'Ticket SUP-1234 from the CTO' },
        },
      );
      expect(res.status).toBe(404);
    });

    it('issues a reset link with MFA cleared, audits it in both logs and notifies the admins', async () => {
      const confirmation = 'Ticket SUP-1234, called back the CTO on the number in the contract';
      const res = await call(
        'POST',
        `/v1/operator/workspaces/${tenantId}/recovery/password-reset`,
        {
          cookie: session,
          payload: { userId: adminId, confirmation },
        },
      );
      expect(res.status).toBe(201);
      expect(res.body).toMatchObject({
        admin: { id: adminId },
        adminsNotified: 1,
        noticeDelivery: 'queued',
      });
      expect(String(res.body.resetUrl)).toMatch(/^https:\/\/app\.test\/reset-password\//);

      const { rows } = await owner.query(
        'SELECT mfa_secret, mfa_enabled_at, password_reset_token_hash FROM users WHERE id = $1',
        [adminId],
      );
      expect(rows[0]).toMatchObject({ mfa_secret: null, mfa_enabled_at: null });
      expect(rows[0].password_reset_token_hash).not.toBeNull();

      const [recovery] = await tenantEvents(tenantId, 'workspace.admin_recovery');
      expect(recovery).toMatchObject({
        actor_type: 'operator',
        actor_email: operatorEmail,
        target_id: adminId,
        metadata: { recovery: 'password_reset', confirmation },
      });
      const [reset] = await tenantEvents(tenantId, 'user.password_reset.requested');
      expect(reset?.metadata).toMatchObject({ via: 'operator_console', confirmation });
      expect(await tenantEvents(tenantId, 'user.mfa.reset')).toHaveLength(1);
      expect(await operatorEvents('workspace.admin_recovery.password_reset', tenantId)).toEqual([
        expect.objectContaining({ metadata: expect.objectContaining({ confirmation }) }),
      ]);
      expect(queue.jobs.at(-1)).toMatchObject({ template: 'admin_recovery_notice', tenantId });
    });

    it('invites a replacement admin, but never an existing member', async () => {
      const member = await call(
        'POST',
        `/v1/operator/workspaces/${tenantId}/recovery/admin-invitation`,
        {
          cookie: session,
          payload: {
            email: `dev-${run}@locked.test`,
            confirmation: 'Ticket SUP-1235 from the CTO',
          },
        },
      );
      expect(member.status).toBe(409);
      expect((member.body.error as { fix: string }).fix).toMatch(/cannot change/);

      const res = await call(
        'POST',
        `/v1/operator/workspaces/${tenantId}/recovery/admin-invitation`,
        {
          cookie: session,
          payload: {
            email: `new-boss-${run}@locked.test`,
            confirmation: 'Ticket SUP-1235 from the CTO',
          },
        },
      );
      expect(res.status).toBe(201);
      expect(res.body).toMatchObject({
        invitation: { email: `new-boss-${run}@locked.test`, emailDelivery: 'queued' },
        noticeDelivery: 'queued',
      });
      const { rows } = await owner.query(
        'SELECT role, status FROM users WHERE tenant_id = $1 AND email = $2',
        [tenantId, `new-boss-${run}@locked.test`],
      );
      expect(rows).toEqual([{ role: 'admin', status: 'invited' }]);
      const templates = queue.jobs.slice(-2).map((j) => j.template);
      expect(templates).toEqual(['invitation', 'admin_recovery_notice']);
      // The developer was not touched.
      const dev = await owner.query('SELECT role, status FROM users WHERE id = $1', [developerId]);
      expect(dev.rows[0]).toEqual({ role: 'developer', status: 'active' });
    });
  });

  describe('operator audit log', () => {
    it('lists what operators did, newest first, with paging', async () => {
      const first = await call('GET', '/v1/operator/audit-events?limit=2', { cookie: session });
      expect(first.status).toBe(200);
      const events = first.body.events as { action: string; label: string }[];
      expect(events).toHaveLength(2);
      expect(events[0]?.label).toBeTruthy();
      expect(first.body.nextCursor).toBeTruthy();
      const next = await call(
        'GET',
        `/v1/operator/audit-events?limit=2&cursor=${String(first.body.nextCursor)}`,
        { cookie: session },
      );
      expect(next.status).toBe(200);
      expect((next.body.events as { id: string }[])[0]?.id).not.toBe(
        (first.body.events as { id: string }[])[1]?.id,
      );
    });
  });

  describe('disabled operators', () => {
    it('end every session at once and cannot sign in', async () => {
      const other = await createOperator(ownerUrl ?? '', {
        email: otherOperatorEmail,
        reset: false,
      });
      const setup = await call('POST', '/v1/operator/auth/setup', {
        payload: { token: other.token, password: OPERATOR_PASSWORD },
      });
      const otherSecret = setup.body.secret as string;
      const verify = await call('POST', '/v1/operator/auth/mfa/verify', {
        cookie: setup.cookies[COOKIE]?.value ?? '',
        payload: { code: totpCode(base32Decode(otherSecret), totpStep(Date.now())) },
      });
      const otherSession = verify.cookies[COOKIE]?.value ?? '';
      expect((await call('GET', '/v1/operator/me', { cookie: otherSession })).status).toBe(200);

      await disableOperator(ownerUrl ?? '', otherOperatorEmail);
      expect((await call('GET', '/v1/operator/me', { cookie: otherSession })).status).toBe(401);
      const login = await call('POST', '/v1/operator/auth/login', {
        payload: { email: otherOperatorEmail, password: OPERATOR_PASSWORD },
      });
      expect(login.status).toBe(401);
    });
  });
});
