import { randomInt, randomUUID } from 'node:crypto';
import { Database } from '@sfdh/db';
import {
  type GitInstallationInfo,
  type GitProvider,
  GitProviderError,
  type GitRepository,
} from '@sfdh/git-client';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { GitInstallationSyncer, missingAppPermissions, RetryableGitSyncError } from './syncer.js';

const appUrl = process.env.DATABASE_URL;
const ownerUrl = process.env.MIGRATE_DATABASE_URL;
if (process.env.CI && (!appUrl || !ownerUrl)) {
  throw new Error('CI must run the database tests: set DATABASE_URL and MIGRATE_DATABASE_URL.');
}

const ALL_PERMISSIONS = { contents: 'read', metadata: 'read', checks: 'write', statuses: 'write' };

/** A provider answering from mutable state, so a test can change GitHub between syncs. */
class FakeProvider implements GitProvider {
  readonly name = 'github' as const;
  info: GitInstallationInfo | null;
  repos: GitRepository[] = [];
  failure: GitProviderError | null = null;
  /** Runs once, while repositories are being listed (to simulate a webhook arriving mid-sync). */
  duringList: (() => Promise<void>) | null = null;
  listCalls = 0;

  constructor(id: string) {
    this.info = {
      id,
      accountLogin: 'acme',
      accountType: 'Organization',
      repositorySelection: 'selected',
      permissions: { ...ALL_PERMISSIONS },
      suspended: false,
    };
  }

  async getInstallation(): Promise<GitInstallationInfo | null> {
    if (this.failure) throw this.failure;
    return this.info;
  }

  async listRepositories(): Promise<GitRepository[]> {
    this.listCalls += 1;
    const hook = this.duringList;
    this.duringList = null;
    if (hook) await hook();
    return this.repos.map((r) => ({ ...r }));
  }

  openRepository(): never {
    throw new Error('not used by syncs');
  }
}

function installInfo(provider: FakeProvider): GitInstallationInfo {
  if (!provider.info) throw new Error('no installation');
  return provider.info;
}

function repo(id: number, name = `repo-${id}`): GitRepository {
  return { id: String(id), fullName: `acme/${name}`, defaultBranch: 'main', private: true };
}

describe('missingAppPermissions', () => {
  it('accepts write for read and lists what is missing or too weak', () => {
    expect(missingAppPermissions(ALL_PERMISSIONS)).toEqual([]);
    expect(missingAppPermissions({ ...ALL_PERMISSIONS, contents: 'write' })).toEqual([]);
    expect(missingAppPermissions({ metadata: 'read', checks: 'read' })).toEqual([
      'contents:read',
      'checks:write',
      'statuses:write',
    ]);
  });
});

