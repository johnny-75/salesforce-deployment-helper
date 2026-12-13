import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { Database, issuePasswordReset, SYSTEM_ACTOR } from '@sfdh/db';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../app.factory.js';
import { DEV_USER_HEADER } from './authenticator.js';
import { hashPassword, sha256 } from './crypto.js';
import { base32Decode, totpCode, totpStep } from './totp.js';

const appUrl = process.env.DATABASE_URL;
const ownerUrl = process.env.MIGRATE_DATABASE_URL;
if (process.env.CI && (!appUrl || !ownerUrl)) {
  throw new Error('CI must run the database tests: set DATABASE_URL and MIGRATE_DATABASE_URL.');
}

const OLD_PASSWORD = 'correct horse battery staple';
const NEW_PASSWORD = 'a brand new passphrase 42';

interface Res {
  status: number;
  body: Record<string, unknown>;
  cookie: string | undefined;
}

// Needs a migrated database and the app role (pnpm db:setup). CI provides both.
describe.skipIf(!appUrl || !ownerUrl)('password reset', () => {
  const run = randomUUID().slice(0, 8);
  const tenantA = randomUUID();
  const tenantB = randomUUID();
  const slugA = `reset-a-${run}`;
  const ids = {
    admin: randomUUID(),
    dev: randomUUID(),
    viewer: randomUUID(),
    noMfa: randomUUID(),
    invited: randomUUID(),
    recovery: randomUUID(),
    bUser: randomUUID(),
  };
  const emails = {
    admin: `admin@${slugA}.test`,
    dev: `dev@${slugA}.test`,
    viewer: `viewer@${slugA}.test`,
    noMfa: `nomfa@${slugA}.test`,
    invited: `invited@${slugA}.test`,
    recovery: `recovery@${slugA}.test`,
    bUser: `user@reset-b-${run}.test`,
  };
  const secrets: Record<string, string> = {};
  const recoveryCodes: Record<string, string[]> = {};
  let owner: pg.Client;
  let app: NestFastifyApplication;

  async function call(
    method: 'GET' | 'POST',
    url: string,
    options: { as?: string; cookie?: string; payload?: object } = {},
  ): Promise<Res> {
    const headers: Record<string, string> = {};
    if (options.as) headers[DEV_USER_HEADER] = options.as;
    if (options.cookie) headers.cookie = `sfdh_session=${options.cookie}`;
    const res = await app.inject({
      method,
      url,
      headers,
      ...(options.payload && { payload: options.payload }),
    });
    const raw = res.headers['set-cookie'];
    const line = (Array.isArray(raw) ? raw : raw ? [raw] : []).find((l) =>
      l.startsWith('sfdh_session='),
    );
    const cookie = line?.split(';')[0]?.slice('sfdh_session='.length);
    let body: Record<string, unknown> = {};
    try {
      body = res.json();
    } catch {
      // 204 and friends.
    }
    return { status: res.statusCode, body, cookie };
  }

  const code = (email: string, offset = 0) =>
    totpCode(base32Decode(secrets[email] ?? ''), totpStep(Date.now()) + offset);

  /** Password + TOTP (enrolling on first use). Returns the full session cookie. */
  async function signIn(email: string, password: string): Promise<string> {
    await owner.query('UPDATE users SET mfa_last_step = NULL WHERE email = $1', [email]);
    const login = await call('POST', '/v1/auth/login', { payload: { email, password } });
    expect(login.status).toBe(200);
    if (login.body.status === 'mfa_setup_required') secrets[email] = login.body.secret as string;
    const verify = await call('POST', '/v1/auth/mfa/verify', {
      cookie: login.cookie ?? '',
      payload: { code: code(email) },
    });
    expect(verify.status).toBe(200);
    if (verify.body.recoveryCodes) recoveryCodes[email] = verify.body.recoveryCodes as string[];
    return verify.cookie ?? '';
  }

  async function issue(userId: string, as = ids.admin): Promise<Res & { token: string }> {
    const res = await call('POST', `/v1/users/${userId}/password-reset`, { as });
    const token = String(res.body.resetUrl ?? '').split('/reset-password/')[1] ?? '';
    return { ...res, token };
  }

  async function events(action: string) {
    const { rows } = await owner.query<{
      actor_type: string;
      actor_id: string | null;
      target_id: string | null;
      metadata: Record<string, unknown> | null;
    }>(
      `SELECT actor_type, actor_id, target_id, metadata FROM audit_events
       WHERE tenant_id = $1 AND action = $2 ORDER BY occurred_at, id`,
      [tenantA, action],
    );
    return rows;
  }

  beforeAll(async () => {
    owner = new pg.Client({ connectionString: ownerUrl });
    await owner.connect();
    const hash = await hashPassword(OLD_PASSWORD);
    await owner.query(
      `INSERT INTO tenants (id, slug, name, updated_at)
       VALUES ($1, $2, 'Reset A', now()), ($3, $4, 'Reset B', now())`,
      [tenantA, slugA, tenantB, `reset-b-${run}`],
    );
    const users: [string, string, string, string, string, string | null][] = [
      [ids.admin, tenantA, emails.admin, 'admin', 'active', hash],
      [ids.dev, tenantA, emails.dev, 'developer', 'active', hash],
      [ids.viewer, tenantA, emails.viewer, 'viewer', 'active', hash],
      [ids.noMfa, tenantA, emails.noMfa, 'viewer', 'active', hash],
      [ids.invited, tenantA, emails.invited, 'viewer', 'invited', null],
      [ids.recovery, tenantA, emails.recovery, 'developer', 'active', hash],
      [ids.bUser, tenantB, emails.bUser, 'developer', 'active', hash],
    ];
    for (const [id, tenant, email, role, status, passwordHash] of users) {
      await owner.query(
        `INSERT INTO users (id, tenant_id, email, role, status, password_hash, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, now())`,
        [id, tenant, email, role, status, passwordHash],
      );
    }
    app = await createApp();
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
    // Enrol the developer's and viewer's authenticator apps.
    await signIn(emails.dev, OLD_PASSWORD);
    await signIn(emails.viewer, OLD_PASSWORD);
    await signIn(emails.recovery, OLD_PASSWORD);
  });

  afterAll(async () => {
    await app?.close();
    const tenants = [tenantA, tenantB];
    for (const table of [
      'mfa_recovery_codes',
      'sessions',
      'sso_domains',
      'sso_connections',
      'users',
    ]) {
      await owner?.query(`DELETE FROM ${table} WHERE tenant_id = ANY($1::uuid[])`, [tenants]);
    }
    await owner?.query('DELETE FROM tenants WHERE id = ANY($1::uuid[])', [tenants]);
    await owner?.end();
  });

  describe('issuing a link (admin)', () => {
    it('returns a one-time link that expires after 1 hour and stores only its hash', async () => {
      const res = await issue(ids.dev);
      expect(res.status).toBe(201);
      expect(res.body).toMatchObject({
        user: { id: ids.dev, email: emails.dev },
        resetUrl: expect.stringMatching(/^https:\/\/app\.test\/reset-password\/[\w-]{43}$/),
        mfaRequired: true,
      });
      const ttl = Date.parse(String(res.body.expiresAt)) - Date.now();
      expect(ttl).toBeGreaterThan(59 * 60_000);
      expect(ttl).toBeLessThanOrEqual(60 * 60_000);
      const { rows } = await owner.query(
        'SELECT password_reset_token_hash FROM users WHERE id = $1',
        [ids.dev],
      );
      expect(rows[0].password_reset_token_hash).toBe(sha256(res.token));
    });

    it('is for admins only', async () => {
      const res = await issue(ids.viewer, ids.dev);
      expect(res.status).toBe(403);
    });

    it('refuses invited users and users of another workspace', async () => {
      const invited = await issue(ids.invited);
      expect(invited.status).toBe(409);
      expect(invited.body.error).toMatchObject({ fix: expect.stringMatching(/invitation/) });
      expect((await issue(ids.bUser)).status).toBe(404);
    });
  });

  describe('opening a link', () => {
    it('shows who it is for and whether an MFA code is needed', async () => {
      const { token } = await issue(ids.dev);
      const res = await call('POST', '/v1/auth/password-reset/check', { payload: { token } });
      expect(res.status).toBe(200);
      expect(res.body).toEqual({
        email: emails.dev,
        workspace: { name: 'Reset A', slug: slugA },
        mfaRequired: true,
        recoveryCodesAvailable: true,
        expiresAt: expect.any(String),
      });
    });

    it('refuses an unknown link with a cause and a next step', async () => {
      const res = await call('POST', '/v1/auth/password-reset/check', {
        payload: { token: 'not-a-real-token' },
      });
      expect(res.status).toBe(404);
      expect(res.body.error).toMatchObject({
        code: 'password_reset_invalid',
        cause: expect.any(String),
        fix: expect.stringMatching(/admin .* new link/),
      });
    });

    it('refuses a link replaced by a newer one', async () => {
      const first = await issue(ids.dev);
      const second = await issue(ids.dev);
      const old = await call('POST', '/v1/auth/password-reset/check', {
        payload: { token: first.token },
      });
      expect(old.status).toBe(404);
      const fresh = await call('POST', '/v1/auth/password-reset/check', {
        payload: { token: second.token },
      });
      expect(fresh.status).toBe(200);
    });

    it('refuses an expired link', async () => {
      const { token } = await issue(ids.dev);
      await owner.query(
        `UPDATE users SET password_reset_expires_at = now() - interval '1 second' WHERE id = $1`,
        [ids.dev],
      );
      const res = await call('POST', '/v1/auth/password-reset/complete', {
        payload: { token, password: NEW_PASSWORD, code: code(emails.dev) },
      });
      expect(res.status).toBe(404);
      expect(res.body.error).toMatchObject({ code: 'password_reset_invalid' });
      expect((await events('auth.password_reset.failed')).at(-1)?.metadata).toMatchObject({
        reason: 'link_expired',
      });
    });
  });

  describe('setting a new password', () => {
    it('needs the MFA code of an enrolled user, and refuses a wrong one', async () => {
      const { token } = await issue(ids.dev);
      const missing = await call('POST', '/v1/auth/password-reset/complete', {
        payload: { token, password: NEW_PASSWORD },
      });
      expect(missing.status).toBe(400);
      expect(missing.body.error).toMatchObject({ code: 'mfa_code_required' });

      const wrong = await call('POST', '/v1/auth/password-reset/complete', {
        payload: { token, password: NEW_PASSWORD, code: code(emails.dev, 5) },
      });
      expect(wrong.status).toBe(401);
      expect(wrong.body.error).toMatchObject({ code: 'invalid_mfa_code' });
    });

    it('rejects a short password', async () => {
      const { token } = await issue(ids.dev);
      const res = await call('POST', '/v1/auth/password-reset/complete', {
        payload: { token, password: 'short', code: code(emails.dev) },
      });
      expect(res.status).toBe(400);
    });

    it('changes the password, clears the lockout and ends every session', async () => {
      const cookie = await signIn(emails.dev, OLD_PASSWORD);
      expect((await call('GET', '/v1/me', { cookie })).status).toBe(200);
      await owner.query(
        `UPDATE users SET failed_logins = 3, locked_until = now() + interval '10 minutes',
                          mfa_last_step = NULL WHERE id = $1`,
        [ids.dev],
      );

      const { token } = await issue(ids.dev);
      const res = await call('POST', '/v1/auth/password-reset/complete', {
        payload: { token, password: NEW_PASSWORD, code: code(emails.dev) },
      });
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ status: 'password_changed', email: emails.dev, workspace: slugA });
      expect(res.cookie).toBeUndefined();

      expect((await call('GET', '/v1/me', { cookie })).status).toBe(401);
      const { rows } = await owner.query(
        `SELECT failed_logins, locked_until, password_reset_token_hash FROM users WHERE id = $1`,
        [ids.dev],
      );
      expect(rows[0]).toEqual({
        failed_logins: 0,
        locked_until: null,
        password_reset_token_hash: null,
      });

      const old = await call('POST', '/v1/auth/login', {
        payload: { email: emails.dev, password: OLD_PASSWORD },
      });
      expect(old.status).toBe(401);
      await signIn(emails.dev, NEW_PASSWORD);

      const again = await call('POST', '/v1/auth/password-reset/complete', {
        payload: { token, password: NEW_PASSWORD, code: code(emails.dev, 1) },
      });
      expect(again.status).toBe(404);
      expect(again.body.error).toMatchObject({ code: 'password_reset_invalid' });
    });

    it('needs no code from a user without an authenticator app, who enrols at next sign-in', async () => {
      const issued = await issue(ids.noMfa);
      expect(issued.body.mfaRequired).toBe(false);
      const res = await call('POST', '/v1/auth/password-reset/complete', {
        payload: { token: issued.token, password: NEW_PASSWORD },
      });
      expect(res.status).toBe(200);
      const login = await call('POST', '/v1/auth/login', {
        payload: { email: emails.noMfa, password: NEW_PASSWORD },
      });
      expect(login.body.status).toBe('mfa_setup_required');
    });

    it('cancels the link after 5 wrong codes', async () => {
      const { token } = await issue(ids.viewer);
      const statuses: number[] = [];
      for (let i = 0; i < 5; i++) {
        const res = await call('POST', '/v1/auth/password-reset/complete', {
          payload: { token, password: NEW_PASSWORD, code: code(emails.viewer, 10 + i) },
        });
        statuses.push(res.status);
        if (i === 4) expect(res.body.error).toMatchObject({ code: 'password_reset_cancelled' });
      }
      expect(statuses).toEqual([401, 401, 401, 401, 410]);
      await owner.query('UPDATE users SET mfa_last_step = NULL WHERE id = $1', [ids.viewer]);
      const right = await call('POST', '/v1/auth/password-reset/complete', {
        payload: { token, password: NEW_PASSWORD, code: code(emails.viewer) },
      });
      expect(right.status).toBe(404);
    });
  });

  describe('with a recovery code instead of the authenticator code', () => {
    const complete = (token: string, payload: object) =>
      call('POST', '/v1/auth/password-reset/complete', {
        payload: { token, password: NEW_PASSWORD, ...payload },
      });
    const unused = async () =>
      (
        await owner.query<{ n: number }>(
          'SELECT count(*)::int AS n FROM mfa_recovery_codes WHERE user_id = $1 AND used_at IS NULL',
          [ids.recovery],
        )
      ).rows[0]?.n;

    it('refuses a wrong code, counting it against the link', async () => {
      const { token } = await issue(ids.recovery);
      const res = await complete(token, { recoveryCode: 'aaaaa-bbbbb' });
      expect(res.status).toBe(401);
      expect(res.body.error).toMatchObject({ code: 'invalid_recovery_code' });
      const { rows } = await owner.query(
        'SELECT password_reset_failures FROM users WHERE id = $1',
        [ids.recovery],
      );
      expect(rows[0].password_reset_failures).toBe(1);
      expect((await events('auth.password_reset.failed')).at(-1)?.metadata).toMatchObject({
        reason: 'invalid_recovery_code',
      });
    });

    it('refuses both kinds of code at once', async () => {
      const { token } = await issue(ids.recovery);
      const res = await complete(token, {
        code: '123456',
        recoveryCode: recoveryCodes[emails.recovery]?.[0] ?? '',
      });
      expect(res.status).toBe(400);
    });

    it('keeps the code unspent when the link no longer works', async () => {
      const { token } = await issue(ids.recovery);
      await owner.query(
        `UPDATE users SET password_reset_expires_at = now() - interval '1 second' WHERE id = $1`,
        [ids.recovery],
      );
      const res = await complete(token, { recoveryCode: recoveryCodes[emails.recovery]?.[0] });
      expect(res.status).toBe(404);
      expect(await unused()).toBe(10);
    });

    it('changes the password and spends the code, which then never works again', async () => {
      const code = recoveryCodes[emails.recovery]?.[0] ?? '';
      const { token } = await issue(ids.recovery);
      const res = await complete(token, { recoveryCode: code.toUpperCase().replace('-', '') });
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ status: 'password_changed', email: emails.recovery });
      expect(await unused()).toBe(9);

      expect((await events('auth.mfa.recovery_code.used')).at(-1)).toMatchObject({
        actor_id: ids.recovery,
        metadata: { recoveryCodesRemaining: 9, via: 'password_reset' },
      });
      expect((await events('auth.password_reset.completed')).at(-1)?.metadata).toMatchObject({
        mfa: true,
        mfaMethod: 'recovery_code',
      });

      const login = await call('POST', '/v1/auth/login', {
        payload: { email: emails.recovery, password: NEW_PASSWORD },
      });
      expect(login.status).toBe(200);
      const reuse = await call('POST', '/v1/auth/mfa/verify', {
        cookie: login.cookie ?? '',
        payload: { recoveryCode: code },
      });
      expect(reuse.status).toBe(401);
      expect(reuse.body.error).toMatchObject({ code: 'invalid_recovery_code' });
    });

    it('tells the reset page when the user has no codes left', async () => {
      await owner.query('UPDATE mfa_recovery_codes SET used_at = now() WHERE user_id = $1', [
        ids.recovery,
      ]);
      const { token } = await issue(ids.recovery);
      const res = await call('POST', '/v1/auth/password-reset/check', { payload: { token } });
      expect(res.body).toMatchObject({ mfaRequired: true, recoveryCodesAvailable: false });
    });
  });

  describe('workspaces that enforce SSO', () => {
    let connectionId: string;

    beforeAll(async () => {
      connectionId = randomUUID();
      await owner.query(
        `INSERT INTO sso_connections (id, tenant_id, name, protocol, enabled, enforced, updated_at)
         VALUES ($1, $2, 'IdP', 'oidc', true, false, now())`,
        [connectionId, tenantA],
      );
      // Only a connection with a verified email domain enforces SSO.
      await owner.query(
        `INSERT INTO sso_domains (id, tenant_id, connection_id, domain, status, verification_token)
         VALUES ($1, $2, $3, $4, 'verified', 'test-token')`,
        [randomUUID(), tenantA, connectionId, `reset-${randomUUID().slice(0, 8)}.test`],
      );
    });

    afterAll(async () => {
      await owner.query('UPDATE sso_connections SET enforced = false WHERE id = $1', [
        connectionId,
      ]);
    });

    it('refuses a reset for a non-admin but allows one for an admin', async () => {
      const before = await issue(ids.viewer);
      expect(before.status).toBe(201);
      await owner.query('UPDATE sso_connections SET enforced = true WHERE id = $1', [connectionId]);

      const viewer = await issue(ids.viewer);
      expect(viewer.status).toBe(403);
      expect(viewer.body.error).toMatchObject({ code: 'sso_required', fix: expect.any(String) });
      expect((await issue(ids.admin)).status).toBe(201);

      // A link issued before SSO was enforced stops working too.
      const late = await call('POST', '/v1/auth/password-reset/complete', {
        payload: { token: before.token, password: NEW_PASSWORD, code: code(emails.viewer) },
      });
      expect(late.status).toBe(403);
      expect(late.body.error).toMatchObject({ code: 'sso_required' });
    });
  });

  describe('runbook command (only admin locked out)', () => {
    it('issues a link with the same rules, as the system', async () => {
      const db = new Database({ url: appUrl ?? '' });
      try {
        const issued = await db.withTenant(tenantA, (tx) =>
          issuePasswordReset(tx, {
            tenantId: tenantA,
            where: { email: emails.admin },
            actor: SYSTEM_ACTOR,
            via: 'runbook',
          }),
        );
        expect(issued.ok).toBe(true);
        const withMfaReset = await db.withTenant(tenantA, (tx) =>
          issuePasswordReset(tx, {
            tenantId: tenantA,
            where: { email: emails.viewer },
            actor: SYSTEM_ACTOR,
            via: 'runbook',
            resetMfa: true,
          }),
        );
        expect(withMfaReset).toMatchObject({ ok: true, user: { mfaEnabledAt: null } });
        expect((await events('user.mfa.reset')).at(-1)).toMatchObject({
          actor_type: 'system',
          target_id: ids.viewer,
          metadata: { via: 'runbook' },
        });
        const missing = await db.withTenant(tenantA, (tx) =>
          issuePasswordReset(tx, {
            tenantId: tenantA,
            where: { email: emails.bUser },
            actor: SYSTEM_ACTOR,
            via: 'runbook',
          }),
        );
        expect(missing).toEqual({ ok: false, reason: 'not_found' });
      } finally {
        await db.close();
      }
    });
  });

  describe('audit trail', () => {
    it('records every reset requested, completed and failed, without the token', async () => {
      const requested = await events('user.password_reset.requested');
      expect(requested).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            actor_type: 'user',
            actor_id: ids.admin,
            target_id: ids.dev,
            metadata: expect.objectContaining({ via: 'api', mfaRequired: true }),
          }),
          expect.objectContaining({
            actor_type: 'system',
            actor_id: null,
            target_id: ids.admin,
            metadata: expect.objectContaining({ via: 'runbook' }),
          }),
        ]),
      );
      const completed = await events('auth.password_reset.completed');
      expect(completed).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            actor_id: ids.dev,
            target_id: ids.dev,
            metadata: expect.objectContaining({ mfa: true, lockoutCleared: true }),
          }),
          expect.objectContaining({
            actor_id: ids.noMfa,
            metadata: expect.objectContaining({ mfa: false }),
          }),
        ]),
      );
      const failed = (await events('auth.password_reset.failed')).map((e) => e.metadata?.reason);
      expect(failed).toEqual(
        expect.arrayContaining([
          'link_expired',
          'invalid_mfa_code',
          'link_cancelled',
          'sso_required',
        ]),
      );
      const all = JSON.stringify([...requested, ...completed]);
      expect(all).not.toMatch(/token|hash/i);
    });
  });
});
