import 'reflect-metadata';
import { createHash, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { inflateRawSync } from 'node:zlib';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import * as jose from 'jose';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SignedXml } from 'xml-crypto';
import { createApp } from '../app.factory.js';
import {
  DOMAIN_CHECK_QUEUE,
  type MemoryDomainCheckQueue,
} from '../sso-connections/domain-checks.js';
import { DEV_USER_HEADER } from './authenticator.js';
import { hashPassword } from './crypto.js';
import { base32Decode, totpCode, totpStep } from './totp.js';

const appUrl = process.env.DATABASE_URL;
const ownerUrl = process.env.MIGRATE_DATABASE_URL;
if (process.env.CI && (!appUrl || !ownerUrl)) {
  throw new Error('CI must run the database tests: set DATABASE_URL and MIGRATE_DATABASE_URL.');
}

const PASSWORD = 'correct horse battery staple';
const APP_ORIGIN = 'https://app.test';

interface Res {
  status: number;
  body: Record<string, unknown>;
  headers: Record<string, unknown>;
  cookies: Record<string, { value: string; raw: string }>;
}

/** Fake OIDC identity provider: discovery, JWKS and a token endpoint that checks PKCE. */
async function startOidcIdp(clientId: string, clientSecret: string) {
  const { privateKey, publicKey } = await jose.generateKeyPair('RS256');
  const jwk = { ...(await jose.exportJWK(publicKey)), kid: 'k1', alg: 'RS256', use: 'sig' };
  const codes = new Map<string, { nonce: string; challenge: string; email: string }>();
  let issuer = '';
  const server: Server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', issuer);
    const json = (status: number, body: unknown) => {
      res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
    };
    if (url.pathname === '/.well-known/openid-configuration') {
      return json(200, {
        issuer,
        authorization_endpoint: `${issuer}/authorize`,
        token_endpoint: `${issuer}/token`,
        jwks_uri: `${issuer}/jwks`,
        response_types_supported: ['code'],
        subject_types_supported: ['public'],
        id_token_signing_alg_values_supported: ['RS256'],
        code_challenge_methods_supported: ['S256'],
      });
    }
    if (url.pathname === '/jwks') return json(200, { keys: [jwk] });
    if (url.pathname === '/token') {
      let raw = '';
      req.on('data', (chunk: Buffer) => (raw += chunk.toString()));
      req.on('end', () => {
        void (async () => {
          const form = new URLSearchParams(raw);
          const pending = codes.get(form.get('code') ?? '');
          const verifier = form.get('code_verifier') ?? '';
          const challenge = createHash('sha256').update(verifier).digest('base64url');
          if (form.get('client_secret') !== clientSecret || !pending) {
            return json(400, { error: 'invalid_grant' });
          }
          if (pending.challenge !== challenge) return json(400, { error: 'invalid_grant' });
          const idToken = await new jose.SignJWT({
            nonce: pending.nonce,
            email: pending.email,
            email_verified: true,
          })
            .setProtectedHeader({ alg: 'RS256', kid: 'k1' })
            .setIssuer(issuer)
            .setAudience(clientId)
            .setSubject(`sub-${pending.email}`)
            .setIssuedAt()
            .setExpirationTime('5m')
            .sign(privateKey);
          json(200, {
            access_token: 'at',
            token_type: 'Bearer',
            expires_in: 300,
            id_token: idToken,
          });
        })();
      });
      return;
    }
    json(404, {});
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  issuer = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { server, issuer, codes };
}

const idpKey = readFileSync(new URL('./test-fixtures/saml-idp.key', import.meta.url), 'utf8');
const idpCert = readFileSync(new URL('./test-fixtures/saml-idp.crt', import.meta.url), 'utf8');

function signedSamlResponse(input: {
  requestId: string;
  acsUrl: string;
  audience: string;
  idpIssuer: string;
  email: string;
}): string {
  const iso = (offsetMs: number) => new Date(Date.now() + offsetMs).toISOString();
  const assertionId = `_a${randomUUID().replaceAll('-', '')}`;
  const xml =
    `<samlp:Response xmlns:samlp="urn:oasis:names:tc:SAML:2.0:protocol" xmlns:saml="urn:oasis:names:tc:SAML:2.0:assertion" ID="_r${randomUUID().replaceAll('-', '')}" Version="2.0" IssueInstant="${iso(0)}" Destination="${input.acsUrl}" InResponseTo="${input.requestId}">` +
    `<saml:Issuer>${input.idpIssuer}</saml:Issuer>` +
    `<samlp:Status><samlp:StatusCode Value="urn:oasis:names:tc:SAML:2.0:status:Success"/></samlp:Status>` +
    `<saml:Assertion ID="${assertionId}" Version="2.0" IssueInstant="${iso(0)}">` +
    `<saml:Issuer>${input.idpIssuer}</saml:Issuer>` +
    `<saml:Subject><saml:NameID Format="urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress">${input.email}</saml:NameID>` +
    `<saml:SubjectConfirmation Method="urn:oasis:names:tc:SAML:2.0:cm:bearer"><saml:SubjectConfirmationData InResponseTo="${input.requestId}" NotOnOrAfter="${iso(300_000)}" Recipient="${input.acsUrl}"/></saml:SubjectConfirmation></saml:Subject>` +
    `<saml:Conditions NotBefore="${iso(-60_000)}" NotOnOrAfter="${iso(300_000)}"><saml:AudienceRestriction><saml:Audience>${input.audience}</saml:Audience></saml:AudienceRestriction></saml:Conditions>` +
    `<saml:AuthnStatement AuthnInstant="${iso(0)}" SessionIndex="${assertionId}"><saml:AuthnContext><saml:AuthnContextClassRef>urn:oasis:names:tc:SAML:2.0:ac:classes:PasswordProtectedTransport</saml:AuthnContextClassRef></saml:AuthnContext></saml:AuthnStatement>` +
    `</saml:Assertion></samlp:Response>`;
  const sig = new SignedXml({
    privateKey: idpKey,
    publicCert: idpCert,
    signatureAlgorithm: 'http://www.w3.org/2001/04/xmldsig-more#rsa-sha256',
    canonicalizationAlgorithm: 'http://www.w3.org/2001/10/xml-exc-c14n#',
  });
  sig.addReference({
    xpath: "//*[local-name(.)='Assertion']",
    transforms: [
      'http://www.w3.org/2000/09/xmldsig#enveloped-signature',
      'http://www.w3.org/2001/10/xml-exc-c14n#',
    ],
    digestAlgorithm: 'http://www.w3.org/2001/04/xmlenc#sha256',
  });
  sig.computeSignature(xml, {
    location: {
      reference: "//*[local-name(.)='Assertion']/*[local-name(.)='Issuer']",
      action: 'after',
    },
  });
  return sig.getSignedXml();
}