describe.skipIf(!appUrl || !ownerUrl)('GitHub installation sync', () => {
  const tenantId = randomUUID();
  let owner: pg.Client;
  let db: Database;

  async function installation() {
    const externalId = String(randomInt(1, 2 ** 40));
    const row = await db.withTenant(tenantId, (tx) =>
      tx.gitInstallation.create({
        data: {
          tenantId,
          externalId,
          accountLogin: 'acme',
          accountType: 'Organization',
          repositorySelection: 'selected',
        },
      }),
    );
    return { row, provider: new FakeProvider(externalId) };
  }

  const repos = (installationId: string) =>
    db.withTenant(tenantId, (tx) =>
      tx.repoConnection.findMany({ where: { installationId }, orderBy: { externalId: 'asc' } }),
    );
  const reload = (id: string) =>
    db.withTenant(tenantId, (tx) => tx.gitInstallation.findUniqueOrThrow({ where: { id } }));

  beforeAll(async () => {
    owner = new pg.Client({ connectionString: ownerUrl });
    await owner.connect();
    await owner.query(
      `INSERT INTO tenants (id, slug, name, updated_at) VALUES ($1::uuid, $1::text, $1::text, now())`,
      [tenantId],
    );
    db = new Database({ url: appUrl as string });
  });

  afterAll(async () => {
    await db?.close();
    if (owner) {
      for (const table of ['repo_connections', 'git_installations']) {
        await owner.query(`DELETE FROM ${table} WHERE tenant_id = $1`, [tenantId]);
      }
      await owner.query('DELETE FROM tenants WHERE id = $1', [tenantId]);
      await owner.end();
    }
  });

  it('adds the repositories the installation can read', async () => {
    const { row, provider } = await installation();
    provider.repos = [repo(11), { ...repo(12), defaultBranch: 'develop', private: false }];
    const syncer = new GitInstallationSyncer(db, provider);
    await expect(syncer.sync(tenantId, row.id)).resolves.toBe('synced');

    const listed = await repos(row.id);
    expect(listed.map((r) => [r.fullName, r.defaultBranch, r.private, r.status])).toEqual([
      ['acme/repo-11', 'main', true, 'active'],
      ['acme/repo-12', 'develop', false, 'active'],
    ]);
    const after = await reload(row.id);
    expect(after.lastSyncedAt).not.toBeNull();
    expect(after.missingPermissions).toEqual([]);
    expect(after.lastError).toBeNull();
  });

  it('disables repositories removed from the installation and re-enables them when added back', async () => {
    const { row, provider } = await installation();
    provider.repos = [repo(21), repo(22)];
    const syncer = new GitInstallationSyncer(db, provider);
    await syncer.sync(tenantId, row.id);

    provider.repos = [repo(21, 'renamed')];
    await syncer.sync(tenantId, row.id);
    let listed = await repos(row.id);
    expect(listed.map((r) => [r.fullName, r.status, r.disabledReason])).toEqual([
      ['acme/renamed', 'active', null],
      ['acme/repo-22', 'disabled', 'removed_from_installation'],
    ]);

    provider.repos = [repo(21, 'renamed'), repo(22)];
    await syncer.sync(tenantId, row.id);
    listed = await repos(row.id);
    expect(listed.map((r) => [r.status, r.disabledAt])).toEqual([
      ['active', null],
      ['active', null],
    ]);
    // Same rows throughout: projects keep pointing at them.
    expect(listed).toHaveLength(2);
  });

  it('records permissions the installation has not granted', async () => {
    const { row, provider } = await installation();
    provider.info = {
      ...installInfo(provider),
      permissions: { metadata: 'read', checks: 'write' },
    };
    await new GitInstallationSyncer(db, provider).sync(tenantId, row.id);
    expect((await reload(row.id)).missingPermissions).toEqual(['contents:read', 'statuses:write']);
  });

  it('marks an installation GitHub no longer knows as removed and disables its repositories', async () => {
    const { row, provider } = await installation();
    provider.repos = [repo(31)];
    const syncer = new GitInstallationSyncer(db, provider);
    await syncer.sync(tenantId, row.id);

    provider.info = null;
    await expect(syncer.sync(tenantId, row.id)).resolves.toBe('removed');
    expect((await reload(row.id)).status).toBe('removed');
    expect((await repos(row.id)).map((r) => [r.status, r.disabledReason])).toEqual([
      ['disabled', 'installation_removed'],
    ]);
    // Uninstalled is final: a later sync does nothing.
    await expect(syncer.sync(tenantId, row.id)).resolves.toBe('gone');
  });

  it('marks a suspended installation without touching its repositories', async () => {
    const { row, provider } = await installation();
    provider.repos = [repo(41)];
    const syncer = new GitInstallationSyncer(db, provider);
    await syncer.sync(tenantId, row.id);

    provider.info = { ...installInfo(provider), suspended: true };
    const listsBefore = provider.listCalls;
    await expect(syncer.sync(tenantId, row.id)).resolves.toBe('suspended');
    expect(provider.listCalls).toBe(listsBefore);
    expect((await reload(row.id)).status).toBe('suspended');
    expect((await repos(row.id)).map((r) => r.status)).toEqual(['active']);

    provider.info = { ...provider.info, suspended: false };
    await expect(syncer.sync(tenantId, row.id)).resolves.toBe('synced');
    expect((await reload(row.id)).status).toBe('active');
  });

  it('retries temporary problems and records them on the last try', async () => {
    const { row, provider } = await installation();
    provider.failure = new GitProviderError('github_unreachable', 'down', 'later', true);
    const syncer = new GitInstallationSyncer(db, provider);
    await expect(syncer.sync(tenantId, row.id, { final: false })).rejects.toBeInstanceOf(
      RetryableGitSyncError,
    );
    expect((await reload(row.id)).lastError).toBeNull();

    await expect(syncer.sync(tenantId, row.id, { final: true })).resolves.toBe('error');
    expect((await reload(row.id)).lastError).toEqual({
      code: 'github_unreachable',
      cause: 'down',
      fix: 'later',
    });
  });

  it('records that the GitHub App is not configured', async () => {
    const { row } = await installation();
    await expect(new GitInstallationSyncer(db, null).sync(tenantId, row.id)).resolves.toBe('error');
    expect((await reload(row.id)).lastError).toMatchObject({ code: 'github_not_configured' });
  });

  it('starts over when a webhook changes the installation mid-sync, so a stale list never wins', async () => {
    const { row, provider } = await installation();
    provider.repos = [repo(51), repo(52)];
    const syncer = new GitInstallationSyncer(db, provider);
    await syncer.sync(tenantId, row.id);

    // GitHub removes 52; the webhook disables it while a sync that still saw 52 is running.
    provider.repos = [repo(51), repo(52)];
    provider.duringList = async () => {
      provider.repos = [repo(51)];
      await db.withTenant(tenantId, async (tx) => {
        await tx.repoConnection.updateMany({
          where: { installationId: row.id, externalId: '52' },
          data: {
            status: 'disabled',
            disabledReason: 'removed_from_installation',
            disabledAt: new Date(),
          },
        });
        await tx.gitInstallation.update({ where: { id: row.id }, data: { updatedAt: new Date() } });
      });
    };
    await expect(syncer.sync(tenantId, row.id)).resolves.toBe('synced');
    expect(provider.listCalls).toBe(3);
    expect((await repos(row.id)).map((r) => [r.externalId, r.status])).toEqual([
      ['51', 'active'],
      ['52', 'disabled'],
    ]);
  });
});
