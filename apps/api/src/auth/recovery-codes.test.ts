import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../app.factory.js';
import { DEV_USER_HEADER } from './authenticator.js';
import { hashPassword } from './crypto.js';
import {
  generateRecoveryCode,
  normaliseRecoveryCode,
  RECOVERY_CODE_COUNT,
  recoveryCodeHash,
} from './recovery-codes.js';
import { base32Decode, totpCode, totpStep } from './totp.js';

const appUrl = process.env.DATABASE_URL;
const ownerUrl = process.env.MIGRATE_DATABASE_URL;
if (process.env.CI && (!appUrl || !ownerUrl)) {
  throw new Error('CI must run the database tests: set DATABASE_URL and MIGRATE_DATABASE_URL.');
}

describe('recovery code format', () => {
  it('generates xxxxx-xxxxx codes without look-alike characters', () => {
    const codes = Array.from({ length: 200 }, generateRecoveryCode);
    for (const code of codes) expect(code).toMatch(/^[2-9a-hjkmnp-z]{5}-[2-9a-hjkmnp-z]{5}$/);
    expect(new Set(codes).size).toBe(codes.length);
  });

  it('accepts a code with or without the dash, in any case, with stray spaces', () => {
    expect(normaliseRecoveryCode('abcde-fghjk')).toBe('abcdefghjk');
    expect(normaliseRecoveryCode('ABCDEFGHJK')).toBe('abcdefghjk');
    expect(normaliseRecoveryCode(' abcde fghjk ')).toBe('abcdefghjk');
  });

  it('rejects input that can never be a code', () => {
    expect(normaliseRecoveryCode('abcde-fghj')).toBeNull();
    expect(normaliseRecoveryCode('abcde-fghjkm')).toBeNull();
    expect(normaliseRecoveryCode('abcde-fgh1k')).toBeNull();
    expect(normaliseRecoveryCode('123456')).toBeNull();
  });

  it('hashes per user, so the same code never matches another user', () => {
    const a = recoveryCodeHash(randomUUID(), 'abcdefghjk');
    const b = recoveryCodeHash(randomUUID(), 'abcdefghjk');
    expect(a).toMatch(/^[0-9a-f]{64}$/);
    expect(a).not.toBe(b);
  });
});

const PASSWORD = 'correct horse battery staple';

interface Res {
  status: number;
  body: Record<string, unknown>;
  cookie: string | undefined;
}