// Needs a migrated database and the app role (pnpm db:setup). CI provides both.
describe.skipIf(!appUrl || !ownerUrl)('sign-in, MFA, sessions and SSO', () => {
  const run = randomUUID().slice(0, 8);
  const tenantA = randomUUID();
  const tenantB = randomUUID();
  const slugA = `auth-a-${run}`;
  const slugB = `auth-b-${run}`;
  const oidcDomain = `oidc-${run}.test`;
  const samlDomain = `saml-${run}.test`;
  const ids = {
    admin: randomUUID(),
    dev: randomUUID(),
    victim: randomUUID(),
    oidcUser: randomUUID(),
    oidcInvited: randomUUID(),
    samlUser: randomUUID(),
    bAdmin: randomUUID(),
  };
  const emails = {
    admin: `admin@${slugA}.test`,
    dev: `dev@${slugA}.test`,
    victim: `victim@${slugA}.test`,
    oidcUser: `ola@${oidcDomain}`,
    oidcInvited: `ivy@${oidcDomain}`,
    samlUser: `sam@${samlDomain}`,
    bAdmin: `admin@${slugB}.test`,
  };
  let owner: pg.Client;
  let app: NestFastifyApplication;
  let idp: Awaited<ReturnType<typeof startOidcIdp>>;
  const totpSecrets: Record<string, string> = {};

  async function call(
    method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
    url: string,
    options: {
      cookies?: Record<string, string>;
      as?: string;
      payload?: object | string;
      headers?: Record<string, string>;
    } = {},
  ): Promise<Res> {
    const headers: Record<string, string> = { ...options.headers };
    if (options.as) headers[DEV_USER_HEADER] = options.as;
    if (options.cookies) {
      headers.cookie = Object.entries(options.cookies)
        .map(([k, v]) => `${k}=${v}`)
        .join('; ');
    }
    const res = await app.inject({
      method,
      url,
      headers,
      ...(options.payload !== undefined && { payload: options.payload }),
    });
    const raw = res.headers['set-cookie'];
    const cookies: Res['cookies'] = {};
    for (const line of Array.isArray(raw) ? raw : raw ? [raw] : []) {
      const [pair = ''] = line.split(';');
      const eq = pair.indexOf('=');
      cookies[pair.slice(0, eq)] = { value: decodeURIComponent(pair.slice(eq + 1)), raw: line };
    }
    let body: Record<string, unknown>;
    try {
      body = res.json();
    } catch {
      body = {};
    }
    return { status: res.statusCode, body, headers: res.headers, cookies };
  }

  /** Stands in for the worker's DNS check (tested in the worker): marks a claim verified. */
  async function markVerified(tenantId: string, domain: string): Promise<void> {
    const { rowCount } = await owner.query(
      `UPDATE sso_domains SET status = 'verified', verified_at = now()
       WHERE tenant_id = $1 AND domain = $2`,
      [tenantId, domain],
    );
    expect(rowCount).toBe(1);
  }

  const currentCode = (secret: string, offset = 0) =>
    totpCode(base32Decode(secret), totpStep(Date.now()) + offset);

  /**
   * Password + TOTP; enrols on first use. Returns the full session cookie. Clears the user's
   * last-used TOTP step first, so tests can sign the same user in twice within 30 seconds
   * (replay protection itself is tested separately).
   */
  async function signIn(email: string): Promise<string> {
    await owner.query('UPDATE users SET mfa_last_step = NULL WHERE email = $1', [email]);
    const login = await call('POST', '/v1/auth/login', { payload: { email, password: PASSWORD } });
    expect(login.status).toBe(200);
    if (login.body.status === 'mfa_setup_required')
      totpSecrets[email] = login.body.secret as string;
    const pending = login.cookies.sfdh_session?.value ?? '';
    const secret = totpSecrets[email] ?? '';
    const verify = await call('POST', '/v1/auth/mfa/verify', {
      cookies: { sfdh_session: pending },
      payload: { code: currentCode(secret) },
    });
    expect(verify.status).toBe(200);
    return verify.cookies.sfdh_session?.value ?? '';
  }

  beforeAll(async () => {
    owner = new pg.Client({ connectionString: ownerUrl });
    await owner.connect();
    const hash = await hashPassword(PASSWORD);
    await owner.query(
      `INSERT INTO tenants (id, slug, name, updated_at) VALUES ($1, $2, $2, now()), ($3, $4, $4, now())`,
      [tenantA, slugA, tenantB, slugB],
    );
    const users: [string, string, string, string, string, string | null][] = [
      [ids.admin, tenantA, emails.admin, 'admin', 'active', hash],
      [ids.dev, tenantA, emails.dev, 'developer', 'active', hash],
      [ids.victim, tenantA, emails.victim, 'viewer', 'active', hash],
      [ids.oidcUser, tenantA, emails.oidcUser, 'developer', 'active', null],
      [ids.oidcInvited, tenantA, emails.oidcInvited, 'viewer', 'invited', null],
      [ids.samlUser, tenantB, emails.samlUser, 'developer', 'active', null],
      [ids.bAdmin, tenantB, emails.bAdmin, 'admin', 'active', hash],
    ];
    for (const [id, tenant, email, role, status, passwordHash] of users) {
      await owner.query(
        `INSERT INTO users (id, tenant_id, email, role, status, password_hash, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, now())`,
        [id, tenant, email, role, status, passwordHash],
      );
    }
    idp = await startOidcIdp('sfdh-client', 'sfdh-secret');
    app = await createApp();
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
  });

  afterAll(async () => {
    await app?.close();
    idp?.server.close();
    const tenants = [tenantA, tenantB];
    for (const table of ['auth_flows', 'sessions', 'sso_domains', 'sso_connections', 'users']) {
      await owner?.query(`DELETE FROM ${table} WHERE tenant_id = ANY($1::uuid[])`, [tenants]);
    }
    await owner?.query('DELETE FROM tenants WHERE id = ANY($1::uuid[])', [tenants]);
    await owner?.end();
  });

  describe('email sign-in with MFA', () => {
    it('rejects a wrong password and an unknown email the same way', async () => {
      const wrong = await call('POST', '/v1/auth/login', {
        payload: { email: emails.dev, password: 'nope' },
      });
      const unknown = await call('POST', '/v1/auth/login', {
        payload: { email: `nobody@${slugA}.test`, password: PASSWORD },
      });
      for (const res of [wrong, unknown]) {
        expect(res.status).toBe(401);
        expect(res.body.error).toMatchObject({
          code: 'invalid_credentials',
          cause: expect.any(String),
          fix: expect.any(String),
        });
      }
      await owner.query('UPDATE users SET failed_logins = 0 WHERE id = $1', [ids.dev]);
    });

    it('requires MFA enrolment on first sign-in and sets a secure session cookie', async () => {
      const res = await call('POST', '/v1/auth/login', {
        payload: { email: emails.dev, password: PASSWORD },
      });
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({
        status: 'mfa_setup_required',
        otpauthUrl: expect.stringMatching(/^otpauth:\/\/totp\//),
        secret: expect.stringMatching(/^[A-Z2-7]{32}$/),
      });
      expect(res.cookies.sfdh_session?.raw).toMatch(/HttpOnly/);
      expect(res.cookies.sfdh_session?.raw).toMatch(/Secure/);
      expect(res.cookies.sfdh_session?.raw).toMatch(/SameSite=Lax/);
      const { rows } = await owner.query('SELECT mfa_secret FROM users WHERE id = $1', [ids.dev]);
      expect(rows[0].mfa_secret).toMatch(/^v1\./);
      expect(rows[0].mfa_secret).not.toContain(res.body.secret);
    });

    it('does not let a session past the password step reach the app before MFA', async () => {
      const login = await call('POST', '/v1/auth/login', {
        payload: { email: emails.dev, password: PASSWORD },
      });
      const pending = login.cookies.sfdh_session?.value ?? '';
      const me = await call('GET', '/v1/me', { cookies: { sfdh_session: pending } });
      expect(me.status).toBe(401);
      expect(me.body.error).toMatchObject({ code: 'mfa_required', fix: expect.any(String) });

      const wrong = await call('POST', '/v1/auth/mfa/verify', {
        cookies: { sfdh_session: pending },
        payload: { code: '000000' },
      });
      expect(wrong.status).toBe(401);
      expect(wrong.body.error).toMatchObject({ code: 'invalid_mfa_code' });

      totpSecrets[emails.dev] = login.body.secret as string;
      const ok = await call('POST', '/v1/auth/mfa/verify', {
        cookies: { sfdh_session: pending },
        payload: { code: currentCode(totpSecrets[emails.dev] ?? '') },
      });
      expect(ok.status).toBe(200);
      // Confirming enrolment also returns the recovery codes, once (see recovery-codes.test.ts).
      expect(ok.body).toEqual({ status: 'signed_in', recoveryCodes: expect.any(Array) });
      const full = ok.cookies.sfdh_session?.value ?? '';
      expect(full).not.toBe(pending);

      expect((await call('GET', '/v1/me', { cookies: { sfdh_session: full } })).status).toBe(200);
      // The pre-MFA token is replaced, not upgraded.
      expect((await call('GET', '/v1/me', { cookies: { sfdh_session: pending } })).status).toBe(
        401,
      );
    });

    it('asks only for the code once enrolled, and refuses a code that was already used', async () => {
      const login = await call('POST', '/v1/auth/login', {
        payload: { email: emails.dev, password: PASSWORD },
      });
      expect(login.body).toEqual({ status: 'mfa_required' });
      const pending = login.cookies.sfdh_session?.value ?? '';
      const secret = totpSecrets[emails.dev] ?? '';
      // As if the current code had just been used.
      const step = totpStep(Date.now());
      await owner.query('UPDATE users SET mfa_last_step = $2 WHERE id = $1', [ids.dev, step]);
      const replay = await call('POST', '/v1/auth/mfa/verify', {
        cookies: { sfdh_session: pending },
        payload: { code: totpCode(base32Decode(secret), step) },
      });
      expect(replay.status).toBe(401);
      const next = await call('POST', '/v1/auth/mfa/verify', {
        cookies: { sfdh_session: pending },
        payload: { code: totpCode(base32Decode(secret), step + 1) },
      });
      expect(next.status).toBe(200);
      await owner.query('UPDATE users SET failed_logins = 0 WHERE id = $1', [ids.dev]);
    });

    it('locks the account after 10 failed attempts, even for the right password', async () => {
      for (let i = 0; i < 10; i++) {
        await call('POST', '/v1/auth/login', {
          payload: { email: emails.victim, password: `wrong-${i}` },
        });
      }
      const res = await call('POST', '/v1/auth/login', {
        payload: { email: emails.victim, password: PASSWORD },
      });
      expect(res.status).toBe(429);
      expect(res.body.error).toMatchObject({ code: 'account_locked', fix: expect.any(String) });
      await owner.query('UPDATE users SET locked_until = NULL, failed_logins = 0 WHERE id = $1', [
        ids.victim,
      ]);
    });
  });

  describe('sessions', () => {
    it('ends a session after 12 hours without activity', async () => {
      const cookie = await signIn(emails.victim);
      expect((await call('GET', '/v1/me', { cookies: { sfdh_session: cookie } })).status).toBe(200);
      await owner.query(
        `UPDATE sessions SET last_seen_at = now() - interval '12 hours 1 minute'
         WHERE user_id = $1 AND revoked_at IS NULL`,
        [ids.victim],
      );
      const res = await call('GET', '/v1/me', { cookies: { sfdh_session: cookie } });
      expect(res.status).toBe(401);
      expect((res.body.error as { cause: string }).cause).toMatch(/12 hours without activity/);
    });

    it('keeps a session alive while it is used', async () => {
      const cookie = await signIn(emails.victim);
      await owner.query(
        `UPDATE sessions SET last_seen_at = now() - interval '11 hours'
         WHERE user_id = $1 AND revoked_at IS NULL`,
        [ids.victim],
      );
      expect((await call('GET', '/v1/me', { cookies: { sfdh_session: cookie } })).status).toBe(200);
      const { rows } = await owner.query(
        `SELECT last_seen_at > now() - interval '1 minute' AS fresh FROM sessions
         WHERE user_id = $1 AND revoked_at IS NULL`,
        [ids.victim],
      );
      expect(rows.every((r) => r.fresh)).toBe(true);
    });

    it('rejects the next request after an admin forces sign-out', async () => {
      const cookie = await signIn(emails.dev);
      expect((await call('GET', '/v1/me', { cookies: { sfdh_session: cookie } })).status).toBe(200);

      const denied = await call('POST', `/v1/users/${ids.victim}/sign-out`, { as: ids.dev });
      expect(denied.status).toBe(403);

      const res = await call('POST', `/v1/users/${ids.dev}/sign-out`, { as: ids.admin });
      expect(res.status).toBe(200);
      expect(res.body.revokedSessions).toBeGreaterThanOrEqual(1);
      const after = await call('GET', '/v1/me', { cookies: { sfdh_session: cookie } });
      expect(after.status).toBe(401);
      expect((after.body.error as { cause: string }).cause).toMatch(/signed out/);
    });

    it('cannot sign out a user of another workspace', async () => {
      const res = await call('POST', `/v1/users/${ids.bAdmin}/sign-out`, { as: ids.admin });
      expect(res.status).toBe(404);
    });

    it('logs out and clears the cookie', async () => {
      const cookie = await signIn(emails.admin);
      const res = await call('POST', '/v1/auth/logout', { cookies: { sfdh_session: cookie } });
      expect(res.status).toBe(204);
      expect(res.cookies.sfdh_session?.raw).toMatch(/Max-Age=0/);
      expect((await call('GET', '/v1/me', { cookies: { sfdh_session: cookie } })).status).toBe(401);
    });

    it('resets MFA so the next sign-in enrols again', async () => {
      const res = await call('POST', `/v1/users/${ids.victim}/mfa/reset`, { as: ids.admin });
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ mfaEnabled: false, hasPassword: true });
      const login = await call('POST', '/v1/auth/login', {
        payload: { email: emails.victim, password: PASSWORD },
      });
      expect(login.body.status).toBe('mfa_setup_required');
    });

    it('refuses state-changing browser requests from other origins', async () => {
      const evil = await call('POST', '/v1/auth/login', {
        payload: { email: emails.dev, password: PASSWORD },
        headers: { origin: 'https://evil.test' },
      });
      expect(evil.status).toBe(403);
      const ok = await call('POST', '/v1/auth/login', {
        payload: { email: emails.dev, password: PASSWORD },
        headers: { origin: APP_ORIGIN },
      });
      expect(ok.status).toBe(200);
    });
  });

  describe('deactivation', () => {
    it('ends every way in for a deactivated user, and reactivation restores their sign-in', async () => {
      const cookie = await signIn(emails.dev);
      const reset = await call('POST', `/v1/users/${ids.dev}/password-reset`, { as: ids.admin });
      expect(reset.status).toBe(201);
      const resetToken = String(reset.body.resetUrl).split('/reset-password/')[1];

      const res = await call('POST', `/v1/users/${ids.dev}/deactivate`, { as: ids.admin });
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ id: ids.dev, status: 'disabled' });

      // The session ends at its next request.
      const me = await call('GET', '/v1/me', { cookies: { sfdh_session: cookie } });
      expect(me.status).toBe(401);
      // No password sign-in (same answer as a wrong password, so it reveals nothing).
      const login = await call('POST', '/v1/auth/login', {
        payload: { email: emails.dev, password: PASSWORD },
      });
      expect(login.status).toBe(401);
      expect(login.cookies.sfdh_session).toBeUndefined();
      // The open reset link stopped working, and stays dead after reactivation.
      const check = await call('POST', '/v1/auth/password-reset/check', {
        payload: { token: resetToken },
      });
      expect(check.status).toBe(404);

      const back = await call('POST', `/v1/users/${ids.dev}/reactivate`, { as: ids.admin });
      expect(back.status).toBe(200);
      expect(back.body).toMatchObject({ status: 'active', hasPassword: true, mfaEnabled: true });
      expect(
        (await call('POST', '/v1/auth/password-reset/check', { payload: { token: resetToken } }))
          .status,
      ).toBe(404);
      // Existing password and authenticator work again: straight to the code, no re-enrolment.
      await owner.query('UPDATE users SET mfa_last_step = NULL WHERE id = $1', [ids.dev]);
      const again = await call('POST', '/v1/auth/login', {
        payload: { email: emails.dev, password: PASSWORD },
      });
      expect(again.body.status).toBe('mfa_required');
      expect(await signIn(emails.dev)).not.toBe('');
    });

    it('only admins can deactivate, and never another workspace’s user', async () => {
      const denied = await call('POST', `/v1/users/${ids.victim}/deactivate`, { as: ids.dev });
      expect(denied.status).toBe(403);
      const other = await call('POST', `/v1/users/${ids.bAdmin}/deactivate`, { as: ids.admin });
      expect(other.status).toBe(404);
      const { rows } = await owner.query('SELECT status FROM users WHERE id = $1', [ids.bAdmin]);
      expect(rows[0].status).toBe('active');
    });
  });

  describe('invitations', () => {
    it('accepts an invitation with a password and goes straight to MFA enrolment', async () => {
      const invite = await call('POST', '/v1/users/invitations', {
        as: ids.admin,
        payload: { email: `new-${run}@${slugA}.test`, role: 'developer' },
      });
      const token = String(invite.body.inviteUrl).split('/invite/')[1] ?? '';
      const accept = await call('POST', '/v1/auth/invitations/accept', {
        payload: { token, name: 'New Person', password: PASSWORD },
      });
      expect(accept.status).toBe(200);
      expect(accept.body.status).toBe('mfa_setup_required');
      expect(accept.cookies.sfdh_session).toBeDefined();

      const again = await call('POST', '/v1/auth/invitations/accept', {
        payload: { token, password: PASSWORD },
      });
      expect(again.status).toBe(404);
      expect(again.body.error).toMatchObject({ code: 'invitation_invalid' });
    });

    it('rejects a short password', async () => {
      const res = await call('POST', '/v1/auth/invitations/accept', {
        payload: { token: 'x', password: 'short' },
      });
      expect(res.status).toBe(400);
    });
  });

  describe('SSO connections (admin)', () => {
    let oidcConnectionId = '';

    it('only admins manage SSO', async () => {
      expect((await call('GET', '/v1/sso-connections', { as: ids.dev })).status).toBe(403);
    });

    it('creates an OIDC connection without ever returning the client secret', async () => {
      const res = await call('POST', '/v1/sso-connections', {
        as: ids.admin,
        payload: {
          protocol: 'oidc',
          name: 'Okta',
          issuer: idp.issuer,
          clientId: 'sfdh-client',
          clientSecret: 'sfdh-secret',
          domains: [oidcDomain.toUpperCase()],
        },
      });
      expect(res.status).toBe(201);
      expect(res.body).toMatchObject({
        protocol: 'oidc',
        domains: [
          {
            domain: oidcDomain,
            status: 'pending',
            txtRecord: {
              name: `_sfdh-verification.${oidcDomain}`,
              value: expect.stringMatching(/^sfdh-verification=[\w-]{43}$/),
            },
            verifiedAt: null,
            warning: null,
          },
        ],
        oidc: {
          issuer: idp.issuer,
          hasClientSecret: true,
          redirectUri: 'https://api.test/v1/auth/sso/oidc/callback',
        },
      });
      expect(JSON.stringify(res.body)).not.toContain('sfdh-secret');
      oidcConnectionId = res.body.id as string;
      const { rows } = await owner.query(
        'SELECT oidc_client_secret FROM sso_connections WHERE id = $1',
        [oidcConnectionId],
      );
      expect(rows[0].oidc_client_secret).toMatch(/^v1\./);
    });

    it('ignores pending domains in sign-in discovery and SSO enforcement', async () => {
      const discover = await call('POST', '/v1/auth/sso/discover', {
        payload: { email: emails.oidcUser },
      });
      expect(discover.body).toEqual({ sso: false, enforced: false, startUrl: null });
      await call('PATCH', `/v1/sso-connections/${oidcConnectionId}`, {
        as: ids.admin,
        payload: { enforced: true },
      });
      const dev = await call('POST', '/v1/auth/login', {
        payload: { email: emails.dev, password: PASSWORD },
      });
      expect(dev.status).toBe(200);
      await call('PATCH', `/v1/sso-connections/${oidcConnectionId}`, {
        as: ids.admin,
        payload: { enforced: false },
      });
    });

    it('queues a DNS check when an admin asks to verify a domain', async () => {
      const queue = app.get<MemoryDomainCheckQueue>(DOMAIN_CHECK_QUEUE);
      const url = `/v1/sso-connections/${oidcConnectionId}/domains/${oidcDomain.toUpperCase()}/verify`;
      expect((await call('POST', url, { as: ids.dev })).status).toBe(403);
      const res = await call('POST', url, { as: ids.admin });
      expect(res.status).toBe(202);
      expect(res.body).toMatchObject({
        check: 'queued',
        domain: { domain: oidcDomain, status: 'pending' },
      });
      expect(queue.jobs.at(-1)).toMatchObject({
        tenantId: tenantA,
        requestedBy: { id: ids.admin, email: emails.admin },
        requestId: expect.any(String),
      });
      const missing = await call(
        'POST',
        `/v1/sso-connections/${oidcConnectionId}/domains/other-${run}.test/verify`,
        { as: ids.admin },
      );
      expect(missing.status).toBe(404);
      const bad = await call('POST', `/v1/sso-connections/${oidcConnectionId}/domains/x/verify`, {
        as: ids.admin,
      });
      expect(bad.status).toBe(400);
    });

    it('lets several workspaces hold pending claims, each with its own record', async () => {
      const res = await call('POST', '/v1/sso-connections', {
        as: ids.bAdmin,
        payload: {
          protocol: 'oidc',
          name: 'Grab',
          issuer: idp.issuer,
          clientId: 'x',
          clientSecret: 'y',
          domains: [oidcDomain],
        },
      });
      expect(res.status).toBe(201);
      const [claimB] = res.body.domains as { status: string; txtRecord: { value: string } }[];
      const listA = await call('GET', '/v1/sso-connections', { as: ids.admin });
      const [connA] = listA.body.connections as { domains: { txtRecord: { value: string } }[] }[];
      expect(claimB?.status).toBe('pending');
      expect(claimB?.txtRecord.value).not.toBe(connA?.domains[0]?.txtRecord.value);
      const removed = await call('DELETE', `/v1/sso-connections/${res.body.id as string}`, {
        as: ids.bAdmin,
      });
      expect(removed.status).toBe(204);
    });

    it('does not let another workspace claim a verified domain', async () => {
      await markVerified(tenantA, oidcDomain);
      const res = await call('POST', '/v1/sso-connections', {
        as: ids.bAdmin,
        payload: {
          protocol: 'oidc',
          name: 'Grab',
          issuer: idp.issuer,
          clientId: 'x',
          clientSecret: 'y',
          domains: [oidcDomain],
        },
      });
      expect(res.status).toBe(409);
      expect(res.body.error).toMatchObject({ cause: expect.stringContaining('verified') });
      expect((await call('GET', '/v1/sso-connections', { as: ids.bAdmin })).body).toEqual({
        connections: [],
      });
    });

    it('keeps a domain verified when the domain list changes, and logs removed domains', async () => {
      const extra = `extra-${run}.test`;
      const added = await call('PATCH', `/v1/sso-connections/${oidcConnectionId}`, {
        as: ids.admin,
        payload: { domains: [oidcDomain, extra] },
      });
      expect(added.status).toBe(200);
      expect(added.body.domains).toMatchObject([
        { domain: extra, status: 'pending' },
        { domain: oidcDomain, status: 'verified', verifiedAt: expect.any(String) },
      ]);
      const back = await call('PATCH', `/v1/sso-connections/${oidcConnectionId}`, {
        as: ids.admin,
        payload: { domains: [oidcDomain] },
      });
      expect(back.body.domains).toMatchObject([{ domain: oidcDomain, status: 'verified' }]);
      const { rows } = await owner.query(
        `SELECT target_label, metadata FROM audit_events
         WHERE tenant_id = $1 AND action = 'sso_domain.removed'`,
        [tenantA],
      );
      expect(rows).toEqual([{ target_label: extra, metadata: { reason: 'removed_by_admin' } }]);
    });

    it('refuses the same domain on two connections of one workspace', async () => {
      const res = await call('POST', '/v1/sso-connections', {
        as: ids.admin,
        payload: {
          protocol: 'oidc',
          name: 'Second',
          issuer: idp.issuer,
          clientId: 'x',
          clientSecret: 'y',
          domains: [oidcDomain],
        },
      });
      expect(res.status).toBe(409);
      expect(res.body.error).toMatchObject({ cause: expect.stringContaining('this workspace') });
    });

    it('rejects fields of the other protocol and a bad certificate', async () => {
      const wrong = await call('PATCH', `/v1/sso-connections/${oidcConnectionId}`, {
        as: ids.admin,
        payload: { entryPoint: 'https://idp.test/sso' },
      });
      expect(wrong.status).toBe(400);
      const badCert = await call('POST', '/v1/sso-connections', {
        as: ids.bAdmin,
        payload: { protocol: 'saml', name: 'X', entryPoint: 'https://idp.test', idpCert: 'nope' },
      });
      expect(badCert.status).toBe(400);
    });

    it('enforcing SSO blocks password sign-in for non-admins only', async () => {
      await call('PATCH', `/v1/sso-connections/${oidcConnectionId}`, {
        as: ids.admin,
        payload: { enforced: true },
      });
      const dev = await call('POST', '/v1/auth/login', {
        payload: { email: emails.dev, password: PASSWORD },
      });
      expect(dev.status).toBe(403);
      expect(dev.body.error).toMatchObject({ code: 'sso_required' });
      const admin = await call('POST', '/v1/auth/login', {
        payload: { email: emails.admin, password: PASSWORD },
      });
      expect(admin.status).toBe(200);
      await call('PATCH', `/v1/sso-connections/${oidcConnectionId}`, {
        as: ids.admin,
        payload: { enforced: false },
      });
    });
  });

  describe('OIDC sign-in', () => {
    async function startOidc(email: string) {
      const start = await call(
        'GET',
        `/v1/auth/sso/start?email=${encodeURIComponent(email)}&returnTo=/releases`,
      );
      expect(start.status).toBe(302);
      const location = new URL(String(start.headers.location));
      return { location, binding: start.cookies.sfdh_sso_flow?.value ?? '' };
    }

    it('discovers SSO by email domain', async () => {
      const res = await call('POST', '/v1/auth/sso/discover', {
        payload: { email: emails.oidcUser },
      });
      expect(res.body).toMatchObject({
        sso: true,
        startUrl: expect.stringContaining('/sso/start'),
      });
      const none = await call('POST', '/v1/auth/sso/discover', { payload: { email: emails.dev } });
      expect(none.body).toEqual({ sso: false, enforced: false, startUrl: null });
    });

    it('signs a user in through the IdP and maps them to their workspace', async () => {
      const { location, binding } = await startOidc(emails.oidcUser);
      expect(location.origin).toBe(idp.issuer);
      expect(location.searchParams.get('code_challenge_method')).toBe('S256');
      idp.codes.set('code-1', {
        nonce: location.searchParams.get('nonce') ?? '',
        challenge: location.searchParams.get('code_challenge') ?? '',
        email: emails.oidcUser,
      });
      const state = location.searchParams.get('state') ?? '';
      const cb = await call('GET', `/v1/auth/sso/oidc/callback?code=code-1&state=${state}`, {
        cookies: { sfdh_sso_flow: binding },
      });
      expect(cb.status).toBe(302);
      expect(cb.headers.location).toBe('https://app.test/releases');
      const session = cb.cookies.sfdh_session?.value ?? '';
      const me = await call('GET', '/v1/me', { cookies: { sfdh_session: session } });
      expect(me.status).toBe(200);
      expect(me.body).toMatchObject({ user: { id: ids.oidcUser }, tenant: { id: tenantA } });

      // The flow is single-use.
      const replay = await call('GET', `/v1/auth/sso/oidc/callback?code=code-1&state=${state}`, {
        cookies: { sfdh_sso_flow: binding },
      });
      expect(String(replay.headers.location)).toContain('error=sso_flow_invalid');
    });

    it('activates an invited user on first SSO sign-in', async () => {
      const { location, binding } = await startOidc(emails.oidcInvited);
      idp.codes.set('code-2', {
        nonce: location.searchParams.get('nonce') ?? '',
        challenge: location.searchParams.get('code_challenge') ?? '',
        email: emails.oidcInvited,
      });
      const cb = await call(
        'GET',
        `/v1/auth/sso/oidc/callback?code=code-2&state=${location.searchParams.get('state')}`,
        { cookies: { sfdh_sso_flow: binding } },
      );
      expect(cb.status).toBe(302);
      const { rows } = await owner.query('SELECT status FROM users WHERE id = $1', [
        ids.oidcInvited,
      ]);
      expect(rows[0].status).toBe('active');
    });

    it('refuses a callback from another browser (no flow cookie)', async () => {
      const { location } = await startOidc(emails.oidcUser);
      const cb = await call(
        'GET',
        `/v1/auth/sso/oidc/callback?code=x&state=${location.searchParams.get('state')}`,
      );
      expect(cb.status).toBe(302);
      const to = new URL(String(cb.headers.location));
      expect(to.pathname).toBe('/login');
      expect(to.searchParams.get('error')).toBe('sso_flow_invalid');
      expect(to.searchParams.get('cause')).toBeTruthy();
      expect(to.searchParams.get('fix')).toBeTruthy();
    });

    it('refuses an IdP user who is not a member of the workspace', async () => {
      const stranger = `stranger@${oidcDomain}`;
      const { location, binding } = await startOidc(stranger);
      idp.codes.set('code-3', {
        nonce: location.searchParams.get('nonce') ?? '',
        challenge: location.searchParams.get('code_challenge') ?? '',
        email: stranger,
      });
      const cb = await call(
        'GET',
        `/v1/auth/sso/oidc/callback?code=code-3&state=${location.searchParams.get('state')}`,
        { cookies: { sfdh_sso_flow: binding } },
      );
      expect(String(cb.headers.location)).toContain('error=sso_user_not_found');
      expect(cb.cookies.sfdh_session).toBeUndefined();
    });

    it('refuses SSO for a deactivated user until they are reactivated', async () => {
      const callback = async (code: string) => {
        const { location, binding } = await startOidc(emails.oidcUser);
        idp.codes.set(code, {
          nonce: location.searchParams.get('nonce') ?? '',
          challenge: location.searchParams.get('code_challenge') ?? '',
          email: emails.oidcUser,
        });
        return call(
          'GET',
          `/v1/auth/sso/oidc/callback?code=${code}&state=${location.searchParams.get('state')}`,
          { cookies: { sfdh_sso_flow: binding } },
        );
      };
      expect(
        (await call('POST', `/v1/users/${ids.oidcUser}/deactivate`, { as: ids.admin })).status,
      ).toBe(200);
      const refused = await callback('code-deactivated');
      expect(String(refused.headers.location)).toContain('error=account_disabled');
      expect(refused.cookies.sfdh_session).toBeUndefined();

      expect(
        (await call('POST', `/v1/users/${ids.oidcUser}/reactivate`, { as: ids.admin })).status,
      ).toBe(200);
      const ok = await callback('code-reactivated');
      expect(ok.headers.location).toBe('https://app.test/releases');
      expect(ok.cookies.sfdh_session?.value).toBeTruthy();
    });

    it('sends unknown domains back to the login page', async () => {
      const res = await call('GET', `/v1/auth/sso/start?email=x@unknown-${run}.test`);
      expect(String(res.headers.location)).toContain('error=sso_not_configured');
    });
  });

  describe('SAML sign-in', () => {
    let connectionId = '';
    const idpIssuer = 'https://idp.saml.test/entity';

    beforeAll(async () => {
      const res = await call('POST', '/v1/sso-connections', {
        as: ids.bAdmin,
        payload: {
          protocol: 'saml',
          name: 'Azure AD',
          entryPoint: 'https://idp.saml.test/sso',
          idpIssuer,
          idpCert,
          domains: [samlDomain],
        },
      });
      expect(res.status).toBe(201);
      connectionId = res.body.id as string;
      expect(res.body.saml).toMatchObject({
        acsUrl: `https://api.test/v1/auth/sso/saml/${connectionId}/acs`,
        idpCertFingerprint: expect.stringMatching(/^([0-9A-F]{2}:){31}[0-9A-F]{2}$/),
      });
    });

    async function startSaml() {
      const start = await call('GET', `/v1/auth/sso/start?workspace=${slugB}`);
      expect(start.status).toBe(302);
      const location = new URL(String(start.headers.location));
      const request = inflateRawSync(
        Buffer.from(location.searchParams.get('SAMLRequest') ?? '', 'base64'),
      ).toString();
      return {
        relayState: location.searchParams.get('RelayState') ?? '',
        requestId: /ID="([^"]+)"/.exec(request)?.[1] ?? '',
        binding: start.cookies.sfdh_sso_flow?.value ?? '',
        flowCookie: start.cookies.sfdh_sso_flow?.raw ?? '',
      };
    }

    function post(relayState: string, xml: string, binding: string) {
      return call('POST', `/v1/auth/sso/saml/${connectionId}/acs`, {
        cookies: { sfdh_sso_flow: binding },
        headers: {
          'content-type': 'application/x-www-form-urlencoded',
          origin: 'https://idp.saml.test',
        },
        payload: new URLSearchParams({
          SAMLResponse: Buffer.from(xml).toString('base64'),
          RelayState: relayState,
        }).toString(),
      });
    }

    it('serves SP metadata', async () => {
      const res = await app.inject({
        method: 'GET',
        url: `/v1/auth/sso/saml/${connectionId}/metadata`,
      });
      expect(res.statusCode).toBe(200);
      expect(res.body).toContain(`/v1/auth/sso/saml/${connectionId}/acs`);
      expect(res.body).toMatch(/ID="_[\w-]+"/);
    });

    it('lets the IdP POST cross-site back to the ACS (SameSite=None flow cookie)', async () => {
      const { flowCookie } = await startSaml();
      expect(flowCookie).toMatch(/SameSite=None/);
      expect(flowCookie).toMatch(/Secure/);
    });

    it('accepts a signed assertion that answers this browser’s request', async () => {
      const { relayState, requestId, binding } = await startSaml();
      const acsUrl = `https://api.test/v1/auth/sso/saml/${connectionId}/acs`;
      const xml = signedSamlResponse({
        requestId,
        acsUrl,
        audience: `https://api.test/v1/auth/sso/saml/${connectionId}/metadata`,
        idpIssuer,
        email: emails.samlUser,
      });
      const res = await post(relayState, xml, binding);
      expect(res.status).toBe(302);
      expect(res.headers.location).toBe('https://app.test/');
      const me = await call('GET', '/v1/me', {
        cookies: { sfdh_session: res.cookies.sfdh_session?.value ?? '' },
      });
      expect(me.body).toMatchObject({ user: { id: ids.samlUser }, tenant: { id: tenantB } });
    });

    it('rejects a tampered assertion', async () => {
      const { relayState, requestId, binding } = await startSaml();
      const xml = signedSamlResponse({
        requestId,
        acsUrl: `https://api.test/v1/auth/sso/saml/${connectionId}/acs`,
        audience: `https://api.test/v1/auth/sso/saml/${connectionId}/metadata`,
        idpIssuer,
        email: emails.samlUser,
      }).replace(emails.samlUser, emails.bAdmin);
      const res = await post(relayState, xml, binding);
      expect(String(res.headers.location)).toContain('error=sso_response_invalid');
      expect(res.cookies.sfdh_session).toBeUndefined();
    });

    it('rejects an assertion answering a different request', async () => {
      const first = await startSaml();
      const second = await startSaml();
      const xml = signedSamlResponse({
        requestId: first.requestId,
        acsUrl: `https://api.test/v1/auth/sso/saml/${connectionId}/acs`,
        audience: `https://api.test/v1/auth/sso/saml/${connectionId}/metadata`,
        idpIssuer,
        email: emails.samlUser,
      });
      const res = await post(second.relayState, xml, second.binding);
      expect(String(res.headers.location)).toContain('error=sso_response_invalid');
    });
  });

  // Runs last: checks the audit events the flows above wrote.
  describe('audit trail', () => {
    async function events(tenantId: string, action: string) {
      const { rows } = await owner.query<{
        actor_id: string | null;
        actor_email: string | null;
        target_id: string | null;
        before: Record<string, unknown> | null;
        after: Record<string, unknown> | null;
        metadata: Record<string, unknown> | null;
        ip: string | null;
        user_agent: string | null;
        request_id: string | null;
      }>(
        `SELECT actor_id, actor_email, target_id, before, after, metadata, ip, user_agent, request_id
         FROM audit_events WHERE tenant_id = $1 AND action = $2 ORDER BY occurred_at, id`,
        [tenantId, action],
      );
      return rows;
    }

    it('records successful sign-ins with the method, IP, user agent and request ID', async () => {
      const ok = await events(tenantA, 'auth.login.succeeded');
      expect(ok).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            actor_id: ids.dev,
            actor_email: emails.dev,
            metadata: expect.objectContaining({ method: 'password', mfa: true }),
            ip: '127.0.0.1',
            request_id: expect.stringMatching(/^[0-9a-f-]{36}$/),
          }),
          expect.objectContaining({
            actor_id: ids.oidcUser,
            metadata: expect.objectContaining({ method: 'oidc' }),
          }),
        ]),
      );
      const saml = await events(tenantB, 'auth.login.succeeded');
      expect(saml).toEqual([
        expect.objectContaining({
          actor_id: ids.samlUser,
          metadata: expect.objectContaining({ method: 'saml' }),
        }),
      ]);
    });

    it('records failed sign-ins, lockouts and MFA enrolment, without secrets', async () => {
      const failed = await events(tenantA, 'auth.login.failed');
      const reasons = failed.map((e) => `${e.actor_email}:${String(e.metadata?.reason)}`);
      expect(reasons).toEqual(
        expect.arrayContaining([
          `${emails.dev}:invalid_password`,
          `${emails.dev}:invalid_mfa_code`,
          `${emails.victim}:account_locked`,
        ]),
      );
      expect(JSON.stringify(failed)).not.toContain('wrong-');
      expect(await events(tenantA, 'auth.account.locked')).toEqual([
        expect.objectContaining({ actor_id: ids.victim, target_id: ids.victim }),
      ]);
      expect((await events(tenantA, 'auth.mfa.enrolled')).map((e) => e.actor_id)).toContain(
        ids.dev,
      );
    });

    it('records failed SSO sign-ins in the workspace whose IdP answered', async () => {
      const failed = await events(tenantA, 'auth.login.failed');
      expect(failed).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            actor_id: null,
            metadata: expect.objectContaining({ method: 'oidc', reason: 'sso_user_not_found' }),
          }),
        ]),
      );
      const samlFailed = await events(tenantB, 'auth.login.failed');
      expect(samlFailed.map((e) => e.metadata?.reason)).toContain('sso_response_invalid');
    });

    it('records logout, invitations accepted, and admin actions on users', async () => {
      expect((await events(tenantA, 'auth.logout')).length).toBeGreaterThan(0);
      const accepted = await events(tenantA, 'user.invitation.accepted');
      expect(accepted).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            actor_id: ids.oidcInvited,
            before: { status: 'invited' },
            after: { status: 'active' },
            metadata: { signInWith: 'oidc' },
          }),
          expect.objectContaining({ metadata: { signInWith: 'password' } }),
        ]),
      );
      expect((await events(tenantA, 'user.sessions.revoked'))[0]).toMatchObject({
        actor_id: ids.admin,
        metadata: { revokedSessions: expect.any(Number) },
      });
      expect((await events(tenantA, 'user.mfa.reset'))[0]).toMatchObject({
        actor_id: ids.admin,
        after: { mfaEnabled: false },
      });
    });

    it('records SSO connection changes and never the client secret', async () => {
      const created = await events(tenantA, 'sso_connection.created');
      expect(created[0]).toMatchObject({
        actor_id: ids.admin,
        after: expect.objectContaining({ protocol: 'oidc', domains: [oidcDomain] }),
      });
      const updated = await events(tenantA, 'sso_connection.updated');
      expect(updated).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ before: { enforced: false }, after: { enforced: true } }),
        ]),
      );
      const all = JSON.stringify([...created, ...updated]);
      expect(all).not.toContain('sfdh-secret');
      expect(all).not.toMatch(/clientSecret"/);
    });
  });
});
