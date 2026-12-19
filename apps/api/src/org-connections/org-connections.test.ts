import 'reflect-metadata';
import { createHash, createHmac, randomBytes, randomUUID } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../app.factory.js';
import { DEV_USER_HEADER } from '../auth/authenticator.js';
import {
  type MemoryOrgCheckQueue,
  type MemoryOrgRevokeQueue,
  ORG_CHECK_QUEUE,
  ORG_REVOKE_QUEUE,
} from './check-queue.js';

const appUrl = process.env.DATABASE_URL;
const ownerUrl = process.env.MIGRATE_DATABASE_URL;
if (process.env.CI && (!appUrl || !ownerUrl)) {
  throw new Error('CI must run the database tests: set DATABASE_URL and MIGRATE_DATABASE_URL.');
}

const CLIENT_ID = 'test-consumer-key';
const CLIENT_SECRET = 'test-consumer-secret';
const CALLBACK = 'https://api.test/v1/org-connections/oauth/callback';

/** 18-character Salesforce-style IDs with a given prefix. */
function sfId(prefix: string): string {
  return (prefix + randomBytes(12).toString('hex')).slice(0, 18);
}

interface Approval {
  challenge: string;
  orgId: string;
  userId: string;
  refreshToken: string;
  host: string;
}

/**
 * Fake Salesforce login host: the token endpoint checks the client credentials, redirect URI and
 * PKCE verifier like Salesforce does, and answers with a signed token response.
 */
