import { randomBytes, randomInt, randomUUID } from 'node:crypto';
import { Database } from '@sfdh/db';
import {
  type GitProvider,
  GitProviderError,
  type GitRepositoryReader,
  type GitTreeFile,
} from '@sfdh/git-client';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ReleaseManifestBuilder, RetryableManifestError } from './manifest-builder.js';

const appUrl = process.env.DATABASE_URL;
const ownerUrl = process.env.MIGRATE_DATABASE_URL;
if (process.env.CI && (!appUrl || !ownerUrl)) {
  throw new Error('CI must run the database tests: set DATABASE_URL and MIGRATE_DATABASE_URL.');
}

const SRC = 'force-app/main/default';
const sha = () => randomBytes(20).toString('hex');

/** A commit's files, `path → content`; the content stands in for the blob SHA. */
type Files = Record<string, string>;

function apexClass(name: string, version = '1'): Files {
  return {
    [`${SRC}/classes/${name}.cls`]: `${name}-${version}`,
    [`${SRC}/classes/${name}.cls-meta.xml`]: `${name}-meta`,
  };
}

const BASE_FILES: Files = {
  'sfdx-project.json': JSON.stringify({ packageDirectories: [{ path: 'force-app' }] }),
  ...apexClass('AccountService'),
  ...apexClass('ContactService'),
  ...apexClass('LeadService'),
  ...apexClass('OldService'),
  [`${SRC}/objects/Account/Account.object-meta.xml`]: 'acct',
  [`${SRC}/objects/Account/fields/Region__c.field-meta.xml`]: 'region-1',
};

/** A copy of `files` without `paths`. */
function without(files: Record<string, string>, ...paths: string[]): Record<string, string> {
  return Object.fromEntries(Object.entries(files).filter(([path]) => !paths.includes(path)));
}

/** GitHub as the reader sees it: branches, commits and their files, all changeable by a test. */
class FakeGit implements GitProvider {
  readonly name = 'github' as const;
  branches = new Map<string, string>();
  commits = new Map<string, Files>();
  failure: GitProviderError | null = null;
  /** Runs once, while files are listed (to simulate a newer build request arriving mid-build). */
  duringList: (() => Promise<void>) | null = null;
  opened = 0;

  commit(files: Files): string {
    const id = sha();
    this.commits.set(id, files);
    return id;
  }

  async getInstallation(): Promise<null> {
    return null;
  }

  async listRepositories(): Promise<[]> {
    return [];
  }

  openRepository(): GitRepositoryReader {
    this.opened += 1;
    const fail = () => {
      if (this.failure) throw this.failure;
    };
    return {
      branchHead: async (branch) => {
        fail();
        return this.branches.get(branch) ?? null;
      },
      resolveCommit: async (ref) => {
        fail();
        return [...this.commits.keys()].find((id) => id.startsWith(ref.toLowerCase())) ?? null;
      },
      listFiles: async (commitSha): Promise<GitTreeFile[]> => {
        fail();
        const hook = this.duringList;
        this.duringList = null;
        if (hook) await hook();
        return Object.entries(this.commits.get(commitSha) ?? {}).map(([path, content]) => ({
          path,
          sha: content,
        }));
      },
      readFile: async (commitSha, path) => this.commits.get(commitSha)?.[path] ?? null,
    };
  }
}

