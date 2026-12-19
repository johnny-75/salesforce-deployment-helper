import 'reflect-metadata';
import { randomBytes, randomInt, randomUUID } from 'node:crypto';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../app.factory.js';
import { DEV_USER_HEADER } from '../auth/authenticator.js';
import { MANIFEST_QUEUE, type MemoryManifestQueue } from './manifest-queue.js';
import { type MemoryProdRetrievalQueue, PROD_RETRIEVAL_JOB_QUEUE } from './prod-retrieval-queue.js';

const appUrl = process.env.DATABASE_URL;
const ownerUrl = process.env.MIGRATE_DATABASE_URL;
if (process.env.CI && (!appUrl || !ownerUrl)) {
  throw new Error('CI must run the database tests: set DATABASE_URL and MIGRATE_DATABASE_URL.');
}

type Body = Record<string, unknown>;
const sha = () => randomBytes(20).toString('hex');
const sfId = (prefix: string) => (prefix + randomBytes(12).toString('hex')).slice(0, 18);

describe.skipIf(!appUrl || !ownerUrl)('Releases and their manifests', () => {
  const tenantA = randomUUID();
  const tenantB = randomUUID();
  const users = {
    admin: randomUUID(),
    developer: randomUUID(),
    viewer: randomUUID(),
    adminB: randomUUID(),
    /** Limited to selected projects: developer in the deployed project only. */
    limitedDev: randomUUID(),
    /** Limited to selected projects: viewer in the deployed project only. */
    limitedViewer: randomUUID(),
  };
  let owner: pg.Client;
  let app: NestFastifyApplication;
  let queue: MemoryManifestQueue;
  let retrievals: MemoryProdRetrievalQueue;
  let repoId: string;
  let firstProject: string;
  let deployedProject: string;
  let projectB: string;
  const lastDeployed = sha();

  async function call(as: string, method: 'GET' | 'POST', url: string, payload?: object) {
    const res = await app.inject({
      method,
      url,
      headers: { [DEV_USER_HEADER]: as },
      ...(payload && { payload }),
    });
    return { status: res.statusCode, body: (res.body ? res.json() : {}) as Body };
  }

  async function project(tenantId: string, options: { lastDeployed?: string } = {}) {
    const installationId = randomUUID();
    await owner.query(
      `INSERT INTO git_installations (id, tenant_id, external_id, account_login, account_type,
         repository_selection, updated_at)
       VALUES ($1, $2, $3, 'acme', 'Organization', 'selected', now())`,
      [installationId, tenantId, String(randomInt(1, 2 ** 40))],
    );
    const repo = randomUUID();
    await owner.query(
      `INSERT INTO repo_connections (id, tenant_id, installation_id, external_id, full_name,
         default_branch, updated_at)
       VALUES ($1, $2, $3, $4, 'acme/sfdx', 'main', now())`,
      [repo, tenantId, installationId, String(randomInt(1, 2 ** 40))],
    );
    const secretId = randomUUID();
    await owner.query(
      `INSERT INTO vault_secrets (id, tenant_id, purpose, ciphertext, updated_at)
       VALUES ($1, $2, 'salesforce.refresh_token', 'not-a-real-envelope', now())`,
      [secretId, tenantId],
    );
    const orgId = randomUUID();
    await owner.query(
      `INSERT INTO org_connections (id, tenant_id, sf_org_id, org_type, login_url, instance_url,
         org_name, sf_user_id, username, refresh_token_secret_id, status, updated_at)
       VALUES ($1, $2, $3, 'production', 'https://login.salesforce.com',
         'https://acme.my.salesforce.com', 'Acme', $4, 'int@acme.com', $5, 'connected', now())`,
      [orgId, tenantId, sfId('00D'), sfId('005'), secretId],
    );
    const id = randomUUID();
    await owner.query(
      `INSERT INTO projects (id, tenant_id, name, repo_connection_id, release_branch_pattern,
         prod_org_connection_id, mode, policy, last_deployed_commit_sha, updated_at)
       VALUES ($1, $2, $3, $4, 'release/*', $5, 'both',
         '{"version":1,"defaultTestLevel":"RunLocalTests","overrideRoles":["admin"]}', $6, now())`,
      [id, tenantId, `Project ${id.slice(0, 6)}`, repo, orgId, options.lastDeployed ?? null],
    );
    repoId = repo;
    return id;
  }

  /** Stands in for the worker: marks the build ready with these components. */
  async function built(releaseId: string, components: [string, string, string][]) {
    await owner.query(
      `UPDATE releases SET manifest_status = 'ready', head_sha = $2, component_count = $3,
         deleted_count = $4, manifest_built_at = now() WHERE id = $1`,
      [
        releaseId,
        sha(),
        components.length,
        components.filter(([, , change]) => change === 'deleted').length,
      ],
    );
    for (const [type, fullName, change] of components) {
      await owner.query(
        `INSERT INTO release_components (tenant_id, release_id, type, full_name, change, paths)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [tenantA, releaseId, type, fullName, change, [`force-app/${fullName}`]],
      );
    }
  }

  const audit = async (targetId: string) =>
    (
      await owner.query<{ action: string; after: Body | null }>(
        'SELECT action, after FROM audit_events WHERE target_id = $1 ORDER BY occurred_at, id',
        [targetId],
      )
    ).rows;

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
      await owner.query(
        `INSERT INTO users (id, tenant_id, email, name, role, status, project_scoped, updated_at)
         VALUES ($1, $2, $3, $4, $5, 'active', $6, now())`,
        [
          id,
          key === 'adminB' ? tenantB : tenantA,
          `${key.toLowerCase()}-${id.slice(0, 8)}@releases.test`,
          key === 'developer' ? 'Dev Eloper' : null,
          key.startsWith('admin') ? 'admin' : key.startsWith('limited') ? 'developer' : key,
          key.startsWith('limited'),
        ],
      );
    }
    firstProject = await project(tenantA);
    deployedProject = await project(tenantA, { lastDeployed });
    projectB = await project(tenantB);
    for (const [userId, role] of [
      [users.limitedDev, 'developer'],
      [users.limitedViewer, 'viewer'],
    ]) {
      await owner.query(
        `INSERT INTO project_memberships (tenant_id, project_id, user_id, role, updated_at)
         VALUES ($1, $2, $3, $4, now())`,
        [tenantA, deployedProject, userId, role],
      );
    }
    app = await createApp();
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
    queue = app.get(MANIFEST_QUEUE);
    retrievals = app.get(PROD_RETRIEVAL_JOB_QUEUE);
  });

  afterAll(async () => {
    await app?.close();
    if (owner) {
      for (const table of [
        'prod_retrieval_components',
        'prod_retrieval_batches',
        'prod_retrievals',
        'release_components',
        'releases',
        'project_memberships',
        'projects',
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

  it('compares a release with the last deployed commit and queues its build', async () => {
    const res = await call(users.developer, 'POST', `/v1/projects/${deployedProject}/releases`, {
      branch: 'release/1.0',
    });
    expect(res.status).toBe(202);
    expect(res.body).toMatchObject({
      branch: 'release/1.0',
      state: 'draft',
      commitSha: null,
      baseSha: lastDeployed,
      baseSource: 'last_deployed',
      createdBy: 'Dev Eloper',
      createdById: users.developer,
      latestCheckRun: null,
      manifest: { status: 'building', componentCount: 0, error: null, types: [] },
    });
    expect(queue.jobs.at(-1)).toEqual({ tenantId: tenantA, releaseId: res.body.id, generation: 1 });
    expect(await audit(String(res.body.id))).toEqual([
      {
        action: 'release.created',
        after: { branch: 'release/1.0', baseSha: lastDeployed, baseSource: 'last_deployed' },
      },
    ]);
  });

  it('asks for a base commit on a project’s first release (acceptance)', async () => {
    const missing = await call(users.developer, 'POST', `/v1/projects/${firstProject}/releases`, {
      branch: 'release/1.0',
    });
    expect(missing.status).toBe(400);
    expect(missing.body.error).toMatchObject({
      code: 'base_commit_required',
      fix: expect.stringContaining('base commit'),
    });

    const picked = await call(users.developer, 'POST', `/v1/projects/${firstProject}/releases`, {
      branch: 'release/1.0',
      baseSha: 'ABCDEF1',
    });
    expect(picked.status).toBe(202);
    expect(picked.body).toMatchObject({ baseSha: 'abcdef1', baseSource: 'picked' });
  });

  it('refuses branches that are not release branches, bad input and viewers', async () => {
    const wrong = await call(users.developer, 'POST', `/v1/projects/${deployedProject}/releases`, {
      branch: 'feature/x',
    });
    expect(wrong.status).toBe(400);
    expect(wrong.body.error).toMatchObject({ code: 'not_a_release_branch' });

    for (const [projectId, body] of [
      [deployedProject, { branch: 'release/../x' }],
      [deployedProject, { branch: 'release/1', baseSha: 'main' }],
      ['nope', { branch: 'release/1' }],
    ] as const) {
      const res = await call(users.developer, 'POST', `/v1/projects/${projectId}/releases`, body);
      expect(res.status).toBe(400);
    }
    expect(
      (
        await call(users.viewer, 'POST', `/v1/projects/${deployedProject}/releases`, {
          branch: 'release/1',
        })
      ).status,
    ).toBe(403);
    // Another workspace's project does not exist here.
    expect(
      (
        await call(users.admin, 'POST', `/v1/projects/${projectB}/releases`, {
          branch: 'release/1',
        })
      ).status,
    ).toBe(404);
  });

  it('refuses a release when the GitHub App can no longer read the repository', async () => {
    const pid = await project(tenantA, { lastDeployed });
    await owner.query(
      `UPDATE repo_connections SET status = 'disabled', disabled_reason = 'removed_from_installation',
         disabled_at = now() WHERE id = $1`,
      [repoId],
    );
    const res = await call(users.developer, 'POST', `/v1/projects/${pid}/releases`, {
      branch: 'release/1',
    });
    expect(res.status).toBe(409);
  });

  it('keeps the release and explains it when the build cannot be queued', async () => {
    queue.failing = true;
    try {
      const res = await call(users.developer, 'POST', `/v1/projects/${deployedProject}/releases`, {
        branch: 'release/queue',
      });
      expect(res.status).toBe(202);
      expect(res.body.manifest).toMatchObject({
        status: 'failed',
        error: { code: 'manifest_build_unavailable' },
      });
    } finally {
      queue.failing = false;
    }
  });

  it('shows the components by type, paginated, with deletions for the destructive list', async () => {
    const created = await call(
      users.developer,
      'POST',
      `/v1/projects/${deployedProject}/releases`,
      {
        branch: 'release/2.0',
      },
    );
    const id = String(created.body.id);
    await built(id, [
      ['ApexClass', 'AccountService', 'changed'],
      ['ApexClass', 'ContactService', 'changed'],
      ['ApexClass', 'LeadService', 'changed'],
      ['ApexClass', 'OldService', 'deleted'],
      ['CustomField', 'Account.Region__c', 'added'],
    ]);

    const detail = await call(users.viewer, 'GET', `/v1/releases/${id}`);
    expect(detail.status).toBe(200);
    expect(detail.body.manifest).toMatchObject({
      status: 'ready',
      componentCount: 5,
      deletedCount: 1,
      types: [
        { type: 'ApexClass', count: 4 },
        { type: 'CustomField', count: 1 },
      ],
    });

    const first = await call(users.viewer, 'GET', `/v1/releases/${id}/components?limit=3`);
    expect((first.body.components as Body[]).map((c) => c.fullName)).toEqual([
      'AccountService',
      'ContactService',
      'LeadService',
    ]);
    const second = await call(
      users.viewer,
      'GET',
      `/v1/releases/${id}/components?limit=3&cursor=${String(first.body.nextCursor)}`,
    );
    expect(second.body).toMatchObject({
      components: [
        { type: 'ApexClass', fullName: 'OldService', change: 'deleted' },
        {
          type: 'CustomField',
          fullName: 'Account.Region__c',
          change: 'added',
          paths: ['force-app/Account.Region__c'],
        },
      ],
      nextCursor: null,
    });
    const deleted = await call(users.viewer, 'GET', `/v1/releases/${id}/components?change=deleted`);
    expect((deleted.body.components as Body[]).map((c) => c.fullName)).toEqual(['OldService']);

    const bad = await call(users.viewer, 'GET', `/v1/releases/${id}/components?cursor=nonsense`);
    expect(bad.status).toBe(400);
    expect(bad.body.error).toMatchObject({ code: 'invalid_cursor' });
  });

  it('builds again with a new generation, and audits a changed base commit', async () => {
    const created = await call(
      users.developer,
      'POST',
      `/v1/projects/${deployedProject}/releases`,
      {
        branch: 'release/3.0',
      },
    );
    const id = String(created.body.id);

    const again = await call(users.developer, 'POST', `/v1/releases/${id}/manifest`, {});
    expect(again.status).toBe(202);
    expect(again.body).toMatchObject({ baseSha: lastDeployed, manifest: { status: 'building' } });
    expect(queue.jobs.at(-1)).toEqual({ tenantId: tenantA, releaseId: id, generation: 2 });

    const newBase = sha();
    const rebased = await call(users.developer, 'POST', `/v1/releases/${id}/manifest`, {
      baseSha: newBase,
    });
    expect(rebased.body).toMatchObject({ baseSha: newBase, baseSource: 'picked' });
    expect(queue.jobs.at(-1)?.generation).toBe(3);
    expect((await audit(id)).map((e) => e.action)).toEqual([
      'release.created',
      'release.base_changed',
    ]);

    expect((await call(users.viewer, 'POST', `/v1/releases/${id}/manifest`, {})).status).toBe(403);
    await owner.query(`UPDATE releases SET state = 'approved' WHERE id = $1`, [id]);
    expect((await call(users.developer, 'POST', `/v1/releases/${id}/manifest`, {})).status).toBe(
      409,
    );
  });

  it('lists releases newest first with a cursor, per project, in the own workspace only', async () => {
    const first = await call(
      users.viewer,
      'GET',
      `/v1/releases?projectId=${deployedProject}&limit=2`,
    );
    expect(first.status).toBe(200);
    const page1 = first.body.releases as Body[];
    expect(page1).toHaveLength(2);
    expect(page1[0]).toMatchObject({ branch: 'release/3.0', projectId: deployedProject });
    expect(page1[0]).not.toHaveProperty('baseSha');
    const rest = await call(
      users.viewer,
      'GET',
      `/v1/releases?projectId=${deployedProject}&limit=100&cursor=${String(first.body.nextCursor)}`,
    );
    const all = [...page1, ...(rest.body.releases as Body[])];
    expect(new Set(all.map((r) => r.id)).size).toBe(all.length);
    expect(all.map((r) => r.branch)).toEqual([
      'release/3.0',
      'release/2.0',
      'release/queue',
      'release/1.0',
    ]);
    expect(rest.body.nextCursor).toBeNull();

    const other = await call(users.adminB, 'GET', '/v1/releases');
    expect(other.body.releases).toEqual([]);
    expect((await call(users.adminB, 'GET', `/v1/releases/${String(all[0]?.id)}`)).status).toBe(
      404,
    );
  });

  it('limits users with selected projects to the releases of those projects', async () => {
    const own = await call(users.limitedDev, 'POST', `/v1/projects/${deployedProject}/releases`, {
      branch: 'release/limited',
    });
    expect(own.status).toBe(202);
    expect(own.body.permissions).toContain('releases.create');
    // A project they have no role in does not exist for them.
    expect(
      (
        await call(users.limitedDev, 'POST', `/v1/projects/${firstProject}/releases`, {
          branch: 'release/1.0',
          baseSha: 'abcdef1',
        })
      ).status,
    ).toBe(404);
    const elsewhere = await call(users.developer, 'POST', `/v1/projects/${firstProject}/releases`, {
      branch: 'release/hidden',
      baseSha: 'abcdef1',
    });
    const hiddenId = String(elsewhere.body.id);
    expect((await call(users.limitedDev, 'GET', `/v1/releases/${hiddenId}`)).status).toBe(404);
    expect(
      (await call(users.limitedDev, 'GET', `/v1/releases/${hiddenId}/components`)).status,
    ).toBe(404);
    expect(
      (await call(users.limitedDev, 'POST', `/v1/releases/${hiddenId}/manifest`, {})).status,
    ).toBe(404);
    const listed = await call(users.limitedDev, 'GET', '/v1/releases?limit=100');
    const projects = new Set((listed.body.releases as Body[]).map((r) => r.projectId));
    expect([...projects]).toEqual([deployedProject]);

    // A viewer role in the project: reads, but can't create or build again.
    const read = await call(users.limitedViewer, 'GET', `/v1/releases/${String(own.body.id)}`);
    expect(read.status).toBe(200);
    expect(read.body.permissions).not.toContain('releases.create');
    expect(
      (
        await call(users.limitedViewer, 'POST', `/v1/projects/${deployedProject}/releases`, {
          branch: 'release/v',
        })
      ).status,
    ).toBe(403);
    expect(
      (await call(users.limitedViewer, 'POST', `/v1/releases/${String(own.body.id)}/manifest`, {}))
        .status,
    ).toBe(403);
  });

  it('shows the last deployed commit on the project', async () => {
    const res = await call(users.viewer, 'GET', `/v1/projects/${deployedProject}`);
    expect(res.body).toMatchObject({ lastDeployedCommitSha: lastDeployed, lastDeployedAt: null });
  });

  describe('retrieving the components from production', () => {
    async function builtRelease(branch: string, components: [string, string, string][]) {
      const created = await call(
        users.developer,
        'POST',
        `/v1/projects/${deployedProject}/releases`,
        {
          branch,
        },
      );
      const id = String(created.body.id);
      if (components.length > 0) await built(id, components);
      else await owner.query("UPDATE releases SET manifest_status = 'ready' WHERE id = $1", [id]);
      return id;
    }

    it('queues a retrieval with one batch per 10,000 components, once, and audits it', async () => {
      const id = await builtRelease('release/prod-1', [
        ['ApexClass', 'AccountService', 'changed'],
        ['ApexClass', 'NewService', 'added'],
        ['CustomField', 'Account.Region__c', 'changed'],
      ]);
      const res = await call(users.developer, 'POST', `/v1/releases/${id}/prod-retrievals`);
      expect(res.status).toBe(202);
      expect(res.body).toMatchObject({
        status: 'queued',
        stale: false,
        apiVersion: '62.0',
        componentCount: 3,
        batchCount: 1,
        batchesStored: 0,
        pausedReason: null,
        error: null,
        requestedBy: 'Dev Eloper',
        startedAt: null,
      });
      expect(retrievals.jobs.at(-1)).toEqual({ tenantId: tenantA, retrievalId: res.body.id });
      const batches = await owner.query(
        'SELECT batch_index, component_count, status FROM prod_retrieval_batches WHERE retrieval_id = $1',
        [res.body.id],
      );
      expect(batches.rows).toEqual([{ batch_index: 0, component_count: 3, status: 'pending' }]);
      expect((await audit(id)).map((e) => e.action)).toContain('release.prod_retrieval_started');

      // Asking again while it runs returns the same retrieval and queues nothing.
      const jobs = retrievals.jobs.length;
      const again = await call(users.admin, 'POST', `/v1/releases/${id}/prod-retrievals`);
      expect(again.body.id).toBe(res.body.id);
      expect(retrievals.jobs).toHaveLength(jobs);

      const detail = await call(users.viewer, 'GET', `/v1/releases/${id}`);
      expect(detail.body.prodRetrieval).toMatchObject({ id: res.body.id, status: 'queued' });
    });

    it('shows each component in production once the retrieval is ready, for this build only', async () => {
      const id = await builtRelease('release/prod-2', [
        ['ApexClass', 'AccountService', 'changed'],
        ['ApexClass', 'NewService', 'added'],
      ]);
      const before = await call(users.viewer, 'GET', `/v1/releases/${id}/components`);
      expect((before.body.components as Body[]).map((c) => c.prod)).toEqual([null, null]);
      expect((await call(users.viewer, 'GET', `/v1/releases/${id}`)).body.prodRetrieval).toBeNull();

      const started = await call(users.developer, 'POST', `/v1/releases/${id}/prod-retrievals`);
      const retrievalId = String(started.body.id);
      // Stands in for the worker.
      await owner.query(
        `UPDATE prod_retrievals SET status = 'ready', batches_stored = 1, in_prod_count = 1,
           not_in_prod_count = 1, started_at = now(), finished_at = now() WHERE id = $1`,
        [retrievalId],
      );
      await owner.query(
        `INSERT INTO prod_retrieval_components (tenant_id, retrieval_id, type, full_name, in_prod,
           last_modified_by_id, last_modified_by_name, last_modified_at)
         VALUES ($1, $2, 'ApexClass', 'AccountService', true, '005000000000001AAA', 'Hotfix Harry',
           '2026-12-18T22:15:00Z'),
           ($1, $2, 'ApexClass', 'NewService', false, NULL, NULL, NULL)`,
        [tenantA, retrievalId],
      );
      const after = await call(users.viewer, 'GET', `/v1/releases/${id}/components`);
      expect(after.body.components).toMatchObject([
        {
          fullName: 'AccountService',
          prod: {
            inProd: true,
            lastModifiedBy: 'Hotfix Harry',
            lastModifiedAt: '2026-12-18T22:15:00.000Z',
          },
        },
        {
          fullName: 'NewService',
          prod: { inProd: false, lastModifiedBy: null, lastModifiedAt: null },
        },
      ]);
      const detail = await call(users.viewer, 'GET', `/v1/releases/${id}`);
      expect(detail.body.prodRetrieval).toMatchObject({
        status: 'ready',
        stale: false,
        inProdCount: 1,
        notInProdCount: 1,
      });

      // Built again: the retrieval is for the old list.
      await call(users.developer, 'POST', `/v1/releases/${id}/manifest`, {});
      await owner.query("UPDATE releases SET manifest_status = 'ready' WHERE id = $1", [id]);
      const rebuilt = await call(users.viewer, 'GET', `/v1/releases/${id}`);
      expect(rebuilt.body.prodRetrieval).toMatchObject({ id: retrievalId, stale: true });
      const stale = await call(users.viewer, 'GET', `/v1/releases/${id}/components`);
      expect((stale.body.components as Body[]).map((c) => c.prod)).toEqual([null, null]);
    });

    it('explains why a retrieval cannot start', async () => {
      const id = await builtRelease('release/prod-3', [['ApexClass', 'A', 'changed']]);
      const viewer = await call(users.viewer, 'POST', `/v1/releases/${id}/prod-retrievals`);
      expect(viewer.status).toBe(403);
      expect(viewer.body.error).toMatchObject({
        cause: expect.any(String),
        fix: expect.any(String),
      });
      expect(
        (await call(users.limitedViewer, 'POST', `/v1/releases/${id}/prod-retrievals`)).status,
      ).toBe(403);
      expect((await call(users.adminB, 'POST', `/v1/releases/${id}/prod-retrievals`)).status).toBe(
        404,
      );

      const building = await call(
        users.developer,
        'POST',
        `/v1/projects/${deployedProject}/releases`,
        {
          branch: 'release/prod-4',
        },
      );
      const notReady = await call(
        users.developer,
        'POST',
        `/v1/releases/${String(building.body.id)}/prod-retrievals`,
      );
      expect(notReady.status).toBe(409);
      expect(notReady.body.error).toMatchObject({ code: 'manifest_not_ready' });

      const empty = await builtRelease('release/prod-5', []);
      const nothing = await call(users.developer, 'POST', `/v1/releases/${empty}/prod-retrievals`);
      expect(nothing.status).toBe(409);
      expect(nothing.body.error).toMatchObject({ code: 'nothing_to_retrieve' });
    });

    it('records a queue outage on the retrieval', async () => {
      const id = await builtRelease('release/prod-6', [['ApexClass', 'A', 'changed']]);
      retrievals.failing = true;
      try {
        const res = await call(users.developer, 'POST', `/v1/releases/${id}/prod-retrievals`);
        expect(res.status).toBe(202);
        expect(res.body).toMatchObject({
          status: 'failed',
          error: { code: 'prod_retrieval_unavailable' },
        });
      } finally {
        retrievals.failing = false;
      }
      // Failed is not active: the next try starts a new one.
      const retry = await call(users.developer, 'POST', `/v1/releases/${id}/prod-retrievals`);
      expect(retry.body).toMatchObject({ status: 'queued' });
    });

    it('refuses when the production org is disconnected', async () => {
      const id = await builtRelease('release/prod-7', [['ApexClass', 'A', 'changed']]);
      const { rows } = await owner.query(
        `SELECT o.id, o.refresh_token_secret_id FROM projects p
         JOIN org_connections o ON o.id = p.prod_org_connection_id WHERE p.id = $1`,
        [deployedProject],
      );
      const orgId = rows[0].id as string;
      const secretId = rows[0].refresh_token_secret_id as string;
      await owner.query(
        "UPDATE org_connections SET status = 'disconnected', refresh_token_secret_id = NULL, disconnected_at = now() WHERE id = $1",
        [orgId],
      );
      try {
        const res = await call(users.developer, 'POST', `/v1/releases/${id}/prod-retrievals`);
        expect(res.status).toBe(409);
        expect(res.body.error).toMatchObject({ code: 'org_not_connected' });
      } finally {
        await owner.query(
          "UPDATE org_connections SET status = 'connected', refresh_token_secret_id = $2, disconnected_at = NULL WHERE id = $1",
          [orgId, secretId],
        );
      }
    });
  });
});