async function startSalesforce() {
  const codes = new Map<string, Approval>();
  const requests: { host: string; form: URLSearchParams }[] = [];
  let badSignature = false;
  const server: Server = createServer((req, res) => {
    const json = (status: number, body: unknown) =>
      res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
    if (req.url !== '/services/oauth2/token' || req.method !== 'POST') return json(404, {});
    let raw = '';
    req.on('data', (chunk: Buffer) => (raw += chunk.toString()));
    req.on('end', () => {
      const form = new URLSearchParams(raw);
      const host = req.headers.host ?? '';
      requests.push({ host, form });
      const approval = codes.get(form.get('code') ?? '');
      codes.delete(form.get('code') ?? '');
      const challenge = createHash('sha256')
        .update(form.get('code_verifier') ?? '')
        .digest('base64url');
      if (form.get('client_id') !== CLIENT_ID || form.get('client_secret') !== CLIENT_SECRET) {
        return json(400, {
          error: 'invalid_client_id',
          error_description: 'client identifier invalid',
        });
      }
      if (
        !approval ||
        approval.host !== host ||
        approval.challenge !== challenge ||
        form.get('redirect_uri') !== CALLBACK ||
        form.get('grant_type') !== 'authorization_code'
      ) {
        return json(400, { error: 'invalid_grant', error_description: 'authentication failure' });
      }
      const id = `http://${host}/id/${approval.orgId}/${approval.userId}`;
      const issuedAt = String(Date.now());
      const signature = badSignature
        ? 'AAAA'
        : createHmac('sha256', CLIENT_SECRET)
            .update(id + issuedAt)
            .digest('base64');
      json(200, {
        access_token: `${approval.orgId}!AQ0AQ.access-token`,
        refresh_token: approval.refreshToken,
        signature,
        scope: 'refresh_token api',
        instance_url: `http://${host}`,
        id,
        token_type: 'Bearer',
        issued_at: issuedAt,
      });
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as AddressInfo).port;
  return {
    server,
    codes,
    requests,
    setBadSignature: (on: boolean) => {
      badSignature = on;
    },
    // Production and sandbox logins on different hosts, so tests can tell which one was used.
    productionUrl: `http://127.0.0.1:${port}`,
    sandboxUrl: `http://localhost:${port}`,
  };
}

describe.skipIf(!appUrl || !ownerUrl)('Salesforce org connections', () => {
  const tenantA = randomUUID();
  const tenantB = randomUUID();
  const users = {
    admin: randomUUID(),
    release_manager: randomUUID(),
    developer: randomUUID(),
    viewer: randomUUID(),
    adminB: randomUUID(),
  };
  let owner: pg.Client;
  let app: NestFastifyApplication;
  let sf: Awaited<ReturnType<typeof startSalesforce>>;
  let queue: MemoryOrgCheckQueue;
  let revokes: MemoryOrgRevokeQueue;
  const saved: Record<string, string | undefined> = {};

  async function call(
    as: string,
    method: 'GET' | 'POST' | 'DELETE',
    url: string,
    payload?: object,
  ) {
    const res = await app.inject({
      method,
      url,
      headers: { [DEV_USER_HEADER]: as },
      ...(payload && { payload }),
    });
    return {
      status: res.statusCode,
      body: (res.body ? res.json() : {}) as Record<string, unknown>,
      cookies: res.cookies,
      headers: res.headers,
    };
  }

  /** Starts a connection as `as`, approves it at the fake Salesforce and returns the start answer. */
  async function start(as: string, body: object = { orgType: 'production' }) {
    const res = await call(as, 'POST', '/v1/org-connections/oauth/start', body);
    expect(res.status).toBe(200);
    const url = new URL(res.body.authorizeUrl as string);
    const binding = res.cookies.find((c) => c.name === 'sfdh_org_connect_flow')?.value ?? '';
    return { res, url, state: url.searchParams.get('state') ?? '', binding };
  }

  function approve(
    url: URL,
    approval: Partial<Omit<Approval, 'challenge' | 'host'>> = {},
  ): { code: string; approval: Approval } {
    const code = `aPrx${randomBytes(16).toString('hex')}`;
    const full: Approval = {
      challenge: url.searchParams.get('code_challenge') ?? '',
      orgId: approval.orgId ?? sfId('00D'),
      userId: approval.userId ?? sfId('005'),
      refreshToken: approval.refreshToken ?? `5Aep861${randomBytes(24).toString('base64url')}`,
      host: url.host,
    };
    sf.codes.set(code, full);
    return { code, approval: full };
  }

  async function callback(query: Record<string, string>, binding?: string) {
    const res = await app.inject({
      method: 'GET',
      url: `/v1/org-connections/oauth/callback?${new URLSearchParams(query).toString()}`,
      ...(binding !== undefined && { cookies: { sfdh_org_connect_flow: binding } }),
    });
    expect(res.statusCode).toBe(302);
    return { location: new URL(String(res.headers.location)), headers: res.headers };
  }

  async function connect(as: string, approval: Partial<Approval> = {}, body?: object) {
    const s = await start(as, body);
    const a = approve(s.url, approval);
    const cb = await callback({ code: a.code, state: s.state }, s.binding);
    return { ...s, ...a, location: cb.location };
  }

  beforeAll(async () => {
    sf = await startSalesforce();
    for (const key of [
      'SALESFORCE_CLIENT_ID',
      'SALESFORCE_CLIENT_SECRET',
      'SALESFORCE_LOGIN_URL',
      'SALESFORCE_SANDBOX_LOGIN_URL',
    ]) {
      saved[key] = process.env[key];
    }
    process.env.SALESFORCE_CLIENT_ID = CLIENT_ID;
    process.env.SALESFORCE_CLIENT_SECRET = CLIENT_SECRET;
    process.env.SALESFORCE_LOGIN_URL = sf.productionUrl;
    process.env.SALESFORCE_SANDBOX_LOGIN_URL = sf.sandboxUrl;

    owner = new pg.Client({ connectionString: ownerUrl });
    await owner.connect();
    for (const t of [tenantA, tenantB]) {
      await owner.query(
        `INSERT INTO tenants (id, slug, name, updated_at) VALUES ($1::uuid, $1::text, $1::text, now())`,
        [t],
      );
    }
    for (const [key, id] of Object.entries(users)) {
      const role = key === 'adminB' ? 'admin' : key;
      await owner.query(
        `INSERT INTO users (id, tenant_id, email, role, status, updated_at)
         VALUES ($1, $2, $3, $4, 'active', now())`,
        [id, key === 'adminB' ? tenantB : tenantA, `${key}-${id.slice(0, 8)}@orgs.test`, role],
      );
    }
    app = await createApp();
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
    queue = app.get(ORG_CHECK_QUEUE);
    revokes = app.get(ORG_REVOKE_QUEUE);
  });

  beforeEach(() => {
    queue.jobs.length = 0;
    queue.failing = false;
    revokes.jobs.length = 0;
    revokes.failing = false;
    sf.setBadSignature(false);
  });

  afterAll(async () => {
    await app?.close();
    sf?.server.close();
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) Reflect.deleteProperty(process.env, key);
      else process.env[key] = value;
    }
    if (owner) {
      for (const table of [
        'org_oauth_flows',
        'project_validation_orgs',
        'projects',
        'repo_connections',
        'git_installations',
        'org_token_revocations',
        'org_connections',
        'vault_secrets',
        'tenant_keys',
      ]) {
        await owner.query(`DELETE FROM ${table} WHERE tenant_id IN ($1, $2)`, [tenantA, tenantB]);
      }
      await owner.query('DELETE FROM users WHERE tenant_id IN ($1, $2)', [tenantA, tenantB]);
      // audit_events is append-only (a trigger refuses DELETE), so the tenants stay too.
      await owner.end();
    }
  });

  it('starts an approval at login.salesforce.com with PKCE, asking for api and refresh_token only', async () => {
    const { res, url, state, binding } = await start(users.admin);
    expect(url.origin).toBe(sf.productionUrl);
    expect(url.pathname).toBe('/services/oauth2/authorize');
    expect(Object.fromEntries(url.searchParams)).toMatchObject({
      response_type: 'code',
      client_id: CLIENT_ID,
      redirect_uri: CALLBACK,
      scope: 'api refresh_token',
      code_challenge_method: 'S256',
    });
    expect(url.searchParams.get('code_challenge')).toMatch(/^[\w-]{43}$/);
    expect(state).toMatch(/^[0-9a-f-]{36}$/);
    expect(binding.length).toBeGreaterThan(20);
    const raw = String(res.headers['set-cookie']);
    expect(raw).toContain('HttpOnly');
    expect(raw).toContain('SameSite=Lax');
    // The browser-binding value is stored only as a hash.
    const { rows } = await owner.query('SELECT binding_hash FROM org_oauth_flows WHERE id = $1', [
      state,
    ]);
    expect(rows[0].binding_hash).not.toBe(binding);
  });

  it('uses the sandbox login host for a sandbox', async () => {
    const { url } = await start(users.admin, { orgType: 'sandbox' });
    expect(url.origin).toBe(sf.sandboxUrl);
  });

  it('only lets roles with connections.manage connect or re-check orgs', async () => {
    for (const role of ['release_manager', 'developer', 'viewer'] as const) {
      const res = await call(users[role], 'POST', '/v1/org-connections/oauth/start', {
        orgType: 'production',
      });
      expect(res.status).toBe(403);
      expect(res.body.error).toMatchObject({ code: 'forbidden' });
    }
  });

  it('refuses a My Domain that does not match the org type', async () => {
    const res = await call(users.admin, 'POST', '/v1/org-connections/oauth/start', {
      orgType: 'production',
      myDomain: 'acme--uat.sandbox.my.salesforce.com',
    });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatchObject({ code: 'my_domain_type_mismatch' });
  });

  it('connects an org: stores only an encrypted refresh token, audits, and queues a check', async () => {
    const { location, approval, state } = await connect(users.admin);
    expect(location.origin + location.pathname).toBe('https://app.test/settings/orgs');
    const id = location.searchParams.get('orgConnectionId') ?? '';
    expect(id).toMatch(/^[0-9a-f-]{36}$/);

    // The code went to the production host with the PKCE verifier.
    const exchange = sf.requests.at(-1);
    expect(exchange?.host).toBe(new URL(sf.productionUrl).host);
    expect(exchange?.form.get('code_verifier')).toBeTruthy();

    const { rows } = await owner.query(
      `SELECT c.*, s.ciphertext, s.purpose FROM org_connections c
       JOIN vault_secrets s ON s.id = c.refresh_token_secret_id WHERE c.id = $1`,
      [id],
    );
    const row = rows[0];
    expect(row).toMatchObject({
      tenant_id: tenantA,
      sf_org_id: approval.orgId,
      sf_user_id: approval.userId,
      org_type: 'production',
      instance_url: sf.productionUrl,
      status: 'checking',
      connected_by_id: users.admin,
      purpose: 'salesforce.refresh_token',
    });
    expect(row.ciphertext).toMatch(/^vault1\./);
    expect(JSON.stringify(row)).not.toContain(approval.refreshToken);

    // The approval is single-use.
    const { rows: flows } = await owner.query('SELECT 1 FROM org_oauth_flows WHERE id = $1', [
      state,
    ]);
    expect(flows).toHaveLength(0);

    expect(queue.jobs).toEqual([
      expect.objectContaining({ tenantId: tenantA, orgConnectionId: id }),
    ]);

    const { rows: events } = await owner.query(
      `SELECT action, actor_id, target_id, metadata FROM audit_events
       WHERE tenant_id = $1 AND target_id = $2`,
      [tenantA, id],
    );
    expect(events).toEqual([
      expect.objectContaining({
        action: 'org_connection.connected',
        actor_id: users.admin,
        metadata: expect.objectContaining({ orgId: approval.orgId, orgType: 'production' }),
      }),
    ]);
    expect(JSON.stringify(events)).not.toContain(approval.refreshToken);

    // Everyone in the workspace can see it; nobody sees a token.
    const list = await call(users.viewer, 'GET', '/v1/org-connections');
    expect(list.status).toBe(200);
    const dto = (list.body.connections as Record<string, unknown>[]).find((c) => c.id === id);
    expect(dto).toMatchObject({
      orgId: approval.orgId,
      orgType: 'production',
      salesforceUserId: approval.userId,
      status: 'checking',
      username: null,
      warning: null,
      lastError: null,
    });
    expect(JSON.stringify(list.body)).not.toMatch(/secret|refresh/i);
  });

  it('reconnecting the same org updates it and replaces its token', async () => {
    const orgId = sfId('00D');
    const first = await connect(users.admin, { orgId });
    const id = first.location.searchParams.get('orgConnectionId');
    const { rows: before } = await owner.query(
      'SELECT refresh_token_secret_id FROM org_connections WHERE id = $1',
      [id],
    );
    const second = await connect(users.admin, { orgId }, { orgType: 'production' });
    expect(second.location.searchParams.get('orgConnectionId')).toBe(id);
    const { rows: after } = await owner.query(
      'SELECT refresh_token_secret_id, sf_user_id FROM org_connections WHERE id = $1',
      [id],
    );
    expect(after[0].refresh_token_secret_id).not.toBe(before[0].refresh_token_secret_id);
    expect(after[0].sf_user_id).toBe(second.approval.userId);
    const { rows: old } = await owner.query('SELECT 1 FROM vault_secrets WHERE id = $1', [
      before[0].refresh_token_secret_id,
    ]);
    expect(old).toHaveLength(0);
    const { rows: events } = await owner.query(
      `SELECT action, before, after FROM audit_events WHERE tenant_id = $1 AND target_id = $2 ORDER BY occurred_at`,
      [tenantA, id],
    );
    expect(events.map((e) => e.action)).toEqual([
      'org_connection.connected',
      'org_connection.reconnected',
    ]);
    expect(events[1].after).toMatchObject({ sfUserId: second.approval.userId });
  });

  it('refuses a callback from another browser, a replayed approval or an unknown state', async () => {
    const s = await start(users.admin);
    const a = approve(s.url);
    const wrongBrowser = await callback({ code: a.code, state: s.state }, 'not-the-cookie');
    expect(wrongBrowser.location.pathname).toBe('/settings/orgs');
    expect(wrongBrowser.location.searchParams.get('error')).toBe('org_connect_flow_invalid');
    expect(wrongBrowser.location.searchParams.get('fix')).toBeTruthy();

    // The flow was consumed by the failed attempt, so the right cookie no longer works either.
    const replay = await callback({ code: a.code, state: s.state }, s.binding);
    expect(replay.location.searchParams.get('error')).toBe('org_connect_flow_invalid');

    const noCookie = await callback({ code: 'x', state: randomUUID() });
    expect(noCookie.location.searchParams.get('error')).toBe('org_connect_flow_invalid');
    const { rows } = await owner.query('SELECT 1 FROM org_connections WHERE sf_org_id = $1', [
      a.approval.orgId,
    ]);
    expect(rows).toHaveLength(0);
  });

  it('returns to the page the user started from with the cause when they deny access', async () => {
    const s = await start(users.admin, {
      orgType: 'sandbox',
      returnTo: '/projects/new?step=org',
    });
    const { location } = await callback(
      {
        error: 'access_denied',
        error_description: 'end-user denied authorization',
        state: s.state,
      },
      s.binding,
    );
    expect(location.pathname).toBe('/projects/new');
    expect(location.searchParams.get('step')).toBe('org');
    expect(location.searchParams.get('error')).toBe('access_denied');
    expect(location.searchParams.get('cause')).toBe(
      'The connection was not approved in Salesforce.',
    );
    expect(location.searchParams.get('fix')).toContain('Allow');
    const { rows } = await owner.query(
      `SELECT metadata FROM audit_events WHERE tenant_id = $1 AND action = 'org_connection.connect_failed'
       ORDER BY occurred_at DESC LIMIT 1`,
      [tenantA],
    );
    expect(rows[0].metadata).toMatchObject({ reason: 'access_denied', orgType: 'sandbox' });
  });

  it('refuses a token response whose signature does not match the client secret', async () => {
    sf.setBadSignature(true);
    const { location, approval } = await connect(users.admin);
    expect(location.searchParams.get('error')).toBe('salesforce_response_invalid');
    const { rows } = await owner.query('SELECT 1 FROM org_connections WHERE sf_org_id = $1', [
      approval.orgId,
    ]);
    expect(rows).toHaveLength(0);
  });

  it('refuses to finish if the user lost connections.manage while approving', async () => {
    const s = await start(users.admin);
    await owner.query(`UPDATE users SET role = 'developer' WHERE id = $1`, [users.admin]);
    try {
      const a = approve(s.url);
      const { location } = await callback({ code: a.code, state: s.state }, s.binding);
      expect(location.searchParams.get('error')).toBe('not_allowed');
    } finally {
      await owner.query(`UPDATE users SET role = 'admin' WHERE id = $1`, [users.admin]);
    }
  });

  it('still saves the connection when the check cannot be queued', async () => {
    queue.failing = true;
    const { location } = await connect(users.admin);
    expect(location.searchParams.get('orgConnectionId')).toBeTruthy();
  });

  it('shows missing permissions as a warning with Salesforce’s names and a next step', async () => {
    const { location } = await connect(users.admin);
    const id = location.searchParams.get('orgConnectionId');
    await owner.query(
      `UPDATE org_connections SET status = 'connected', username = 'deploy@acme.com',
       missing_permissions = ARRAY['PermissionsModifyMetadata','PermissionsViewSetup'],
       last_checked_at = now() WHERE id = $1`,
      [id],
    );
    const res = await call(users.developer, 'GET', `/v1/org-connections/${id}`);
    expect(res.status).toBe(200);
    expect(res.body.missingPermissions).toEqual([
      {
        permission: 'PermissionsModifyMetadata',
        label: 'Modify Metadata Through Metadata API Functions',
      },
      { permission: 'PermissionsViewSetup', label: 'View Setup and Configuration' },
    ]);
    expect(res.body.warning).toMatchObject({ code: 'permissions_missing' });
    expect((res.body.warning as { cause: string }).cause).toContain('deploy@acme.com');
    expect((res.body.warning as { fix: string }).fix).toContain('integration user');
  });

  it('queues a re-check for admins', async () => {
    const { location } = await connect(users.admin);
    const id = location.searchParams.get('orgConnectionId');
    queue.jobs.length = 0;
    const res = await call(users.admin, 'POST', `/v1/org-connections/${id}/check`);
    expect(res.status).toBe(202);
    expect(res.body.check).toBe('queued');
    expect(queue.jobs).toEqual([
      expect.objectContaining({
        orgConnectionId: id,
        requestedBy: expect.objectContaining({ id: users.admin }),
      }),
    ]);
    expect((await call(users.developer, 'POST', `/v1/org-connections/${id}/check`)).status).toBe(
      403,
    );
  });

  it('shows the daily API requests left, and warns when few are left', async () => {
    const { location } = await connect(users.admin);
    const id = location.searchParams.get('orgConnectionId');
    await owner.query(
      `UPDATE org_connections SET status = 'connected', api_requests_max = 100000,
       api_requests_remaining = 64000, last_checked_at = now() WHERE id = $1`,
      [id],
    );
    const ok = await call(users.viewer, 'GET', `/v1/org-connections/${id}`);
    expect(ok.body).toMatchObject({
      apiRequests: { max: 100000, remaining: 64000 },
      warning: null,
    });

    await owner.query('UPDATE org_connections SET api_requests_remaining = 900 WHERE id = $1', [
      id,
    ]);
    const low = await call(users.viewer, 'GET', `/v1/org-connections/${id}`);
    expect(low.body.warning).toMatchObject({ code: 'api_requests_low' });
    expect((low.body.warning as { cause: string }).cause).toContain('900 of its 100,000');
  });

  describe('disconnect', () => {
    /** A connected org with a stored token, and its vault secret ID. */
    async function connected() {
      const { location, approval } = await connect(users.admin);
      const id = location.searchParams.get('orgConnectionId') ?? '';
      const { rows } = await owner.query(
        'SELECT refresh_token_secret_id FROM org_connections WHERE id = $1',
        [id],
      );
      return { id, approval, secretId: rows[0].refresh_token_secret_id as string };
    }

    /** A project whose production org is `orgId`. */
    async function projectUsing(orgId: string, name: string) {
      const installation = randomUUID();
      const repo = randomUUID();
      const project = randomUUID();
      await owner.query(
        `INSERT INTO git_installations (id, tenant_id, external_id, account_login, account_type,
           repository_selection, updated_at)
         VALUES ($1, $2, $3, 'acme', 'Organization', 'selected', now())`,
        [installation, tenantA, String(Date.now() + Math.floor(Math.random() * 1e6))],
      );
      await owner.query(
        `INSERT INTO repo_connections (id, tenant_id, installation_id, external_id, full_name, updated_at)
         VALUES ($1, $2, $3, $4, 'acme/salesforce', now())`,
        [repo, tenantA, installation, String(Math.floor(Math.random() * 1e9))],
      );
      await owner.query(
        `INSERT INTO projects (id, tenant_id, name, repo_connection_id, release_branch_pattern,
           prod_org_connection_id, mode, policy, updated_at)
         VALUES ($1, $2, $3, $4, 'release/*', $5, 'self_deploy', '{"version":1}', now())`,
        [project, tenantA, name, repo, orgId],
      );
      return project;
    }

    it('removes an unused org, hands its token to the worker to revoke, and audits (acceptance)', async () => {
      const { id, approval, secretId } = await connected();
      const res = await call(users.admin, 'DELETE', `/v1/org-connections/${id}`);
      expect(res.status).toBe(202);
      expect(res.body).toEqual({
        connection: null,
        removed: true,
        projects: [],
        revocation: 'queued',
      });
      expect(
        (await owner.query('SELECT 1 FROM org_connections WHERE id = $1', [id])).rowCount,
      ).toBe(0);
      // The token waits, encrypted, for Salesforce to revoke it; the worker then deletes it.
      const { rows } = await owner.query(
        'SELECT id, secret_id, login_url, sf_org_id FROM org_token_revocations WHERE org_connection_id = $1',
        [id],
      );
      expect(rows).toEqual([
        expect.objectContaining({
          secret_id: secretId,
          login_url: sf.productionUrl,
          sf_org_id: approval.orgId,
        }),
      ]);
      expect(revokes.jobs).toEqual([
        { tenantId: tenantA, revocationId: rows[0].id, requestId: expect.anything() },
      ]);

      const { rows: events } = await owner.query(
        `SELECT action, actor_id, metadata FROM audit_events WHERE tenant_id = $1 AND target_id = $2
         ORDER BY occurred_at`,
        [tenantA, id],
      );
      expect(events.at(-1)).toMatchObject({
        action: 'org_connection.disconnected',
        actor_id: users.admin,
        metadata: { orgId: approval.orgId, projects: [] },
      });
      expect(JSON.stringify(events)).not.toContain(approval.refreshToken);
      expect((await call(users.admin, 'GET', `/v1/org-connections/${id}`)).status).toBe(404);
    });

    it('keeps an org projects use as disconnected; reconnecting restores it', async () => {
      const { id, approval } = await connected();
      await projectUsing(id, `Sales Cloud ${randomUUID().slice(0, 6)}`);
      const res = await call(users.admin, 'DELETE', `/v1/org-connections/${id}`);
      expect(res.status).toBe(202);
      expect(res.body).toMatchObject({
        removed: false,
        revocation: 'queued',
        projects: [expect.objectContaining({ name: expect.stringContaining('Sales Cloud') })],
        connection: {
          id,
          status: 'disconnected',
          disconnectedAt: expect.any(String),
          lastError: { code: 'org_disconnected' },
        },
      });
      const { rows } = await owner.query(
        'SELECT refresh_token_secret_id, disconnected_by_id FROM org_connections WHERE id = $1',
        [id],
      );
      expect(rows[0]).toEqual({ refresh_token_secret_id: null, disconnected_by_id: users.admin });

      // Nothing to check, and disconnecting again changes nothing.
      const check = await call(users.admin, 'POST', `/v1/org-connections/${id}/check`);
      expect(check.status).toBe(409);
      expect(check.body.error).toMatchObject({ code: 'org_disconnected' });
      const again = await call(users.admin, 'DELETE', `/v1/org-connections/${id}`);
      expect(again.body).toMatchObject({ removed: false, revocation: 'none' });

      // Connecting the same org again brings the row (and the projects using it) back.
      const back = await connect(users.admin, { orgId: approval.orgId, userId: approval.userId });
      expect(back.location.searchParams.get('orgConnectionId')).toBe(id);
      const dto = await call(users.admin, 'GET', `/v1/org-connections/${id}`);
      expect(dto.body).toMatchObject({ status: 'checking', disconnectedAt: null, lastError: null });
    });

    it('still disconnects when the revocation cannot be queued; the sweep retries', async () => {
      const { id } = await connected();
      revokes.failing = true;
      const res = await call(users.admin, 'DELETE', `/v1/org-connections/${id}`);
      expect(res.status).toBe(202);
      expect(res.body).toMatchObject({ removed: true, revocation: 'retrying' });
      const { rowCount } = await owner.query(
        'SELECT 1 FROM org_token_revocations WHERE org_connection_id = $1',
        [id],
      );
      expect(rowCount).toBe(1);
    });

    it('is for admins only, within their own workspace', async () => {
      const { id } = await connected();
      for (const role of [users.release_manager, users.developer, users.viewer]) {
        expect((await call(role, 'DELETE', `/v1/org-connections/${id}`)).status).toBe(403);
      }
      expect((await call(users.adminB, 'DELETE', `/v1/org-connections/${id}`)).status).toBe(404);
      expect((await call(users.admin, 'DELETE', '/v1/org-connections/not-a-uuid')).status).toBe(
        400,
      );
    });
  });

  it('keeps each workspace’s orgs to itself', async () => {
    const { location } = await connect(users.admin);
    const id = location.searchParams.get('orgConnectionId');
    expect((await call(users.adminB, 'GET', `/v1/org-connections/${id}`)).status).toBe(404);
    expect((await call(users.adminB, 'POST', `/v1/org-connections/${id}/check`)).status).toBe(404);
    const list = await call(users.adminB, 'GET', '/v1/org-connections');
    expect(list.body.connections).toEqual([]);
  });

  describe('from the New project wizard', () => {
    async function wizard(as = users.admin): Promise<string> {
      const res = await call(as, 'POST', '/v1/project-drafts', { name: 'Wizard project' });
      expect(res.status).toBe(201);
      return String(res.body.id);
    }

    async function draftOf(id: string, as = users.admin) {
      const res = await call(as, 'GET', `/v1/project-drafts/${id}`);
      expect(res.status).toBe(200);
      return res.body as {
        values: { prodOrgConnectionId: string | null; validationOrgConnectionIds: string[] };
        lastError: { code: string; cause: string; fix: string } | null;
      };
    }

    it('returns to the wizard with the new org selected, by org type (acceptance)', async () => {
      const draftId = await wizard();
      const prod = await connect(
        users.admin,
        {},
        { orgType: 'production', projectDraftId: draftId },
      );
      expect(prod.location.pathname).toBe(`/projects/new/${draftId}`);
      const prodId = prod.location.searchParams.get('orgConnectionId');
      expect(prodId).toMatch(/^[0-9a-f-]{36}$/);
      // Only the draft ID travelled: nothing entered in the wizard is in the URLs.
      expect(prod.url.toString()).not.toContain('Wizard');
      expect((await draftOf(draftId)).values.prodOrgConnectionId).toBe(prodId);

      const sandbox = await connect(
        users.admin,
        {},
        { orgType: 'sandbox', projectDraftId: draftId },
      );
      const sandboxId = sandbox.location.searchParams.get('orgConnectionId');
      const after = await draftOf(draftId);
      expect(after.values).toMatchObject({
        prodOrgConnectionId: prodId,
        validationOrgConnectionIds: [sandboxId],
      });
    });

    it('shows why when the approval is cancelled, on return and when coming back later (acceptance)', async () => {
      const draftId = await wizard();
      const s = await start(users.admin, { orgType: 'production', projectDraftId: draftId });
      const { location } = await callback(
        {
          error: 'access_denied',
          error_description: 'end-user denied authorization',
          state: s.state,
        },
        s.binding,
      );
      expect(location.pathname).toBe(`/projects/new/${draftId}`);
      expect(location.searchParams.get('error')).toBe('access_denied');
      const back = await draftOf(draftId);
      expect(back.lastError).toEqual({
        code: 'access_denied',
        cause: 'The connection was not approved in Salesforce.',
        fix: expect.stringContaining('Allow'),
      });
      expect(back.values.prodOrgConnectionId).toBeNull();
    });

    it('sends an approval that took too long back to the wizard, saying so', async () => {
      const draftId = await wizard();
      const s = await start(users.admin, { orgType: 'production', projectDraftId: draftId });
      await owner.query(
        `UPDATE org_oauth_flows SET expires_at = now() - interval '1 second' WHERE id = $1`,
        [s.state],
      );
      const a = approve(s.url);
      const { location } = await callback({ code: a.code, state: s.state }, s.binding);
      expect(location.pathname).toBe(`/projects/new/${draftId}`);
      expect(location.searchParams.get('error')).toBe('org_connect_flow_invalid');
      expect((await draftOf(draftId)).lastError?.code).toBe('org_connect_flow_invalid');
    });

    it('refuses a wizard that is not the user’s own', async () => {
      const others = await wizard(users.adminB);
      const res = await call(users.admin, 'POST', '/v1/org-connections/oauth/start', {
        orgType: 'production',
        projectDraftId: others,
      });
      expect(res.status).toBe(404);
      expect(res.body.error).toMatchObject({ code: 'project_draft_not_found' });
    });
  });
});