// Needs a migrated database and the app role (pnpm db:setup). CI provides both.
describe.skipIf(!appUrl || !ownerUrl)('MFA recovery codes', () => {
  const run = randomUUID().slice(0, 8);
  const tenantA = randomUUID();
  const slugA = `recovery-${run}`;
  const ids = { admin: randomUUID(), dev: randomUUID(), viewer: randomUUID(), sso: randomUUID() };
  const emails = {
    admin: `admin@${slugA}.test`,
    dev: `dev@${slugA}.test`,
    viewer: `viewer@${slugA}.test`,
    sso: `sso@${slugA}.test`,
  };
  const secrets: Record<string, string> = {};
  const codes: Record<string, string[]> = {};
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

  /** A TOTP code that has not been used yet: the last used step is cleared first. */
  async function freshCode(email: string): Promise<string> {
    await owner.query('UPDATE users SET mfa_last_step = NULL WHERE email = $1', [email]);
    return totpCode(base32Decode(secrets[email] ?? ''), totpStep(Date.now()));
  }

  /** Step 1 of email sign-in. Returns the pending session cookie. */
  async function password(email: string): Promise<string> {
    const login = await call('POST', '/v1/auth/login', { payload: { email, password: PASSWORD } });
    expect(login.status).toBe(200);
    if (login.body.status === 'mfa_setup_required') secrets[email] = login.body.secret as string;
    return login.cookie ?? '';
  }

  /** Full sign-in with TOTP; keeps the recovery codes when this confirms enrolment. */
  async function signIn(email: string): Promise<Res> {
    const pending = await password(email);
    const verify = await call('POST', '/v1/auth/mfa/verify', {
      cookie: pending,
      payload: { code: await freshCode(email) },
    });
    expect(verify.status).toBe(200);
    if (verify.body.recoveryCodes) codes[email] = verify.body.recoveryCodes as string[];
    return verify;
  }

  async function withRecoveryCode(email: string, recoveryCode: string): Promise<Res> {
    return call('POST', '/v1/auth/mfa/verify', {
      cookie: await password(email),
      payload: { recoveryCode },
    });
  }

  async function events(action: string) {
    const { rows } = await owner.query<{
      actor_id: string | null;
      target_id: string | null;
      metadata: Record<string, unknown> | null;
    }>(
      `SELECT actor_id, target_id, metadata FROM audit_events
       WHERE tenant_id = $1 AND action = $2 ORDER BY occurred_at, id`,
      [tenantA, action],
    );
    return rows;
  }

  const remaining = async (as: string) =>
    (await call('GET', '/v1/me', { as })).body.recoveryCodesRemaining;

  beforeAll(async () => {
    owner = new pg.Client({ connectionString: ownerUrl });
    await owner.connect();
    const hash = await hashPassword(PASSWORD);
    await owner.query(
      `INSERT INTO tenants (id, slug, name, updated_at) VALUES ($1, $2, 'Recovery A', now())`,
      [tenantA, slugA],
    );
    const users: [string, string, string, string | null][] = [
      [ids.admin, emails.admin, 'admin', hash],
      [ids.dev, emails.dev, 'developer', hash],
      [ids.viewer, emails.viewer, 'viewer', hash],
      [ids.sso, emails.sso, 'viewer', null],
    ];
    for (const [id, email, role, passwordHash] of users) {
      await owner.query(
        `INSERT INTO users (id, tenant_id, email, role, status, password_hash, updated_at)
         VALUES ($1, $2, $3, $4, 'active', $5, now())`,
        [id, tenantA, email, role, passwordHash],
      );
    }
    app = await createApp();
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
  });

  afterAll(async () => {
    await app?.close();
    for (const table of ['mfa_recovery_codes', 'sessions', 'users']) {
      await owner?.query(`DELETE FROM ${table} WHERE tenant_id = $1`, [tenantA]);
    }
    await owner?.query('DELETE FROM tenants WHERE id = $1', [tenantA]);
    await owner?.end();
  });

  describe('issuing codes at MFA setup', () => {
    it('returns 10 codes once, when the first authenticator code is accepted', async () => {
      const first = await signIn(emails.dev);
      expect(first.body.status).toBe('signed_in');
      const issued = first.body.recoveryCodes as string[];
      expect(issued).toHaveLength(RECOVERY_CODE_COUNT);
      expect(new Set(issued).size).toBe(RECOVERY_CODE_COUNT);
      for (const code of issued) expect(code).toMatch(/^[a-z2-9]{5}-[a-z2-9]{5}$/);

      const again = await signIn(emails.dev);
      expect(again.body).toEqual({ status: 'signed_in' });
    });

    it('stores only hashes', async () => {
      const { rows } = await owner.query<{ code_hash: string }>(
        'SELECT code_hash FROM mfa_recovery_codes WHERE user_id = $1',
        [ids.dev],
      );
      expect(rows).toHaveLength(RECOVERY_CODE_COUNT);
      const plain = (codes[emails.dev] ?? []).map((c) => normaliseRecoveryCode(c) ?? c);
      for (const { code_hash } of rows) {
        expect(code_hash).toMatch(/^[0-9a-f]{64}$/);
        expect(plain).not.toContain(code_hash);
      }
      expect(rows.map((r) => r.code_hash).sort()).toEqual(
        plain.map((c) => recoveryCodeHash(ids.dev, c)).sort(),
      );
    });

    it('shows the count on the profile', async () => {
      expect(await remaining(ids.dev)).toBe(RECOVERY_CODE_COUNT);
      expect(await remaining(ids.sso)).toBe(0);
    });
  });

  describe('signing in with a recovery code', () => {
    it('signs in, spends the code, and audits the use', async () => {
      const code = codes[emails.dev]?.[0] ?? '';
      const res = await withRecoveryCode(emails.dev, code);
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ status: 'signed_in', recoveryCodesRemaining: 9 });
      expect(res.cookie).toBeTruthy();
      expect((await call('GET', '/v1/me', { cookie: res.cookie ?? '' })).status).toBe(200);
      expect(await remaining(ids.dev)).toBe(9);

      const used = await events('auth.mfa.recovery_code.used');
      expect(used.at(-1)).toMatchObject({
        actor_id: ids.dev,
        target_id: ids.dev,
        metadata: { recoveryCodesRemaining: 9 },
      });
      expect(JSON.stringify(used)).not.toContain(code);
      expect((await events('auth.login.succeeded')).at(-1)?.metadata).toMatchObject({
        mfaMethod: 'recovery_code',
      });

      const reuse = await withRecoveryCode(emails.dev, code);
      expect(reuse.status).toBe(401);
      expect(reuse.body.error).toMatchObject({ code: 'invalid_recovery_code' });
    });

    it('accepts a code without the dash and in upper case', async () => {
      const code = (codes[emails.dev]?.[1] ?? '').replace('-', '').toUpperCase();
      const res = await withRecoveryCode(emails.dev, code);
      expect(res.status).toBe(200);
      expect(res.body.recoveryCodesRemaining).toBe(8);
    });

    it('lets only one of two simultaneous requests spend the same code', async () => {
      const code = codes[emails.dev]?.[2] ?? '';
      const [a, b] = await Promise.all([password(emails.dev), password(emails.dev)]);
      const results = await Promise.all(
        [a, b].map((cookie) =>
          call('POST', '/v1/auth/mfa/verify', { cookie, payload: { recoveryCode: code } }),
        ),
      );
      expect(results.map((r) => r.status).sort()).toEqual([200, 401]);
      expect(await remaining(ids.dev)).toBe(7);
    });

    it('does not accept another user’s code', async () => {
      await signIn(emails.viewer);
      const res = await withRecoveryCode(emails.viewer, codes[emails.dev]?.[3] ?? '');
      expect(res.status).toBe(401);
    });

    it('rejects a malformed code, or both kinds of code at once, without a lookup', async () => {
      const cookie = await password(emails.dev);
      const malformed = await call('POST', '/v1/auth/mfa/verify', {
        cookie,
        payload: { recoveryCode: 'not-a-code' },
      });
      expect(malformed.status).toBe(400);
      const both = await call('POST', '/v1/auth/mfa/verify', {
        cookie,
        payload: { code: '123456', recoveryCode: codes[emails.dev]?.[3] ?? '' },
      });
      expect(both.status).toBe(400);
    });

    it('counts wrong recovery codes toward the 10-attempt lockout', async () => {
      await owner.query('UPDATE users SET failed_logins = 0 WHERE id = $1', [ids.viewer]);
      let last: Res | undefined;
      for (let i = 0; i < 10; i++) {
        last = await withRecoveryCode(emails.viewer, generateRecoveryCode());
      }
      expect(last?.status).toBe(429);
      expect(last?.body.error).toMatchObject({ code: 'account_locked' });
      // Even a valid code is refused while locked.
      const login = await call('POST', '/v1/auth/login', {
        payload: { email: emails.viewer, password: PASSWORD },
      });
      expect(login.status).toBe(429);
      const failed = await events('auth.login.failed');
      expect(failed.some((e) => e.metadata?.reason === 'invalid_recovery_code')).toBe(true);
      await owner.query('UPDATE users SET failed_logins = 0, locked_until = NULL WHERE id = $1', [
        ids.viewer,
      ]);
    });
  });

  describe('generating a new set', () => {
    const regenerate = (as: string, payload: object) =>
      call('POST', '/v1/auth/mfa/recovery-codes', { as, payload });

    it('needs the password and a current authenticator code', async () => {
      const wrongPassword = await regenerate(ids.dev, {
        password: 'not the password',
        code: await freshCode(emails.dev),
      });
      expect(wrongPassword.status).toBe(403);
      expect(wrongPassword.body.error).toMatchObject({ code: 'reauthentication_failed' });
      const wrongCode = await regenerate(ids.dev, { password: PASSWORD, code: '000000' });
      expect(wrongCode.status).toBe(403);
      const missing = await regenerate(ids.dev, { password: PASSWORD });
      expect(missing.status).toBe(400);
      expect(await remaining(ids.dev)).toBe(7);
    });

    it('replaces every earlier code and audits it', async () => {
      const old = codes[emails.dev] ?? [];
      const res = await regenerate(ids.dev, {
        password: PASSWORD,
        code: await freshCode(emails.dev),
      });
      expect(res.status).toBe(201);
      const fresh = res.body.recoveryCodes as string[];
      expect(fresh).toHaveLength(RECOVERY_CODE_COUNT);
      expect(fresh.some((c) => old.includes(c))).toBe(false);
      expect(await remaining(ids.dev)).toBe(RECOVERY_CODE_COUNT);

      const stale = await withRecoveryCode(emails.dev, old[5] ?? '');
      expect(stale.status).toBe(401);
      const ok = await withRecoveryCode(emails.dev, fresh[0] ?? '');
      expect(ok.status).toBe(200);
      codes[emails.dev] = fresh;

      expect((await events('auth.mfa.recovery_codes.regenerated')).at(-1)).toMatchObject({
        actor_id: ids.dev,
        target_id: ids.dev,
        metadata: { recoveryCodesIssued: 10, unusedCodesReplaced: 7 },
      });
    });

    it('is not available to SSO-only users or a session still at the MFA step', async () => {
      const sso = await regenerate(ids.sso, { password: PASSWORD, code: '123456' });
      expect(sso.status).toBe(409);
      const pending = await call('POST', '/v1/auth/mfa/recovery-codes', {
        cookie: await password(emails.dev),
        payload: { password: PASSWORD, code: await freshCode(emails.dev) },
      });
      expect(pending.status).toBe(401);
    });
  });

  describe('admin MFA reset', () => {
    it('deletes the user’s recovery codes too', async () => {
      const res = await call('POST', `/v1/users/${ids.dev}/mfa/reset`, { as: ids.admin });
      expect(res.status).toBe(200);
      expect(await remaining(ids.dev)).toBe(0);
      const { rows } = await owner.query('SELECT 1 FROM mfa_recovery_codes WHERE user_id = $1', [
        ids.dev,
      ]);
      expect(rows).toHaveLength(0);
      expect((await events('user.mfa.reset')).at(-1)?.metadata).toMatchObject({
        unusedRecoveryCodes: 9,
      });

      // The pending sign-in has no codes to spend; enrolling again issues a new set.
      const stale = await withRecoveryCode(emails.dev, codes[emails.dev]?.[1] ?? '');
      expect(stale.status).toBe(401);
      const enrol = await signIn(emails.dev);
      expect(enrol.body.recoveryCodes).toHaveLength(RECOVERY_CODE_COUNT);
    });
  });
});
