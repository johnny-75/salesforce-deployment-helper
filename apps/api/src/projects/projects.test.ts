import 'reflect-metadata';
import { randomBytes, randomInt, randomUUID } from 'node:crypto';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../app.factory.js';
import { DEV_USER_HEADER } from '../auth/authenticator.js';

const appUrl = process.env.DATABASE_URL;
const ownerUrl = process.env.MIGRATE_DATABASE_URL;
if (process.env.CI && (!appUrl || !ownerUrl)) {
  throw new Error('CI must run the database tests: set DATABASE_URL and MIGRATE_DATABASE_URL.');
}

function sfId(prefix: string): string {
  return (prefix + randomBytes(12).toString('hex')).slice(0, 18);
}

type Body = Record<string, unknown>;

describe.skipIf(!appUrl || !ownerUrl)('Projects and the New project wizard', () => {
  const tenantA = randomUUID();
  const tenantB = randomUUID();
  const users = {
    admin: randomUUID(),
    release_manager: randomUUID(),
    release_manager2: randomUUID(),
    developer: randomUUID(),
    viewer: randomUUID(),
    disabledAdmin: randomUUID(),
    adminB: randomUUID(),
  };
  let owner: pg.Client;
  let app: NestFastifyApplication;
  let installationA: string;

  async function call(
    as: string,
    method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
    url: string,
    payload?: object,
  ) {
    const res = await app.inject({
      method,
      url,
      headers: { [DEV_USER_HEADER]: as },
      ...(payload && { payload }),
    });
    return { status: res.statusCode, body: (res.body ? res.json() : {}) as Body };
  }

  /** An org as the OAuth callback and the worker's check leave it. */
  async function org(
    options: {
      tenantId?: string;
      type?: 'production' | 'sandbox';
      status?: 'checking' | 'connected' | 'error';
      name?: string;
      maxApiVersion?: string | null;
    } = {},
  ): Promise<string> {
    const tenantId = options.tenantId ?? tenantA;
    const secretId = randomUUID();
    await owner.query(
      `INSERT INTO vault_secrets (id, tenant_id, purpose, ciphertext, updated_at)
       VALUES ($1, $2, 'salesforce.refresh_token', 'not-a-real-envelope', now())`,
      [secretId, tenantId],
    );
    const id = randomUUID();
    const lastError =
      options.status === 'error'
        ? JSON.stringify({
            code: 'token_revoked',
            cause: 'The refresh token was revoked in Salesforce.',
            fix: 'Connect the org again.',
          })
        : null;
    await owner.query(
      `INSERT INTO org_connections (id, tenant_id, sf_org_id, org_type, login_url, instance_url, org_name,
         sf_user_id, username, refresh_token_secret_id, status, last_error, max_api_version, updated_at)
       VALUES ($1, $2, $3, $4, 'https://login.salesforce.com', 'https://acme.my.salesforce.com', $5,
         $6, 'deploy@acme.com', $7, $8, $9, $10, now())`,
      [
        id,
        tenantId,
        sfId('00D'),
        options.type ?? 'production',
        options.name ?? `Org ${id.slice(0, 6)}`,
        sfId('005'),
        secretId,
        options.status ?? 'connected',
        lastError,
        options.maxApiVersion === undefined ? '64.0' : options.maxApiVersion,
      ],
    );
    return id;
  }

  async function installation(tenantId = tenantA, lastSynced = true): Promise<string> {
    const id = randomUUID();
    await owner.query(
      `INSERT INTO git_installations (id, tenant_id, external_id, account_login, account_type,
         repository_selection, last_synced_at, updated_at)
       VALUES ($1, $2, $3, $4, 'Organization', 'selected', $5, now())`,
      [
        id,
        tenantId,
        String(randomInt(1, 2 ** 40)),
        `acme-${id.slice(0, 6)}`,
        lastSynced ? new Date(Date.now() + 1000) : null,
      ],
    );
    return id;
  }

  async function repo(installationId: string, fullName: string, tenantId = tenantA) {
    const id = randomUUID();
    await owner.query(
      `INSERT INTO repo_connections (id, tenant_id, installation_id, external_id, full_name, default_branch, updated_at)
       VALUES ($1, $2, $3, $4, $5, 'main', now())`,
      [id, tenantId, installationId, String(randomInt(1, 2 ** 40)), fullName],
    );
    return id;
  }

  async function draft(as = users.release_manager, body: object = {}) {
    const res = await call(as, 'POST', '/v1/project-drafts', body);
    expect(res.status).toBe(201);
    return res.body;
  }

  async function patchDraft(id: string, body: object, as = users.release_manager) {
    return call(as, 'PATCH', `/v1/project-drafts/${id}`, body);
  }

  /** Creates a project through the wizard and returns it. */
  async function project(settings: {
    name?: string;
    repoConnectionId?: string;
    prodOrgConnectionId: string;
    validationOrgConnectionIds: string[];
    apiVersion?: string | null;
  }) {
    const d = await draft();
    const repoConnectionId =
      settings.repoConnectionId ?? (await repo(installationA, `acme/app-${randomUUID()}`));
    const saved = await patchDraft(String(d.id), {
      name: settings.name ?? `Project ${randomUUID().slice(0, 8)}`,
      repoConnectionId,
      prodOrgConnectionId: settings.prodOrgConnectionId,
      validationOrgConnectionIds: settings.validationOrgConnectionIds,
      ...(settings.apiVersion !== undefined && { apiVersion: settings.apiVersion }),
    });
    expect(saved.status).toBe(200);
    const done = await call(users.release_manager, 'POST', `/v1/project-drafts/${d.id}/finish`);
    expect(done.status).toBe(201);
    return done.body;
  }

  async function audit(targetId: string) {
    const { rows } = await owner.query<{
      action: string;
      actor_id: string;
      before: Body | null;
      after: Body | null;
    }>(
      `SELECT action, actor_id, before, after FROM audit_events WHERE target_id = $1 ORDER BY occurred_at, id`,
      [targetId],
    );
    return rows;
  }

  beforeAll(async () => {
    owner = new pg.Client({ connectionString: ownerUrl });
    await owner.connect();
    for (const t of [tenantA, tenantB]) {
      await owner.query(
        `INSERT INTO tenants (id, slug, name, updated_at) VALUES ($1::uuid, $1::text, $1::text, now())`,
        [t],
      );
    }
    for (const [key, id] of Object.entries(users)) {
      const role =
        key.startsWith('admin') || key === 'disabledAdmin' ? 'admin' : key.replace(/2$/, '');
      await owner.query(
        `INSERT INTO users (id, tenant_id, email, name, role, status, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, now())`,
        [
          id,
          key === 'adminB' ? tenantB : tenantA,
          `${key.toLowerCase()}-${id.slice(0, 8)}@projects.test`,
          key === 'admin' ? 'Ada Admin' : null,
          role,
          key === 'disabledAdmin' ? 'disabled' : 'active',
        ],
      );
    }
    installationA = await installation();
    app = await createApp();
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
  });

  afterAll(async () => {
    await app?.close();
    if (owner) {
      for (const table of [
        'project_validation_orgs',
        'projects',
        'project_drafts',
        'repo_connections',
        'git_installations',
        'org_connections',
        'vault_secrets',
      ]) {
        await owner.query(`DELETE FROM ${table} WHERE tenant_id IN ($1, $2)`, [tenantA, tenantB]);
      }
      await owner.query('DELETE FROM users WHERE tenant_id IN ($1, $2)', [tenantA, tenantB]);
      await owner.end();
    }
  });

  it('lets admins and release managers run the wizard; everyone signed in reads projects', async () => {
    for (const role of ['developer', 'viewer'] as const) {
      expect((await call(users[role], 'POST', '/v1/project-drafts', {})).status).toBe(403);
    }
    expect((await call(users.admin, 'POST', '/v1/project-drafts', {})).status).toBe(201);
    expect((await call(users.viewer, 'GET', '/v1/projects')).status).toBe(200);
  });

  it('creates a project from orgs and a repository picked from lists, and audits it (acceptance)', async () => {
    const prod = await org({ name: 'Acme Prod', maxApiVersion: '64.0' });
    const uat = await org({ type: 'sandbox', name: 'Acme UAT' });
    const qa = await org({ type: 'sandbox', name: 'Acme QA' });
    const repoId = await repo(installationA, 'acme/force-app');

    const d = await draft(users.release_manager, { name: 'Sales Cloud' });
    expect(d).toMatchObject({
      step: 'name',
      values: {
        name: 'Sales Cloud',
        repoConnectionId: null,
        releaseBranchPattern: 'release/*',
        prodOrgConnectionId: null,
        validationOrgConnectionIds: [],
        apiVersion: null,
        mode: 'both',
        policy: { defaultTestLevel: 'RunLocalTests', overrideRoles: ['admin', 'release_manager'] },
      },
      problems: [],
      lastError: null,
    });
    const id = String(d.id);

    // The pickers' lists: connected orgs and selectable repositories.
    const orgs = await call(users.release_manager, 'GET', '/v1/org-connections');
    expect((orgs.body.connections as Body[]).map((o) => o.id)).toEqual(
      expect.arrayContaining([prod, uat, qa]),
    );
    const repos = await call(users.release_manager, 'GET', '/v1/repo-connections?selectable=true');
    expect((repos.body.repositories as Body[]).map((r) => r.id)).toContain(repoId);

    expect((await patchDraft(id, { step: 'repository', repoConnectionId: repoId })).status).toBe(
      200,
    );
    expect(
      (await patchDraft(id, { step: 'production_org', prodOrgConnectionId: prod })).status,
    ).toBe(200);
    const atSettings = await patchDraft(id, {
      step: 'settings',
      validationOrgConnectionIds: [uat, qa],
    });
    expect(atSettings.status).toBe(200);
    expect(atSettings.body).toMatchObject({ defaultApiVersion: '64.0', sharedOrgs: [] });
    const settings = await patchDraft(id, {
      releaseBranchPattern: 'release/*',
      apiVersion: '63.0',
      mode: 'self_deploy',
      policy: { defaultTestLevel: 'RunSpecifiedTests', overrideRoles: ['admin'] },
    });
    expect(settings.status).toBe(200);
    expect(settings.body.problems).toEqual([]);

    // Nothing exists as a project until the wizard is finished.
    const before = await call(users.viewer, 'GET', '/v1/projects');
    expect((before.body.projects as Body[]).some((p) => p.name === 'Sales Cloud')).toBe(false);

    const done = await call(users.release_manager, 'POST', `/v1/project-drafts/${id}/finish`);
    expect(done.status).toBe(201);
    expect(done.body).toMatchObject({
      name: 'Sales Cloud',
      repository: { id: repoId, fullName: 'acme/force-app', selectable: true },
      releaseBranchPattern: 'release/*',
      prodOrg: { id: prod, orgName: 'Acme Prod', orgType: 'production', maxApiVersion: '64.0' },
      validationOrgs: [
        { id: uat, orgType: 'sandbox' },
        { id: qa, orgType: 'sandbox' },
      ],
      apiVersion: '63.0',
      effectiveApiVersion: '63.0',
      mode: 'self_deploy',
      policy: { version: 1, defaultTestLevel: 'RunSpecifiedTests', overrideRoles: ['admin'] },
      sharedOrgs: [],
      createdById: users.release_manager,
    });
    const projectId = String(done.body.id);
    expect(await audit(projectId)).toEqual([
      expect.objectContaining({
        action: 'project.created',
        actor_id: users.release_manager,
        after: expect.objectContaining({
          name: 'Sales Cloud',
          prodOrgConnectionId: prod,
          validationOrgConnectionIds: [uat, qa],
          policy: { version: 1, defaultTestLevel: 'RunSpecifiedTests', overrideRoles: ['admin'] },
        }),
      }),
    ]);
    // The draft is gone once used.
    expect((await call(users.release_manager, 'GET', `/v1/project-drafts/${id}`)).status).toBe(404);
    expect(
      (await call(users.release_manager, 'POST', `/v1/project-drafts/${id}/finish`)).status,
    ).toBe(404);
  });

  it('lists the workspace admins when the user cannot connect orgs or repositories (acceptance)', async () => {
    const asManager = await draft(users.release_manager);
    expect(asManager.connections).toEqual({
      canManage: false,
      admins: [
        {
          id: users.admin,
          name: 'Ada Admin',
          email: expect.stringMatching(/^admin-.*@projects\.test$/),
        },
      ],
    });
    const asAdmin = await draft(users.admin);
    expect(asAdmin.connections).toEqual({ canManage: true, admins: [] });
    // And the connect buttons themselves are refused.
    const start = await call(users.release_manager, 'POST', '/v1/org-connections/oauth/start', {
      orgType: 'production',
      projectDraftId: asManager.id,
    });
    expect(start.status).toBe(403);
  });

  it('keeps a wizard for its owner for 24 hours, and creates nothing until it is finished (acceptance)', async () => {
    const prod = await org();
    const d = await draft(users.release_manager, { name: 'Kept' });
    const id = String(d.id);
    await patchDraft(id, { step: 'validation_orgs', prodOrgConnectionId: prod });

    // Coming back: same step, same values; the 24 hours start again from the last change.
    const back = await call(users.release_manager, 'GET', `/v1/project-drafts/${id}`);
    expect(back.body).toMatchObject({
      step: 'validation_orgs',
      values: { name: 'Kept', prodOrgConnectionId: prod },
    });
    const expires = Date.parse(String(back.body.expiresAt));
    expect(expires - Date.now()).toBeGreaterThan(23.9 * 3600_000);
    const listed = await call(users.release_manager, 'GET', '/v1/project-drafts');
    expect((listed.body.drafts as Body[]).map((x) => x.id)).toContain(id);

    // Only its owner can see or change it.
    for (const other of [users.release_manager2, users.admin]) {
      expect((await call(other, 'GET', `/v1/project-drafts/${id}`)).status).toBe(404);
      expect((await patchDraft(id, { name: 'Taken over' }, other)).status).toBe(404);
      expect((await call(other, 'POST', `/v1/project-drafts/${id}/finish`)).status).toBe(404);
    }
    expect((await call(users.adminB, 'GET', `/v1/project-drafts/${id}`)).status).toBe(404);

    // After 24 hours it is gone.
    await owner.query(
      `UPDATE project_drafts SET expires_at = now() - interval '1 second' WHERE id = $1`,
      [id],
    );
    const expired = await call(users.release_manager, 'GET', `/v1/project-drafts/${id}`);
    expect(expired.status).toBe(404);
    expect(expired.body.error).toMatchObject({
      code: 'project_draft_not_found',
      fix: expect.stringContaining('New project'),
    });
    const projects = await call(users.viewer, 'GET', '/v1/projects');
    expect((projects.body.projects as Body[]).some((p) => p.name === 'Kept')).toBe(false);
  });

  it('cancels a wizard', async () => {
    const d = await draft();
    expect((await call(users.release_manager, 'DELETE', `/v1/project-drafts/${d.id}`)).status).toBe(
      204,
    );
    expect((await call(users.release_manager, 'GET', `/v1/project-drafts/${d.id}`)).status).toBe(
      404,
    );
  });

  it('refuses a sandbox as the production org, and a production org as one of its sandboxes (acceptance)', async () => {
    const sandbox = await org({ type: 'sandbox', name: 'Acme Dev' });
    const prod = await org({ name: 'Acme Prod 2' });
    const d = await draft();
    const id = String(d.id);

    const asProd = await patchDraft(id, { prodOrgConnectionId: sandbox });
    expect(asProd.status).toBe(400);
    expect(asProd.body.error).toMatchObject({
      code: 'org_not_production',
      cause: "Acme Dev is a sandbox. A project's production org must be a production org.",
      fix: expect.stringContaining('Pick a production org'),
    });

    const asValidation = await patchDraft(id, { validationOrgConnectionIds: [prod] });
    expect(asValidation.status).toBe(400);
    expect(asValidation.body.error).toMatchObject({
      code: 'org_not_sandbox',
      cause: expect.stringContaining('Acme Prod 2 is a production org'),
    });

    // The same org can't be both.
    await patchDraft(id, { prodOrgConnectionId: prod });
    const twice = await patchDraft(id, { validationOrgConnectionIds: [prod] });
    expect(twice.body.error).toMatchObject({ code: 'org_used_twice' });

    // An org the check later finds to be a sandbox (connected as "production") is refused on finish.
    const misjudged = await org({ type: 'production', status: 'checking', name: 'Acme Partial' });
    const later = await draft();
    const laterId = String(later.id);
    expect(
      (
        await patchDraft(laterId, {
          name: `Misjudged ${randomUUID().slice(0, 6)}`,
          repoConnectionId: await repo(installationA, `acme/misjudged-${randomUUID()}`),
          prodOrgConnectionId: misjudged,
          validationOrgConnectionIds: [sandbox],
        })
      ).status,
    ).toBe(200);
    const early = await call(users.release_manager, 'POST', `/v1/project-drafts/${laterId}/finish`);
    expect(early.status).toBe(400);
    expect(early.body.error).toMatchObject({
      code: 'org_checking',
      fix: expect.stringContaining('Wait'),
    });
    await owner.query(
      `UPDATE org_connections SET status = 'connected', org_type = 'sandbox' WHERE id = $1`,
      [misjudged],
    );
    const shown = await call(users.release_manager, 'GET', `/v1/project-drafts/${laterId}`);
    expect(shown.body.problems).toEqual([
      expect.objectContaining({ field: 'prodOrgConnectionId', code: 'org_not_production' }),
    ]);
    const refused = await call(
      users.release_manager,
      'POST',
      `/v1/project-drafts/${laterId}/finish`,
    );
    expect(refused.status).toBe(400);
    expect(refused.body.error).toMatchObject({ code: 'org_not_production' });
  });

  it('refuses orgs whose connection is broken, with its cause and fix', async () => {
    const broken = await org({ status: 'error', name: 'Acme Broken' });
    const sandbox = await org({ type: 'sandbox' });
    const d = await draft();
    await patchDraft(String(d.id), {
      name: `Broken ${randomUUID().slice(0, 6)}`,
      repoConnectionId: await repo(installationA, `acme/broken-${randomUUID()}`),
      prodOrgConnectionId: broken,
      validationOrgConnectionIds: [sandbox],
    });
    const done = await call(users.release_manager, 'POST', `/v1/project-drafts/${d.id}/finish`);
    expect(done.status).toBe(400);
    expect(done.body.error).toMatchObject({
      code: 'org_connection_error',
      cause: "Acme Broken can't be used right now: The refresh token was revoked in Salesforce.",
      fix: 'Connect the org again.',
    });
  });

  it('says which projects share a production org (acceptance)', async () => {
    const prod = await org({ name: 'Shared Prod' });
    const sandbox = await org({ type: 'sandbox', name: 'Shared UAT' });
    const first = await project({
      name: 'Service Cloud',
      prodOrgConnectionId: prod,
      validationOrgConnectionIds: [sandbox],
    });

    const d = await draft();
    const picked = await patchDraft(String(d.id), { prodOrgConnectionId: prod });
    expect(picked.status).toBe(200);
    expect(picked.body.sharedOrgs).toEqual([
      {
        orgConnectionId: prod,
        orgName: 'Shared Prod',
        projects: [{ id: first.id, name: 'Service Cloud' }],
        message:
          'Shared Prod is also used by "Service Cloud". Only one deploy or validation runs in an org at a time, so their deploys and validations queue behind each other.',
      },
    ]);
    // The first project now sees the second, once it exists.
    const second = await project({
      name: 'Field Service',
      prodOrgConnectionId: prod,
      validationOrgConnectionIds: [sandbox],
    });
    const shown = await call(users.viewer, 'GET', `/v1/projects/${first.id}`);
    expect(shown.body.sharedOrgs).toEqual([
      expect.objectContaining({
        orgConnectionId: prod,
        projects: [{ id: second.id, name: 'Field Service' }],
      }),
      expect.objectContaining({
        orgConnectionId: sandbox,
        projects: [{ id: second.id, name: 'Field Service' }],
      }),
    ]);
  });

  it('shows developers a project read-only (acceptance)', async () => {
    const p = await project({
      prodOrgConnectionId: await org(),
      validationOrgConnectionIds: [await org({ type: 'sandbox' })],
    });
    const read = await call(users.developer, 'GET', `/v1/projects/${p.id}`);
    expect(read.status).toBe(200);
    expect(read.body.name).toBe(p.name);
    const write = await call(users.developer, 'PATCH', `/v1/projects/${p.id}`, { mode: 'ci_gate' });
    expect(write.status).toBe(403);
    expect((await call(users.adminB, 'GET', `/v1/projects/${p.id}`)).status).toBe(404);
  });

  it('refuses an API version above what the production org supports (acceptance)', async () => {
    const prod = await org({ name: 'Versioned Prod', maxApiVersion: '62.0' });
    const sandbox = await org({ type: 'sandbox' });
    const d = await draft();
    const tooNew = await patchDraft(String(d.id), {
      prodOrgConnectionId: prod,
      apiVersion: '63.0',
    });
    expect(tooNew.status).toBe(400);
    expect(tooNew.body.error).toMatchObject({
      code: 'api_version_unsupported',
      cause: 'API version 63.0 is above what Versioned Prod supports (62.0).',
      fix: expect.stringContaining('62.0 or lower'),
    });

    // Left empty: the newest the org supports.
    const p = await project({ prodOrgConnectionId: prod, validationOrgConnectionIds: [sandbox] });
    expect(p).toMatchObject({ apiVersion: null, effectiveApiVersion: '62.0' });
    const save = await call(users.release_manager, 'PATCH', `/v1/projects/${p.id}`, {
      apiVersion: '66.0',
    });
    expect(save.status).toBe(400);
    expect(save.body.error).toMatchObject({ code: 'api_version_unsupported' });
    const ok = await call(users.release_manager, 'PATCH', `/v1/projects/${p.id}`, {
      apiVersion: '61.0',
    });
    expect(ok.status).toBe(200);
    expect(ok.body).toMatchObject({ apiVersion: '61.0', effectiveApiVersion: '61.0' });

    // An org whose versions aren't known yet can't confirm a chosen version.
    const unknown = await org({ maxApiVersion: null, name: 'Unread Prod' });
    const d2 = await draft();
    await patchDraft(String(d2.id), {
      name: `Unknown ${randomUUID().slice(0, 6)}`,
      repoConnectionId: await repo(installationA, `acme/unknown-${randomUUID()}`),
      prodOrgConnectionId: unknown,
      validationOrgConnectionIds: [sandbox],
      apiVersion: '60.0',
    });
    const done = await call(users.release_manager, 'POST', `/v1/project-drafts/${d2.id}/finish`);
    expect(done.body.error).toMatchObject({ code: 'api_version_unknown' });
  });

  it('refuses a name already in use, whatever the case', async () => {
    const p = await project({
      name: `Unique ${randomUUID().slice(0, 6)}`,
      prodOrgConnectionId: await org(),
      validationOrgConnectionIds: [await org({ type: 'sandbox' })],
    });
    const d = await draft();
    const clash = await patchDraft(String(d.id), { name: String(p.name).toUpperCase() });
    expect(clash.status).toBe(409);
    expect(clash.body.error).toMatchObject({ code: 'name_taken', fix: 'Choose another name.' });
  });

  it('checks the release branch pattern, the policy and the repository', async () => {
    const d = await draft();
    const id = String(d.id);
    const bad = await patchDraft(id, { releaseBranchPattern: 'release/../main' });
    expect(bad.body.error).toMatchObject({ code: 'branch_pattern_invalid' });
    expect((await patchDraft(id, { releaseBranchPattern: 'release/*' })).status).toBe(200);
    const policy = await patchDraft(id, {
      policy: { defaultTestLevel: 'NoTestRun', overrideRoles: [] },
    });
    expect(policy.status).toBe(400);
    expect((await patchDraft(id, { step: 'publish' })).status).toBe(400);

    const gone = await installation();
    const removed = await repo(gone, 'acme/removed');
    await owner.query(
      `UPDATE repo_connections SET status = 'disabled', disabled_reason = 'removed_from_installation', disabled_at = now() WHERE id = $1`,
      [removed],
    );
    const unavailable = await patchDraft(id, { repoConnectionId: removed });
    expect(unavailable.body.error).toMatchObject({
      code: 'repository_unavailable',
      cause: 'The GitHub App can no longer read acme/removed.',
    });
    // Another workspace's repository does not exist here.
    const other = await repo(await installation(tenantB), 'other/repo', tenantB);
    expect((await patchDraft(id, { repoConnectionId: other })).body.error).toMatchObject({
      code: 'repository_not_found',
    });
  });

  it('saves changed settings and audits only what changed', async () => {
    const prod = await org();
    const uat = await org({ type: 'sandbox' });
    const qa = await org({ type: 'sandbox' });
    const p = await project({ prodOrgConnectionId: prod, validationOrgConnectionIds: [uat] });
    const res = await call(users.admin, 'PATCH', `/v1/projects/${p.id}`, {
      validationOrgConnectionIds: [qa, uat],
      mode: 'ci_gate',
    });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      mode: 'ci_gate',
      validationOrgs: [{ id: qa }, { id: uat }],
    });
    const events = await audit(String(p.id));
    expect(events.map((e) => e.action)).toEqual(['project.created', 'project.updated']);
    expect(events[1]).toMatchObject({
      actor_id: users.admin,
      before: { mode: 'both', validationOrgConnectionIds: [uat] },
      after: { mode: 'ci_gate', validationOrgConnectionIds: [qa, uat] },
    });
    // Saving the same values again changes nothing and writes nothing.
    await call(users.admin, 'PATCH', `/v1/projects/${p.id}`, { mode: 'ci_gate' });
    expect(await audit(String(p.id))).toHaveLength(2);
  });

  it('creates a project without sandboxes, and lets every sandbox be removed later', async () => {
    const prod = await org();
    const uat = await org({ type: 'sandbox' });
    // Releases are validated against production, so sandboxes are optional.
    const p = await project({ prodOrgConnectionId: prod, validationOrgConnectionIds: [] });
    expect(p).toMatchObject({ prodOrg: { id: prod }, validationOrgs: [] });

    const added = await call(users.admin, 'PATCH', `/v1/projects/${p.id}`, {
      validationOrgConnectionIds: [uat],
    });
    expect(added.body).toMatchObject({ validationOrgs: [{ id: uat }] });
    const removed = await call(users.admin, 'PATCH', `/v1/projects/${p.id}`, {
      validationOrgConnectionIds: [],
    });
    expect(removed.status).toBe(200);
    expect(removed.body).toMatchObject({ validationOrgs: [] });
  });

  it('picks the repository of a GitHub App installed from the wizard once it is synced', async () => {
    const pending = await installation(tenantA, false);
    const d = await draft();
    await owner.query(`UPDATE project_drafts SET awaiting_installation_id = $1 WHERE id = $2`, [
      pending,
      d.id,
    ]);
    const waiting = await call(users.release_manager, 'GET', `/v1/project-drafts/${d.id}`);
    expect(waiting.body).toMatchObject({
      awaitingInstallation: { id: pending, synced: false },
      values: { repoConnectionId: null },
    });
    // The worker's sync finds the one repository chosen on GitHub.
    const only = await repo(pending, 'acme/chosen');
    await owner.query(
      `UPDATE git_installations SET last_synced_at = now() + interval '1 second' WHERE id = $1`,
      [pending],
    );
    const picked = await call(users.release_manager, 'GET', `/v1/project-drafts/${d.id}`);
    expect(picked.body).toMatchObject({
      awaitingInstallation: null,
      values: { repoConnectionId: only },
    });
  });
});
