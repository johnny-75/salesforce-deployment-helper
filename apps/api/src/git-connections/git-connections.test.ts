import 'reflect-metadata';
import { createHmac, randomBytes, randomInt, randomUUID } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../app.factory.js';
import { DEV_USER_HEADER } from '../auth/authenticator.js';
import { GIT_SYNC_QUEUE, type MemoryGitSyncQueue } from './sync-queue.js';

const appUrl = process.env.DATABASE_URL;
const ownerUrl = process.env.MIGRATE_DATABASE_URL;
if (process.env.CI && (!appUrl || !ownerUrl)) {
  throw new Error('CI must run the database tests: set DATABASE_URL and MIGRATE_DATABASE_URL.');
}

const CLIENT_ID = 'Iv23liTestClientId';
const CLIENT_SECRET = 'test-github-client-secret';
const WEBHOOK_SECRET = 'test-webhook-secret';

interface FakeInstallation {
  id: number;
  account: { login: string; type: 'Organization' | 'User' };
  repository_selection: 'all' | 'selected';
}

/**
 * Fake GitHub: the OAuth token endpoint, /user/installations (what each user can see) and token
 * revocation, checked like GitHub does.
 */
async function startGitHub() {
  /** code → GitHub user login. */
  const codes = new Map<string, string>();
  /** user token → login. */
  const tokens = new Map<string, string>();
  /** login → installations that user can see. */
  const visible = new Map<string, FakeInstallation[]>();
  const revoked: string[] = [];
  const server: Server = createServer((req, res) => {
    const json = (status: number, body?: unknown) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(body === undefined ? '' : JSON.stringify(body));
    };
    let raw = '';
    req.on('data', (chunk: Buffer) => (raw += chunk.toString()));
    req.on('end', () => {
      const url = new URL(req.url ?? '/', 'http://github.test');
      if (req.method === 'POST' && url.pathname === '/login/oauth/access_token') {
        const body = JSON.parse(raw) as Record<string, string>;
        if (body.client_id !== CLIENT_ID || body.client_secret !== CLIENT_SECRET) {
          return json(200, { error: 'incorrect_client_credentials' });
        }
        const login = codes.get(body.code ?? '');
        codes.delete(body.code ?? '');
        if (!login) return json(200, { error: 'bad_verification_code' });
        const token = `ghu_${randomBytes(20).toString('hex')}`;
        tokens.set(token, login);
        return json(200, { access_token: token, token_type: 'bearer', scope: '' });
      }
      if (req.method === 'GET' && url.pathname === '/user/installations') {
        const token = (req.headers.authorization ?? '').replace(/^Bearer /, '');
        const login = tokens.get(token);
        if (!login) return json(401, { message: 'Bad credentials' });
        const all = visible.get(login) ?? [];
        const page = Number(url.searchParams.get('page') ?? '1');
        const per = Number(url.searchParams.get('per_page') ?? '30');
        return json(200, {
          total_count: all.length,
          installations: all.slice((page - 1) * per, page * per),
        });
      }
      if (req.method === 'DELETE' && url.pathname === `/applications/${CLIENT_ID}/token`) {
        const basic = Buffer.from(`${CLIENT_ID}:${CLIENT_SECRET}`).toString('base64');
        if (req.headers.authorization !== `Basic ${basic}`) return json(401, {});
        const token = (JSON.parse(raw) as { access_token: string }).access_token;
        tokens.delete(token);
        revoked.push(token);
        return json(204);
      }
      json(404, { message: 'Not Found' });
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as AddressInfo).port;
  return { server, codes, tokens, visible, revoked, url: `http://127.0.0.1:${port}` };
}

describe.skipIf(!appUrl || !ownerUrl)('GitHub App installations and repositories', () => {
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
  let gh: Awaited<ReturnType<typeof startGitHub>>;
  let queue: MemoryGitSyncQueue;
  const saved: Record<string, string | undefined> = {};
  const ENV = {
    GITHUB_APP_SLUG: 'sfdh-test',
    GITHUB_APP_CLIENT_ID: CLIENT_ID,
    GITHUB_APP_CLIENT_SECRET: CLIENT_SECRET,
    GITHUB_WEBHOOK_SECRET: WEBHOOK_SECRET,
  };

  async function call(as: string, method: 'GET' | 'POST', url: string, payload?: object) {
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
    };
  }

  function newInstallation(
    login = `acme-${randomBytes(3).toString('hex')}`,
    overrides: Partial<FakeInstallation> = {},
  ): FakeInstallation {
    return {
      id: randomInt(1, 2 ** 40),
      account: { login, type: 'Organization' },
      repository_selection: 'selected',
      ...overrides,
    };
  }

  /** The GitHub user `login` can see `installation` and comes back with a fresh OAuth code. */
  function githubUser(login: string, installation?: FakeInstallation): string {
    if (installation) gh.visible.set(login, [...(gh.visible.get(login) ?? []), installation]);
    const code = randomBytes(10).toString('hex');
    gh.codes.set(code, login);
    return code;
  }

  async function start(as: string, body: object = {}) {
    const res = await call(as, 'POST', '/v1/git-installations/github/start', body);
    expect(res.status).toBe(200);
    const url = new URL(res.body.installUrl as string);
    const binding = res.cookies.find((c) => c.name === 'sfdh_git_install_flow')?.value ?? '';
    return { res, url, state: url.searchParams.get('state') ?? '', binding };
  }

  async function callback(query: Record<string, string>, binding?: string) {
    const res = await app.inject({
      method: 'GET',
      url: `/v1/git-installations/github/callback?${new URLSearchParams(query).toString()}`,
      ...(binding !== undefined && { cookies: { sfdh_git_install_flow: binding } }),
    });
    expect(res.statusCode).toBe(302);
    return new URL(String(res.headers.location));
  }

  /** Installs `installation` as `as` (GitHub user `login`), end to end. */
  async function install(as: string, installation: FakeInstallation, login = 'octocat') {
    const s = await start(as);
    const code = githubUser(login, installation);
    const location = await callback(
      {
        code,
        installation_id: String(installation.id),
        setup_action: 'install',
        state: s.state,
      },
      s.binding,
    );
    return { location, id: location.searchParams.get('gitInstallationId') ?? '' };
  }

  async function webhook(event: string, payload: object, secret = WEBHOOK_SECRET) {
    const body = JSON.stringify(payload);
    const signature = `sha256=${createHmac('sha256', secret).update(body).digest('hex')}`;
    const res = await app.inject({
      method: 'POST',
      url: '/v1/webhooks/github',
      headers: {
        'content-type': 'application/json',
        'x-github-event': event,
        'x-github-delivery': randomUUID(),
        'x-hub-signature-256': signature,
      },
      payload: body,
    });
    return { status: res.statusCode, body: res.json() as Record<string, unknown> };
  }

  /** What the worker's sync does: the repositories the installation can read. */
  async function addRepos(tenantId: string, gitInstallationId: string, names: string[]) {
    for (const name of names) {
      await owner.query(
        `INSERT INTO repo_connections (id, tenant_id, installation_id, external_id, full_name, default_branch, updated_at)
         VALUES ($1, $2, $3, $4, $5, 'main', now())`,
        [randomUUID(), tenantId, gitInstallationId, String(randomInt(1, 2 ** 40)), name],
      );
    }
  }

  async function repos(as: string, query = '') {
    const res = await call(as, 'GET', `/v1/repo-connections${query}`);
    expect(res.status).toBe(200);
    return res.body.repositories as Record<string, unknown>[];
  }

  async function auditActions(tenantId: string, targetId: string) {
    const { rows } = await owner.query<{ action: string; metadata: Record<string, unknown> }>(
      `SELECT action, metadata FROM audit_events WHERE tenant_id = $1 AND target_id = $2 ORDER BY occurred_at, id`,
      [tenantId, targetId],
    );
    return rows;
  }

  beforeAll(async () => {
    gh = await startGitHub();
    const env = { ...ENV, GITHUB_URL: gh.url, GITHUB_API_URL: gh.url };
    for (const [key, value] of Object.entries(env)) {
      saved[key] = process.env[key];
      process.env[key] = value;
    }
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
        [id, key === 'adminB' ? tenantB : tenantA, `${key}-${id.slice(0, 8)}@git.test`, role],
      );
    }
    app = await createApp();
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
    queue = app.get(GIT_SYNC_QUEUE);
  });

  beforeEach(() => {
    queue.jobs.length = 0;
    queue.failing = false;
  });

  afterAll(async () => {
    await app?.close();
    gh?.server.close();
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) Reflect.deleteProperty(process.env, key);
      else process.env[key] = value;
    }
    if (owner) {
      for (const table of ['git_install_flows', 'repo_connections', 'git_installations']) {
        await owner.query(`DELETE FROM ${table} WHERE tenant_id IN ($1, $2)`, [tenantA, tenantB]);
      }
      await owner.query('DELETE FROM users WHERE tenant_id IN ($1, $2)', [tenantA, tenantB]);
      // audit_events is append-only (a trigger refuses DELETE), so the tenants stay too.
      await owner.end();
    }
  });

  it('starts an installation at the app’s GitHub page with a state bound to this browser', async () => {
    const { res, url, state, binding } = await start(users.admin);
    expect(`${url.origin}${url.pathname}`).toBe(`${gh.url}/apps/sfdh-test/installations/new`);
    expect(state).toMatch(/^[0-9a-f-]{36}$/);
    expect(binding.length).toBeGreaterThan(20);
    const cookie = res.cookies.find((c) => c.name === 'sfdh_git_install_flow');
    expect(cookie).toMatchObject({ httpOnly: true, sameSite: 'Lax', maxAge: 600 });
  });

  it('lets only admins install or sync; everyone signed in can list', async () => {
    for (const role of ['release_manager', 'developer', 'viewer'] as const) {
      const res = await call(users[role], 'POST', '/v1/git-installations/github/start', {});
      expect(res.status).toBe(403);
    }
    const listed = await call(users.viewer, 'GET', '/v1/git-installations');
    expect(listed.status).toBe(200);
    expect((await call(users.viewer, 'GET', '/v1/repo-connections')).status).toBe(200);
  });

  it('installs on two repositories: only those two are selectable (acceptance)', async () => {
    const installation = newInstallation();
    const { location, id } = await install(users.admin, installation);
    expect(`${location.origin}${location.pathname}`).toBe('https://app.test/settings/repositories');
    expect(location.searchParams.get('error')).toBeNull();
    expect(id).toMatch(/^[0-9a-f-]{36}$/);

    // Saved with what GitHub said, and handed to the worker to list repositories.
    const got = await call(users.admin, 'GET', `/v1/git-installations/${id}`);
    expect(got.body).toMatchObject({
      provider: 'github',
      installationId: String(installation.id),
      accountLogin: installation.account.login,
      accountType: 'Organization',
      repositorySelection: 'selected',
      status: 'active',
      warning: null,
      manageUrl: `${gh.url}/organizations/${installation.account.login}/settings/installations/${installation.id}`,
      installedById: users.admin,
    });
    expect(queue.jobs).toEqual([
      expect.objectContaining({
        tenantId: tenantA,
        gitInstallationId: id,
        requestedBy: expect.objectContaining({ id: users.admin }),
      }),
    ]);
    expect(await auditActions(tenantA, id)).toEqual([
      expect.objectContaining({ action: 'git_installation.connected' }),
    ]);

    // The worker's sync finds the two chosen repositories.
    const login = installation.account.login;
    await addRepos(tenantA, id, [`${login}/force-app`, `${login}/release-tools`]);
    const selectable = await repos(users.developer, `?selectable=true&gitInstallationId=${id}`);
    expect(selectable.map((r) => r.fullName)).toEqual([
      `${login}/force-app`,
      `${login}/release-tools`,
    ]);
    expect(selectable[0]).toMatchObject({
      selectable: true,
      status: 'active',
      defaultBranch: 'main',
    });

    // Another workspace sees none of them.
    expect(await repos(users.adminB)).toEqual([]);
  });

  it('verifies the installer with GitHub and revokes the user token straight away', async () => {
    const before = gh.revoked.length;
    const { id } = await install(users.admin, newInstallation());
    expect(id).toBeTruthy();
    expect(gh.revoked.length).toBe(before + 1);
    expect(gh.tokens.size).toBe(0);
  });

  it('refuses an installation the GitHub user cannot see (a typed-in installation ID)', async () => {
    const someoneElses = newInstallation();
    const s = await start(users.admin);
    const code = githubUser('mallory'); // sees no installations
    const location = await callback(
      { code, installation_id: String(someoneElses.id), setup_action: 'install', state: s.state },
      s.binding,
    );
    expect(location.searchParams.get('error')).toBe('installation_not_accessible');
    expect(location.searchParams.get('cause')).toBeTruthy();
    expect(location.searchParams.get('fix')).toBeTruthy();
    const { rows } = await owner.query('SELECT 1 FROM git_installations WHERE external_id = $1', [
      String(someoneElses.id),
    ]);
    expect(rows).toHaveLength(0);
    const { rows: failed } = await owner.query(
      `SELECT metadata FROM audit_events WHERE tenant_id = $1 AND action = 'git_installation.connect_failed'
       AND metadata->>'installationId' = $2`,
      [tenantA, String(someoneElses.id)],
    );
    expect(failed[0]?.metadata).toMatchObject({ reason: 'installation_not_accessible' });
  });

  it('refuses a callback from another browser, and uses each state once', async () => {
    const installation = newInstallation();
    const s = await start(users.admin);
    const wrong = await callback(
      {
        code: githubUser('octocat', installation),
        installation_id: String(installation.id),
        state: s.state,
      },
      'not-the-binding',
    );
    expect(wrong.searchParams.get('error')).toBe('git_install_flow_invalid');

    // The failed attempt consumed the flow: replaying it with the right cookie fails too.
    const replay = await callback(
      { code: githubUser('octocat'), installation_id: String(installation.id), state: s.state },
      s.binding,
    );
    expect(replay.searchParams.get('error')).toBe('git_install_flow_invalid');
  });

  it('says what to change when GitHub did not ask for user authorization', async () => {
    const installation = newInstallation();
    const s = await start(users.admin);
    const location = await callback(
      { installation_id: String(installation.id), setup_action: 'install', state: s.state },
      s.binding,
    );
    expect(location.searchParams.get('error')).toBe('github_authorization_missing');
    expect(location.searchParams.get('fix')).toContain('Request user authorization');
  });

  it('refuses an installation another workspace already has', async () => {
    const installation = newInstallation();
    const { id } = await install(users.adminB, installation, 'b-admin');
    expect(id).toBeTruthy();
    const second = await install(users.admin, installation, 'a-admin');
    expect(second.location.searchParams.get('error')).toBe('installation_in_use');
  });

  it('installing again updates the same installation', async () => {
    const installation = newInstallation();
    const first = await install(users.admin, installation);
    const again = await install(
      users.admin,
      { ...installation, repository_selection: 'all' },
      'octocat2',
    );
    expect(again.id).toBe(first.id);
    const got = await call(users.admin, 'GET', `/v1/git-installations/${first.id}`);
    expect(got.body).toMatchObject({
      repositorySelection: 'all',
      warning: expect.objectContaining({ code: 'all_repositories' }),
    });
    expect((await auditActions(tenantA, first.id)).map((e) => e.action)).toEqual([
      'git_installation.connected',
      'git_installation.reconnected',
    ]);
  });

  describe('webhooks', () => {
    it('disables a repository removed from the installation on GitHub (acceptance)', async () => {
      const installation = newInstallation();
      const { id } = await install(users.admin, installation);
      const login = installation.account.login;
      await addRepos(tenantA, id, [`${login}/keep`, `${login}/drop`]);
      const dropRow = (await repos(users.admin, `?gitInstallationId=${id}`)).find(
        (r) => r.fullName === `${login}/drop`,
      );
      if (!dropRow) throw new Error('drop not listed');
      queue.jobs.length = 0;

      const res = await webhook('installation_repositories', {
        action: 'removed',
        installation: { id: installation.id },
        repository_selection: 'selected',
        repositories_added: [],
        repositories_removed: [
          { id: Number(dropRow.repositoryId), full_name: `${login}/drop`, private: true },
        ],
        sender: { login: 'octocat' },
      });
      expect(res).toEqual({ status: 202, body: { result: 'applied' } });

      const selectable = await repos(users.developer, `?selectable=true&gitInstallationId=${id}`);
      expect(selectable.map((r) => r.fullName)).toEqual([`${login}/keep`]);
      const disabled = await repos(users.developer, `?status=disabled&gitInstallationId=${id}`);
      expect(disabled[0]).toMatchObject({
        fullName: `${login}/drop`,
        selectable: false,
        disabledReason: 'removed_from_installation',
        disabledReasonText: 'The repository was removed from the GitHub App installation.',
      });
      expect(queue.jobs).toEqual([
        expect.objectContaining({ gitInstallationId: id, requestedBy: null }),
      ]);
      const events = await auditActions(tenantA, id);
      expect(events.at(-1)).toMatchObject({
        action: 'repo_connection.disabled',
        metadata: expect.objectContaining({
          githubSender: 'octocat',
          repositories: [{ id: dropRow.repositoryId, fullName: `${login}/drop` }],
        }),
      });
    });

    it('adds repositories added on GitHub, selectable at once', async () => {
      const installation = newInstallation();
      const { id } = await install(users.admin, installation);
      const login = installation.account.login;
      const res = await webhook('installation_repositories', {
        action: 'added',
        installation: { id: installation.id },
        repository_selection: 'selected',
        repositories_added: [{ id: 4242, full_name: `${login}/new`, private: false }],
        repositories_removed: [],
      });
      expect(res.body.result).toBe('applied');
      const listed = await repos(users.admin, `?selectable=true&gitInstallationId=${id}`);
      expect(listed).toEqual([
        expect.objectContaining({ fullName: `${login}/new`, private: false, defaultBranch: null }),
      ]);
    });

    it('marks an uninstalled app removed and disables its repositories; suspension hides them', async () => {
      const installation = newInstallation();
      const { id } = await install(users.admin, installation);
      await addRepos(tenantA, id, [`${installation.account.login}/one`]);

      await webhook('installation', { action: 'suspend', installation: { id: installation.id } });
      expect((await call(users.admin, 'GET', `/v1/git-installations/${id}`)).body.status).toBe(
        'suspended',
      );
      expect(await repos(users.admin, `?selectable=true&gitInstallationId=${id}`)).toEqual([]);

      await webhook('installation', { action: 'unsuspend', installation: { id: installation.id } });
      expect(await repos(users.admin, `?selectable=true&gitInstallationId=${id}`)).toHaveLength(1);

      await webhook('installation', { action: 'deleted', installation: { id: installation.id } });
      expect((await call(users.admin, 'GET', `/v1/git-installations/${id}`)).body.status).toBe(
        'removed',
      );
      const all = await repos(users.admin, `?gitInstallationId=${id}`);
      expect(all.map((r) => [r.status, r.disabledReason])).toEqual([
        ['disabled', 'installation_removed'],
      ]);
      expect((await auditActions(tenantA, id)).map((e) => e.action)).toEqual([
        'git_installation.connected',
        'git_installation.suspended',
        'git_installation.unsuspended',
        'git_installation.removed',
      ]);

      // Removed is final: a late delivery changes nothing, and Sync is refused.
      await webhook('installation_repositories', {
        action: 'added',
        installation: { id: installation.id },
        repositories_added: [{ id: 99, full_name: `${installation.account.login}/late` }],
      });
      expect(await repos(users.admin, `?selectable=true&gitInstallationId=${id}`)).toEqual([]);
      const sync = await call(users.admin, 'POST', `/v1/git-installations/${id}/sync`);
      expect(sync.status).toBe(409);
    });

    it('reads form-encoded deliveries too', async () => {
      const installation = newInstallation();
      const { id } = await install(users.admin, installation);
      const body = new URLSearchParams({
        payload: JSON.stringify({
          action: 'added',
          installation: { id: installation.id },
          repositories_added: [{ id: 777, full_name: `${installation.account.login}/form` }],
          repositories_removed: [],
        }),
      }).toString();
      const res = await app.inject({
        method: 'POST',
        url: '/v1/webhooks/github',
        headers: {
          'content-type': 'application/x-www-form-urlencoded',
          'x-github-event': 'installation_repositories',
          'x-hub-signature-256': `sha256=${createHmac('sha256', WEBHOOK_SECRET).update(body).digest('hex')}`,
        },
        payload: body,
      });
      expect(res.json()).toEqual({ result: 'applied' });
      expect((await repos(users.admin, `?gitInstallationId=${id}`)).map((r) => r.fullName)).toEqual(
        [`${installation.account.login}/form`],
      );
    });

    it('refuses deliveries with a wrong signature', async () => {
      const res = await webhook('ping', { zen: 'hi' }, 'wrong-secret');
      expect(res.status).toBe(401);
      expect(res.body).toMatchObject({ error: { code: 'webhook_signature_invalid' } });
    });

    it('answers pings and ignores installations no workspace has', async () => {
      expect((await webhook('ping', { zen: 'hi' })).body.result).toBe('pong');
      const res = await webhook('installation', {
        action: 'created',
        installation: { id: randomInt(1, 2 ** 40) },
      });
      expect(res.body.result).toBe('ignored');
      expect((await webhook('push', { ref: 'refs/heads/main' })).body.result).toBe('ignored');
    });
  });

  it('queues a sync on request', async () => {
    const { id } = await install(users.admin, newInstallation());
    queue.jobs.length = 0;
    const res = await call(users.admin, 'POST', `/v1/git-installations/${id}/sync`);
    expect(res.status).toBe(202);
    expect(res.body).toMatchObject({ sync: 'queued', installation: { id } });
    expect(queue.jobs).toHaveLength(1);
    expect((await call(users.developer, 'POST', `/v1/git-installations/${id}/sync`)).status).toBe(
      403,
    );
  });

  it('never writes a GitHub token to the database (acceptance)', async () => {
    await install(users.admin, newInstallation());
    const { rows } = await owner.query<{ dump: string }>(
      `SELECT concat_ws(' ',
         (SELECT string_agg(row_to_json(i)::text, ' ') FROM git_installations i WHERE tenant_id = $1),
         (SELECT string_agg(row_to_json(r)::text, ' ') FROM repo_connections r WHERE tenant_id = $1),
         (SELECT string_agg(row_to_json(f)::text, ' ') FROM git_install_flows f WHERE tenant_id = $1),
         (SELECT string_agg(row_to_json(a)::text, ' ') FROM audit_events a WHERE tenant_id = $1)
       ) AS dump`,
      [tenantA],
    );
    const dump = rows[0]?.dump ?? '';
    expect(dump).toContain('git_installation.connected');
    expect(dump).not.toMatch(/gh[usr]_[A-Za-z0-9]{20,}/);
    for (const token of gh.revoked) expect(dump).not.toContain(token);
  });

  describe('from the New project wizard', () => {
    async function wizard(as = users.admin): Promise<string> {
      const res = await call(as, 'POST', '/v1/project-drafts', {});
      expect(res.status).toBe(201);
      return String(res.body.id);
    }

    it('returns to the wizard and selects the repository once the sync has listed it (acceptance)', async () => {
      const draftId = await wizard();
      const installation = newInstallation();
      const s = await start(users.admin, { projectDraftId: draftId });
      const location = await callback(
        {
          code: githubUser('octocat', installation),
          installation_id: String(installation.id),
          setup_action: 'install',
          state: s.state,
        },
        s.binding,
      );
      expect(location.pathname).toBe(`/projects/new/${draftId}`);
      const id = location.searchParams.get('gitInstallationId') ?? '';
      const waiting = await call(users.admin, 'GET', `/v1/project-drafts/${draftId}`);
      expect(waiting.body).toMatchObject({
        awaitingInstallation: { id, accountLogin: installation.account.login, synced: false },
        values: { repoConnectionId: null },
        lastError: null,
      });

      // The worker's sync lists the one repository chosen on GitHub.
      await addRepos(tenantA, id, [`${installation.account.login}/force-app`]);
      await owner.query(
        `UPDATE git_installations SET last_synced_at = now() + interval '1 second' WHERE id = $1`,
        [id],
      );
      const [repo] = await repos(users.admin, `?gitInstallationId=${id}`);
      const picked = await call(users.admin, 'GET', `/v1/project-drafts/${draftId}`);
      expect(picked.body).toMatchObject({
        awaitingInstallation: null,
        values: { repoConnectionId: repo?.id },
      });
    });

    it('shows why the installation failed when the user is back in the wizard (acceptance)', async () => {
      const draftId = await wizard();
      const installation = newInstallation();
      const s = await start(users.admin, { projectDraftId: draftId });
      const location = await callback(
        { installation_id: String(installation.id), setup_action: 'install', state: s.state },
        s.binding,
      );
      expect(location.pathname).toBe(`/projects/new/${draftId}`);
      expect(location.searchParams.get('error')).toBe('github_authorization_missing');
      const back = await call(users.admin, 'GET', `/v1/project-drafts/${draftId}`);
      expect(back.body.lastError).toMatchObject({
        code: 'github_authorization_missing',
        fix: expect.stringContaining('Request user authorization'),
      });
    });

    it('refuses a wizard that is not the user’s own', async () => {
      const others = await wizard(users.adminB);
      const res = await call(users.admin, 'POST', '/v1/git-installations/github/start', {
        projectDraftId: others,
      });
      expect(res.status).toBe(404);
    });
  });
});
