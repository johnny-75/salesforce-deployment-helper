import { type Database, type GitInstallation, Prisma } from '@sfdh/db';
import {
  type GitInstallationInfo,
  type GitProvider,
  GitProviderError,
  type GitRepository,
} from '@sfdh/git-client';
import { GITHUB_APP_PERMISSIONS, type GitConnectionProblem } from '@sfdh/types';

export type GitSyncOutcome =
  /** The installation no longer exists in the app, or was already uninstalled. */
  | 'gone'
  /** Repositories listed and reconciled. */
  | 'synced'
  /** Suspended on GitHub; repositories left as they were. */
  | 'suspended'
  /** GitHub no longer knows the installation: marked removed, repositories disabled. */
  | 'removed'
  /** Could not sync; the problem is on the installation. */
  | 'error';

/** Whether this is the job's last try, so temporary problems are recorded rather than retried. */
export interface SyncAttempt {
  final: boolean;
}

const NOT_CONFIGURED: GitConnectionProblem = {
  code: 'github_not_configured',
  cause: 'The worker has no GitHub App credentials, so it cannot read repositories.',
  fix: 'Whoever runs this deployment should set GITHUB_APP_ID and GITHUB_APP_PRIVATE_KEY on the worker (see the runbook).',
};

/** Thrown to make the queue retry a temporary problem. */
export class RetryableGitSyncError extends Error {
  constructor(readonly problem: GitConnectionProblem) {
    super(problem.cause);
    this.name = 'RetryableGitSyncError';
  }
}

/** How often a sync re-reads GitHub when a webhook changed the installation while it ran. */
const MAX_RACES = 3;

const LEVEL = { read: 1, write: 2, admin: 3 } as const;

/** Required permissions the installation has not granted, as `name:level`. */
export function missingAppPermissions(granted: Record<string, string>): string[] {
  return Object.entries(GITHUB_APP_PERMISSIONS)
    .filter(([name, needed]) => {
      const have = LEVEL[granted[name] as keyof typeof LEVEL] ?? 0;
      return have < LEVEL[needed];
    })
    .map(([name, needed]) => `${name}:${needed}`);
}

/**
 * Syncs a GitHub App installation: reads it as the app, lists the repositories it can read with a
 * short-lived installation token (never stored), and makes the workspace's repository list match.
 * Repositories no longer in the installation are disabled, never deleted.
 */
export class GitInstallationSyncer {
  constructor(
    private readonly db: Database,
    private readonly provider: GitProvider | null,
    private readonly log: (message: string) => void = () => {},
    private readonly now: () => Date = () => new Date(),
  ) {}

  async sync(
    tenantId: string,
    gitInstallationId: string,
    attempt: SyncAttempt = { final: true },
  ): Promise<GitSyncOutcome> {
    for (let race = 0; race < MAX_RACES; race += 1) {
      const outcome = await this.#syncOnce(tenantId, gitInstallationId, attempt);
      if (outcome !== 'raced') return outcome;
      this.log(`git installation ${gitInstallationId} (${tenantId}): changed during sync; again`);
    }
    // Still changing: let the queue try later rather than write a stale list.
    throw new RetryableGitSyncError({
      code: 'installation_busy',
      cause: 'The installation kept changing while its repositories were being read.',
      fix: 'Wait a minute and click Sync again.',
    });
  }