describe.skipIf(!appUrl || !ownerUrl)('Release manifest builds', () => {
  const tenantId = randomUUID();
  let owner: pg.Client;
  let db: Database;
  let projectId: string;
  let repoId: string;
  let installationId: string;

  async function release(baseSha: string, options: { branch?: string; picked?: boolean } = {}) {
    const id = randomUUID();
    await owner.query(
      `INSERT INTO releases (id, tenant_id, project_id, branch, base_sha, base_source, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, now())`,
      [
        id,
        tenantId,
        projectId,
        options.branch ?? 'release/1.0',
        baseSha,
        options.picked === false ? 'last_deployed' : 'picked',
      ],
    );
    return id;
  }

  const reload = (id: string) =>
    db.withTenant(tenantId, async (tx) => ({
      release: await tx.release.findUniqueOrThrow({ where: { id } }),
      components: (
        await tx.releaseComponent.findMany({
          where: { releaseId: id },
          orderBy: [{ type: 'asc' }, { fullName: 'asc' }],
        })
      ).map((c) => `${c.change} ${c.type}:${c.fullName}`),
    }));

  const bump = (id: string) =>
    owner.query('UPDATE releases SET manifest_generation = manifest_generation + 1 WHERE id = $1', [
      id,
    ]);

  beforeAll(async () => {
    owner = new pg.Client({ connectionString: ownerUrl });
    await owner.connect();
    await owner.query(
      `INSERT INTO tenants (id, slug, name, updated_at) VALUES ($1::uuid, $1::text, $1::text, now())`,
      [tenantId],
    );
    installationId = randomUUID();
    await owner.query(
      `INSERT INTO git_installations (id, tenant_id, external_id, account_login, account_type,
         repository_selection, updated_at)
       VALUES ($1, $2, $3, 'acme', 'Organization', 'selected', now())`,
      [installationId, tenantId, String(randomInt(1, 2 ** 40))],
    );
    repoId = randomUUID();
    await owner.query(
      `INSERT INTO repo_connections (id, tenant_id, installation_id, external_id, full_name,
         default_branch, updated_at)
       VALUES ($1, $2, $3, $4, 'acme/sfdx', 'main', now())`,
      [repoId, tenantId, installationId, String(randomInt(1, 2 ** 40))],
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
      [
        orgId,
        tenantId,
        `00D${randomBytes(8).toString('hex')}`.slice(0, 18),
        `005${randomBytes(8).toString('hex')}`.slice(0, 18),
        secretId,
      ],
    );
    projectId = randomUUID();
    await owner.query(
      `INSERT INTO projects (id, tenant_id, name, repo_connection_id, release_branch_pattern,
         prod_org_connection_id, mode, policy, updated_at)
       VALUES ($1, $2, 'Acme', $3, 'release/*', $4, 'both',
         '{"version":1,"defaultTestLevel":"RunLocalTests","overrideRoles":["admin"]}', now())`,
      [projectId, tenantId, repoId, orgId],
    );
    db = new Database({ url: appUrl as string });
  });

  afterAll(async () => {
    await db?.close();
    if (owner) {
      for (const table of [
        'release_components',
        'releases',
        'projects',
        'org_connections',
        'vault_secrets',
        'repo_connections',
        'git_installations',
      ]) {
        await owner.query(`DELETE FROM ${table} WHERE tenant_id = $1`, [tenantId]);
      }
      await owner.query('DELETE FROM tenants WHERE id = $1', [tenantId]);
      await owner.end();
    }
  });

  it('saves exactly the components the branch changes, with full commit SHAs', async () => {
    const git = new FakeGit();
    const base = git.commit(BASE_FILES);
    const head = git.commit({
      ...BASE_FILES,
      ...apexClass('AccountService', '2'),
      ...apexClass('ContactService', '2'),
      ...apexClass('LeadService', '2'),
      [`${SRC}/objects/Account/fields/Region__c.field-meta.xml`]: 'region-2',
    });
    git.branches.set('release/1.0', head);
    const id = await release(base.slice(0, 7));

    const builder = new ReleaseManifestBuilder(db, git);
    await expect(builder.build(tenantId, id, 1)).resolves.toBe('ready');
    const { release: row, components } = await reload(id);
    expect(components).toEqual([
      'changed ApexClass:AccountService',
      'changed ApexClass:ContactService',
      'changed ApexClass:LeadService',
      'changed CustomField:Account.Region__c',
    ]);
    expect(row).toMatchObject({
      manifestStatus: 'ready',
      headSha: head,
      baseSha: base,
      componentCount: 4,
      deletedCount: 0,
      manifestError: null,
    });
    expect(row.manifestBuiltAt).not.toBeNull();
    expect(git.opened).toBe(1);
  });

  it('saves deletions as destructive changes, and a new build replaces the list', async () => {
    const git = new FakeGit();
    const base = git.commit(BASE_FILES);
    const withoutOld = without(
      BASE_FILES,
      `${SRC}/classes/OldService.cls`,
      `${SRC}/classes/OldService.cls-meta.xml`,
    );
    git.branches.set('release/1.0', git.commit(withoutOld));
    const id = await release(base);
    const builder = new ReleaseManifestBuilder(db, git);
    await builder.build(tenantId, id, 1);
    expect(await reload(id)).toMatchObject({
      release: { componentCount: 1, deletedCount: 1 },
      components: ['deleted ApexClass:OldService'],
    });

    git.branches.set('release/1.0', git.commit({ ...withoutOld, ...apexClass('NewService') }));
    await bump(id);
    await expect(builder.build(tenantId, id, 2)).resolves.toBe('ready');
    expect((await reload(id)).components).toEqual([
      'added ApexClass:NewService',
      'deleted ApexClass:OldService',
    ]);
  });

  it('explains a missing branch or base commit, by where the base came from', async () => {
    const git = new FakeGit();
    const base = git.commit(BASE_FILES);
    const builder = new ReleaseManifestBuilder(db, git);

    const noBranch = await release(base, { branch: 'release/missing' });
    await expect(builder.build(tenantId, noBranch, 1)).resolves.toBe('failed');
    expect((await reload(noBranch)).release.manifestError).toMatchObject({
      code: 'branch_not_found',
      cause: expect.stringContaining('release/missing'),
    });

    git.branches.set('release/1.0', base);
    const picked = await release('abcdef1');
    await builder.build(tenantId, picked, 1);
    expect((await reload(picked)).release).toMatchObject({
      manifestStatus: 'failed',
      manifestError: { code: 'base_commit_not_found' },
      componentCount: 0,
    });

    const lastDeployed = await release(sha(), { picked: false });
    await builder.build(tenantId, lastDeployed, 1);
    expect((await reload(lastDeployed)).release.manifestError).toMatchObject({
      code: 'last_deployed_commit_not_found',
      fix: expect.stringContaining('pick a base commit'),
    });
  });

  it('explains a release branch without sfdx-project.json', async () => {
    const git = new FakeGit();
    const base = git.commit(BASE_FILES);
    const head = without(BASE_FILES, 'sfdx-project.json');
    git.branches.set('release/1.0', git.commit(head));
    const id = await release(base);
    await new ReleaseManifestBuilder(db, git).build(tenantId, id, 1);
    expect((await reload(id)).release.manifestError).toMatchObject({
      code: 'sfdx_project_missing',
    });
  });

  it('drops a build when a newer one was asked for, before or during it', async () => {
    const git = new FakeGit();
    const base = git.commit(BASE_FILES);
    git.branches.set(
      'release/1.0',
      git.commit({ ...BASE_FILES, ...apexClass('LeadService', '2') }),
    );
    const builder = new ReleaseManifestBuilder(db, git);

    const before = await release(base);
    await bump(before);
    await expect(builder.build(tenantId, before, 1)).resolves.toBe('stale');
    expect(git.opened).toBe(0);

    const during = await release(base);
    git.duringList = () => bump(during).then(() => undefined);
    await expect(builder.build(tenantId, during, 1)).resolves.toBe('stale');
    expect((await reload(during)).release).toMatchObject({
      manifestStatus: 'building',
      headSha: null,
      componentCount: 0,
    });
  });

  it('retries GitHub outages, then records them on the last try', async () => {
    const git = new FakeGit();
    const base = git.commit(BASE_FILES);
    git.failure = new GitProviderError(
      'github_unreachable',
      'GitHub could not be reached.',
      'Try again.',
      true,
    );
    const builder = new ReleaseManifestBuilder(db, git);
    const id = await release(base);
    await expect(builder.build(tenantId, id, 1, { final: false })).rejects.toBeInstanceOf(
      RetryableManifestError,
    );
    expect((await reload(id)).release.manifestStatus).toBe('building');
    await expect(builder.build(tenantId, id, 1, { final: true })).resolves.toBe('failed');
    expect((await reload(id)).release.manifestError).toEqual({
      code: 'github_unreachable',
      cause: 'GitHub could not be reached.',
      fix: 'Try again.',
    });
  });

  it('explains a worker without GitHub credentials or a repository it can no longer read', async () => {
    const id = await release(sha());
    await new ReleaseManifestBuilder(db, null).build(tenantId, id, 1);
    expect((await reload(id)).release.manifestError).toMatchObject({
      code: 'github_not_configured',
    });

    await owner.query(
      `UPDATE repo_connections SET status = 'disabled', disabled_reason = 'removed_from_installation', disabled_at = now() WHERE id = $1`,
      [repoId],
    );
    try {
      const other = await release(sha());
      await new ReleaseManifestBuilder(db, new FakeGit()).build(tenantId, other, 1);
      expect((await reload(other)).release.manifestError).toMatchObject({
        code: 'repository_not_readable',
      });
    } finally {
      await owner.query(
        `UPDATE repo_connections SET status = 'active', disabled_reason = NULL, disabled_at = NULL WHERE id = $1`,
        [repoId],
      );
    }
  });

  it('reports a release that no longer exists', async () => {
    await expect(
      new ReleaseManifestBuilder(db, new FakeGit()).build(tenantId, randomUUID(), 1),
    ).resolves.toBe('gone');
  });
});
