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

type Body = Record<string, unknown>;
type ProjectBody = { id: string; name: string; permissions: string[]; sharedOrgs: Body[] };

function sfId(prefix: string): string {
  return (prefix + randomBytes(12).toString('hex')).slice(0, 18);
}

describe.skipIf(!appUrl || !ownerUrl)('Roles per project', () => {
  const tenantA = randomUUID();
  const tenantB = randomUUID();
  const users = {
    admin: randomUUID(),
    // Workspace role viewer, limited to selected projects: release manager in A, developer in B.
    limited: randomUUID(),
    // A release manager with all projects (today's behaviour).
    release_manager: randomUUID(),
    adminB: randomUUID(),
  };
  const projects = { a: randomUUID(), b: randomUUID(), c: randomUUID(), other: randomUUID() };
  const names = {
    a: `Sales Cloud ${randomUUID().slice(0, 6)}`,
    b: `Service Cloud ${randomUUID().slice(0, 6)}`,
    c: `Marketing ${randomUUID().slice(0, 6)}`,
    other: `Other tenant ${randomUUID().slice(0, 6)}`,
  };
  let owner: pg.Client;
  let app: NestFastifyApplication;

  async function call(
    as: string,
    method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE',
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

  const setAccess = (user: string, body: object, as = users.admin) =>
    call(as, 'PUT', `/v1/users/${user}/project-access`, body);

  const limitToAandB = () =>
    setAccess(users.limited, {
      access: 'selected',
      projects: [
        { projectId: projects.a, role: 'release_manager' },
        { projectId: projects.b, role: 'developer' },
      ],
    });

  async function org(tenantId: string): Promise<string> {
    const secretId = randomUUID();
    await owner.query(
      `INSERT INTO vault_secrets (id, tenant_id, purpose, ciphertext, updated_at)
       VALUES ($1, $2, 'salesforce.refresh_token', 'not-a-real-envelope', now())`,
      [secretId, tenantId],
    );
    const id = randomUUID();
    await owner.query(
      `INSERT INTO org_connections (id, tenant_id, sf_org_id, org_type, login_url, instance_url, org_name,
         sf_user_id, username, refresh_token_secret_id, status, max_api_version, updated_at)
       VALUES ($1, $2, $3, 'production', 'https://login.salesforce.com', 'https://acme.my.salesforce.com',
         $4, $5, 'deploy@acme.com', $6, 'connected', '64.0', now())`,
      [id, tenantId, sfId('00D'), `Org ${id.slice(0, 6)}`, sfId('005'), secretId],
    );
    return id;
  }

  async function repo(tenantId: string): Promise<string> {
    const installation = randomUUID();
    await owner.query(
      `INSERT INTO git_installations (id, tenant_id, external_id, account_login, account_type,
         repository_selection, updated_at)
       VALUES ($1, $2, $3, $4, 'Organization', 'selected', now())`,
      [installation, tenantId, String(randomInt(1, 2 ** 40)), `acme-${installation.slice(0, 6)}`],
    );
    const id = randomUUID();
    await owner.query(
      `INSERT INTO repo_connections (id, tenant_id, installation_id, external_id, full_name, default_branch, updated_at)
       VALUES ($1, $2, $3, $4, $5, 'main', now())`,
      [id, tenantId, installation, String(randomInt(1, 2 ** 40)), `acme/${id.slice(0, 8)}`],
    );
    return id;
  }

  async function project(id: string, tenantId: string, name: string, prodOrg: string) {
    await owner.query(
      `INSERT INTO projects (id, tenant_id, name, repo_connection_id, release_branch_pattern,
         prod_org_connection_id, mode, policy, updated_at)
       VALUES ($1, $2, $3, $4, 'release/*', $5, 'both',
         '{"version":1,"defaultTestLevel":"RunLocalTests","overrideRoles":["admin","release_manager"]}', now())`,
      [id, tenantId, name, await repo(tenantId), prodOrg],
    );
  }

  async function auditFor(userId: string) {
    const { rows } = await owner.query<{
      action: string;
      actor_id: string;
      before: Body;
      after: Body;
    }>(
      `SELECT action, actor_id, before, after FROM audit_events
       WHERE target_id = $1 AND action = 'user.project_access.changed' ORDER BY occurred_at, id`,
      [userId],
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
    const roles = {
      admin: 'admin',
      limited: 'viewer',
      release_manager: 'release_manager',
      adminB: 'admin',
    };
    for (const [key, id] of Object.entries(users)) {
      await owner.query(
        `INSERT INTO users (id, tenant_id, email, role, status, updated_at)
         VALUES ($1, $2, $3, $4, 'active', now())`,
        [
          id,
          key === 'adminB' ? tenantB : tenantA,
          `${key}-${id.slice(0, 8)}@roles.test`,
          roles[key as keyof typeof roles],
        ],
      );
    }
    // A and C share a production org, so C shows up in A's "shared org" notice.
    const sharedOrg = await org(tenantA);
    await project(projects.a, tenantA, names.a, sharedOrg);
    await project(projects.b, tenantA, names.b, await org(tenantA));
    await project(projects.c, tenantA, names.c, sharedOrg);
    await project(projects.other, tenantB, names.other, await org(tenantB));
    app = await createApp();
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
  });

  afterAll(async () => {
    await app?.close();
    if (owner) {
      for (const table of [
        'project_memberships',
        'projects',
        'repo_connections',
        'git_installations',
        'org_connections',
        'vault_secrets',
      ]) {
        await owner.query(`DELETE FROM ${table} WHERE tenant_id IN ($1, $2)`, [tenantA, tenantB]);
      }
      // audit_events is append-only (a trigger refuses DELETE), so users and tenants stay too.
      await owner.end();
    }
  });

  it('keeps today’s behaviour for users with all projects', async () => {
    const list = await call(users.release_manager, 'GET', '/v1/projects');
    expect(list.status).toBe(200);
    const listed = list.body.projects as ProjectBody[];
    expect(listed.map((p) => p.id).sort()).toEqual([projects.a, projects.b, projects.c].sort());
    expect(listed.every((p) => p.permissions.includes('deploys.approve'))).toBe(true);
    const me = await call(users.release_manager, 'GET', '/v1/me');
    expect((me.body.user as Body).projectAccess).toBe('all');
    expect(me.body.permissions).toContain('projects.manage');
  });

  it('only lets admins change project access', async () => {
    const res = await setAccess(users.limited, { access: 'all' }, users.release_manager);
    expect(res.status).toBe(403);
  });

  it('limits a user to selected projects with a role in each, and audits the change', async () => {
    const res = await limitToAandB();
    expect(res.status).toBe(200);
    expect(res.body.projectAccess).toBe('selected');
    expect(res.body.projects).toEqual(
      [
        { id: projects.a, name: names.a, role: 'release_manager' },
        { id: projects.b, name: names.b, role: 'developer' },
      ].sort((x, y) => x.name.localeCompare(y.name)),
    );

    const events = await auditFor(users.limited);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      actor_id: users.admin,
      before: { projectAccess: 'all', projects: [] },
      after: { projectAccess: 'selected' },
    });
    expect((events[0]?.after.projects as Body[]).map((p) => p.role).sort()).toEqual([
      'developer',
      'release_manager',
    ]);

    // Saving the same list again changes nothing and writes no event.
    expect((await limitToAandB()).status).toBe(200);
    expect(await auditFor(users.limited)).toHaveLength(1);
  });

  it('shows a limited user only their projects; others are "not found"', async () => {
    const list = await call(users.limited, 'GET', '/v1/projects');
    expect(list.status).toBe(200);
    expect((list.body.projects as ProjectBody[]).map((p) => p.id).sort()).toEqual(
      [projects.a, projects.b].sort(),
    );
    for (const [method, url, body] of [
      ['GET', `/v1/projects/${projects.c}`],
      ['GET', `/v1/projects/${projects.c}/access`],
      ['PATCH', `/v1/projects/${projects.c}`, { releaseBranchPattern: 'rel/*' }],
      ['GET', `/v1/projects/${randomUUID()}`],
    ] as const) {
      const res = await call(users.limited, method, url, body);
      expect(res.status).toBe(404);
      expect(JSON.stringify(res.body)).not.toContain(names.c);
    }
  });

  it('uses the project role: release manager actions allowed in A, refused in B with a fix', async () => {
    const a = (await call(users.limited, 'GET', `/v1/projects/${projects.a}`)).body as ProjectBody;
    const b = (await call(users.limited, 'GET', `/v1/projects/${projects.b}`)).body as ProjectBody;
    for (const permission of ['deploys.approve', 'blockers.override', 'projects.manage']) {
      expect(a.permissions).toContain(permission);
      expect(b.permissions).not.toContain(permission);
    }
    expect(b.permissions).toContain('releases.create');

    const inA = await call(users.limited, 'PATCH', `/v1/projects/${projects.a}`, {
      releaseBranchPattern: 'release/sales-*',
    });
    expect(inA.status).toBe(200);

    const inB = await call(users.limited, 'PATCH', `/v1/projects/${projects.b}`, {
      releaseBranchPattern: 'release/service-*',
    });
    expect(inB.status).toBe(403);
    expect(inB.body.error).toMatchObject({
      code: 'forbidden',
      cause:
        'Your role in this project (developer) cannot create projects and change their settings.',
      fix: 'Ask an admin for the release manager role in this project.',
    });
  });

  it('gives a limited user no project work outside their projects, and no audit log', async () => {
    const me = await call(users.limited, 'GET', '/v1/me');
    expect(me.body.permissions).not.toContain('projects.manage');
    expect(me.body.permissions).not.toContain('audit.view');
    expect(me.body.permissions).toContain('users.view');

    const draft = await call(users.limited, 'POST', '/v1/project-drafts', {});
    expect(draft.status).toBe(403);
    expect((draft.body.error as Body).fix).toMatch(/access to all projects/);

    expect((await call(users.limited, 'GET', '/v1/audit-events')).status).toBe(403);
  });

  it('hides the names of projects a limited user cannot see', async () => {
    const a = (await call(users.limited, 'GET', `/v1/projects/${projects.a}`)).body as ProjectBody;
    expect(a.sharedOrgs).toHaveLength(1);
    expect(a.sharedOrgs[0]?.projects).toEqual([]);
    expect(String(a.sharedOrgs[0]?.message)).toContain('1 other project');
    expect(JSON.stringify(a)).not.toContain(names.c);

    // An admin sees the name.
    const asAdmin = (await call(users.admin, 'GET', `/v1/projects/${projects.a}`))
      .body as ProjectBody;
    expect(String(asAdmin.sharedOrgs[0]?.message)).toContain(names.c);

    // The users list only shows a limited viewer the projects they share.
    await setAccess(users.release_manager, {
      access: 'selected',
      projects: [
        { projectId: projects.a, role: 'release_manager' },
        { projectId: projects.c, role: 'viewer' },
      ],
    });
    const list = await call(users.limited, 'GET', '/v1/users');
    const rm = (list.body.users as Body[]).find((u) => u.id === users.release_manager);
    expect(rm?.projects).toEqual([{ id: projects.a, name: names.a, role: 'release_manager' }]);
    expect(JSON.stringify(list.body)).not.toContain(names.c);
    expect((await setAccess(users.release_manager, { access: 'all' })).status).toBe(200);
  });

  it('lists who has access to a project', async () => {
    const res = await call(users.admin, 'GET', `/v1/projects/${projects.b}/access`);
    expect(res.status).toBe(200);
    const byId = new Map((res.body.users as Body[]).map((u) => [u.id, u]));
    expect(byId.get(users.admin)).toMatchObject({ role: 'admin', via: 'workspace' });
    expect(byId.get(users.release_manager)).toMatchObject({
      role: 'release_manager',
      via: 'workspace',
    });
    expect(byId.get(users.limited)).toMatchObject({ role: 'developer', via: 'project' });
    expect(byId.has(users.adminB)).toBe(false);
  });

  it('never limits an admin', async () => {
    const res = await setAccess(users.admin, {
      access: 'selected',
      projects: [{ projectId: projects.a, role: 'viewer' }],
    });
    expect(res.status).toBe(409);
    expect((res.body.error as Body).fix).toMatch(/Change their workspace role first/);
  });

  it('refuses unknown, duplicate and other-workspace projects', async () => {
    for (const projectsList of [
      [{ projectId: randomUUID(), role: 'viewer' }],
      [{ projectId: projects.other, role: 'viewer' }],
    ]) {
      const res = await setAccess(users.limited, { access: 'selected', projects: projectsList });
      expect(res.status).toBe(400);
      expect((res.body.error as Body).cause).toMatch(/no longer exist/);
    }
    const dup = await setAccess(users.limited, {
      access: 'selected',
      projects: [
        { projectId: projects.a, role: 'viewer' },
        { projectId: projects.a, role: 'developer' },
      ],
    });
    expect(dup.status).toBe(400);
    const badRole = await setAccess(users.limited, {
      access: 'selected',
      projects: [{ projectId: projects.a, role: 'admin' }],
    });
    expect(badRole.status).toBe(400);
    // Nothing changed.
    const me = await call(users.limited, 'GET', '/v1/me');
    expect(((me.body.user as Body).projects as Body[]).length).toBe(2);
  });

  it('removes project roles with the project; the user keeps only their other projects', async () => {
    await owner.query('DELETE FROM projects WHERE id = $1', [projects.b]);
    const list = await call(users.limited, 'GET', '/v1/projects');
    expect((list.body.projects as ProjectBody[]).map((p) => p.id)).toEqual([projects.a]);

    // Losing the last project leaves no projects, never all of them.
    await owner.query('DELETE FROM projects WHERE id = $1', [projects.a]);
    const none = await call(users.limited, 'GET', '/v1/projects');
    expect(none.body.projects).toEqual([]);
    const me = await call(users.limited, 'GET', '/v1/me');
    expect(me.body.user).toMatchObject({ projectAccess: 'selected', projects: [] });
  });

  it('ends project limits when the user becomes an admin', async () => {
    await setAccess(users.limited, {
      access: 'selected',
      projects: [{ projectId: projects.c, role: 'viewer' }],
    });
    const res = await call(users.admin, 'PATCH', `/v1/users/${users.limited}`, { role: 'admin' });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ role: 'admin', projectAccess: 'all', projects: [] });
    const { rows } = await owner.query('SELECT 1 FROM project_memberships WHERE user_id = $1', [
      users.limited,
    ]);
    expect(rows).toHaveLength(0);
  });
});