  async #syncOnce(
    tenantId: string,
    id: string,
    attempt: SyncAttempt,
  ): Promise<GitSyncOutcome | 'raced'> {
    const row = await this.db.withTenant(tenantId, (tx) =>
      tx.gitInstallation.findUnique({ where: { id } }),
    );
    if (!row || row.status === 'removed') return 'gone';
    if (!this.provider) return this.#fail(row, NOT_CONFIGURED);

    let info: GitInstallationInfo | null;
    let repos: GitRepository[] = [];
    try {
      info = await this.provider.getInstallation(row.externalId);
      if (info && !info.suspended) repos = await this.provider.listRepositories(row.externalId);
    } catch (err) {
      if (!(err instanceof GitProviderError)) throw err;
      this.log(`git installation ${row.id} (${tenantId}): sync failed: ${err.code}`);
      const problem = { code: err.code, cause: err.cause, fix: err.fix };
      if (err.retryable && !attempt.final) throw new RetryableGitSyncError(problem);
      return this.#fail(row, problem);
    }

    return this.db.withTenant(tenantId, async (tx) => {
      // Claims the row as it was read: a webhook that changed it meanwhile makes this sync start over.
      const base = { where: { id: row.id, updatedAt: row.updatedAt } };
      const now = this.now();
      if (!info) {
        const { count } = await tx.gitInstallation.updateMany({
          ...base,
          data: { status: 'removed', lastSyncedAt: now, lastError: Prisma.DbNull },
        });
        if (count === 0) return 'raced';
        await tx.repoConnection.updateMany({
          where: { installationId: row.id, status: 'active' },
          data: { status: 'disabled', disabledReason: 'installation_removed', disabledAt: now },
        });
        this.log(`git installation ${row.id} (${tenantId}): gone on GitHub; marked removed`);
        return 'removed';
      }
      const fields = {
        accountLogin: info.accountLogin || row.accountLogin,
        accountType: info.accountType,
        repositorySelection: info.repositorySelection,
        missingPermissions: missingAppPermissions(info.permissions),
        lastError: Prisma.DbNull,
        lastSyncedAt: now,
      };
      if (info.suspended) {
        const { count } = await tx.gitInstallation.updateMany({
          ...base,
          data: { ...fields, status: 'suspended' },
        });
        return count === 0 ? 'raced' : 'suspended';
      }
      const { count } = await tx.gitInstallation.updateMany({
        ...base,
        data: { ...fields, status: 'active' },
      });
      if (count === 0) return 'raced';

      const existing = await tx.repoConnection.findMany({ where: { installationId: row.id } });
      const byExternalId = new Map(existing.map((r) => [r.externalId, r]));
      const listed = new Set<string>();
      let added = 0;
      for (const repo of repos) {
        listed.add(repo.id);
        const known = byExternalId.get(repo.id);
        if (!known) {
          await tx.repoConnection.create({
            data: {
              tenantId,
              installationId: row.id,
              externalId: repo.id,
              fullName: repo.fullName,
              defaultBranch: repo.defaultBranch,
              private: repo.private,
            },
          });
          added += 1;
          continue;
        }
        if (
          known.status !== 'active' ||
          known.fullName !== repo.fullName ||
          known.defaultBranch !== repo.defaultBranch ||
          known.private !== repo.private
        ) {
          await tx.repoConnection.update({
            where: { id: known.id },
            data: {
              fullName: repo.fullName,
              defaultBranch: repo.defaultBranch,
              private: repo.private,
              status: 'active',
              disabledReason: null,
              disabledAt: null,
            },
          });
        }
      }
      const gone = existing.filter((r) => r.status === 'active' && !listed.has(r.externalId));
      if (gone.length > 0) {
        await tx.repoConnection.updateMany({
          where: { id: { in: gone.map((r) => r.id) } },
          data: {
            status: 'disabled',
            disabledReason: 'removed_from_installation',
            disabledAt: now,
          },
        });
      }
      this.log(
        `git installation ${row.id} (${tenantId}): ${repos.length} repositories (${added} new, ${gone.length} disabled)`,
      );
      return 'synced';
    });
  }

  async #fail(row: GitInstallation, problem: GitConnectionProblem): Promise<GitSyncOutcome> {
    const { code, cause, fix } = problem;
    await this.db.withTenant(row.tenantId, (tx) =>
      tx.gitInstallation.updateMany({
        where: { id: row.id, status: { not: 'removed' } },
        data: { lastError: { code, cause, fix }, lastSyncedAt: this.now() },
      }),
    );
    return 'error';
  }
}
