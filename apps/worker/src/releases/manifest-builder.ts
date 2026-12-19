import { type Database, Prisma } from '@sfdh/db';
import { type GitProvider, GitProviderError } from '@sfdh/git-client';
import { buildReleaseManifest, ManifestError, type ReleaseManifest } from '@sfdh/sf-client';
import type { ManifestProblem } from '@sfdh/types';

export type ManifestOutcome =
  /** The release no longer exists. */
  | 'gone'
  /** A newer build was requested; this one's result was dropped. */
  | 'stale'
  /** The components are saved. */
  | 'ready'
  /** The problem is on the release. */
  | 'failed';

/** Whether this is the job's last try, so temporary problems are recorded rather than retried. */
export interface BuildAttempt {
  final: boolean;
}

/** Thrown to make the queue retry a temporary problem (GitHub down or rate limited). */
export class RetryableManifestError extends Error {
  constructor(readonly problem: ManifestProblem) {
    super(problem.cause);
    this.name = 'RetryableManifestError';
  }
}

/** Rows per INSERT: 6 columns each, well under Postgres's 65,535 bind parameters. */
const INSERT_CHUNK = 2_000;

const NOT_CONFIGURED: ManifestProblem = {
  code: 'github_not_configured',
  cause: 'The worker has no GitHub App credentials, so it cannot read the release branch.',
  fix: 'Whoever runs this deployment should set GITHUB_APP_ID and GITHUB_APP_PRIVATE_KEY on the worker (see the runbook).',
};

const UNEXPECTED: ManifestProblem = {
  code: 'manifest_build_error',
  cause: 'Something went wrong while working out the release’s components.',
  fix: 'Build again. If it keeps happening, contact support with the release ID.',
};

class Failure extends Error {
  constructor(readonly problem: ManifestProblem) {
    super(problem.cause);
  }
}

/**
 * Builds a release's manifest: reads the base commit and the release branch head from Git (with
 * one installation token for the whole job), works out the components the diff changes, deletions
 * included, and saves them on the release. A build only saves when its generation is still the
 * release's current one, so a "Build again" with another base always wins over an older job.
 */
export class ReleaseManifestBuilder {
  constructor(
    private readonly db: Database,
    private readonly provider: GitProvider | null,
    private readonly log: (message: string) => void = () => {},
    private readonly now: () => Date = () => new Date(),
  ) {}

  async build(
    tenantId: string,
    releaseId: string,
    generation: number,
    attempt: BuildAttempt = { final: true },
  ): Promise<ManifestOutcome> {
    const release = await this.db.withTenant(tenantId, (tx) =>
      tx.release.findUnique({
        where: { id: releaseId },
        select: {
          branch: true,
          baseSha: true,
          baseSource: true,
          manifestGeneration: true,
          project: {
            select: {
              repoConnection: {
                select: {
                  fullName: true,
                  status: true,
                  installation: { select: { externalId: true, status: true } },
                },
              },
            },
          },
        },
      }),
    );
    if (!release) return 'gone';
    if (release.manifestGeneration !== generation) return 'stale';

    const label = `release ${releaseId} (${tenantId}) build ${generation}`;
    try {
      const built = await this.#read(release);
      const saved = await this.#save(tenantId, releaseId, generation, built);
      this.log(
        `${label}: ${saved ? `${built.manifest.components.length} components` : 'stale, dropped'}`,
      );
      return saved ? 'ready' : 'stale';
    } catch (err) {
      const problem = problemOf(err);
      if (problem.retryable && !attempt.final) {
        this.log(`${label}: ${problem.problem.code}, retrying`);
        throw new RetryableManifestError(problem.problem);
      }
      if (problem.problem === UNEXPECTED) {
        this.log(`${label}: unexpected error: ${(err as Error).message}`);
      }
      const saved = await this.#fail(tenantId, releaseId, generation, problem.problem);
      this.log(`${label}: ${saved ? `failed (${problem.problem.code})` : 'stale, dropped'}`);
      return saved ? 'failed' : 'stale';
    }
  }

  async #read(release: {
    branch: string;
    baseSha: string;
    baseSource: 'last_deployed' | 'picked';
    project: {
      repoConnection: {
        fullName: string;
        status: 'active' | 'disabled';
        installation: { externalId: string; status: 'active' | 'suspended' | 'removed' };
      };
    };
  }): Promise<{ headSha: string; baseSha: string; manifest: ReleaseManifest }> {
    const repo = release.project.repoConnection;
    if (!this.provider) throw new Failure(NOT_CONFIGURED);
    if (repo.status !== 'active' || repo.installation.status !== 'active') {
      throw new Failure({
        code: 'repository_not_readable',
        cause: `The GitHub App can no longer read ${repo.fullName}: the repository was removed from the installation, or the app is suspended or uninstalled.`,
        fix: 'Add the repository back to the GitHub App installation (Repositories → Manage on GitHub), then build again.',
      });
    }
    const reader = this.provider.openRepository(repo.installation.externalId, repo.fullName);
    const [headSha, baseSha] = await Promise.all([
      reader.branchHead(release.branch),
      reader.resolveCommit(release.baseSha),
    ]);
    if (!headSha) {
      throw new Failure({
        code: 'branch_not_found',
        cause: `${repo.fullName} has no branch named ${release.branch}.`,
        fix: 'Push the branch to GitHub, or create a new release from a branch that exists.',
      });
    }
    if (!baseSha) {
      throw new Failure(
        release.baseSource === 'picked'
          ? {
              code: 'base_commit_not_found',
              cause: `${repo.fullName} has no commit ${release.baseSha}.`,
              fix: 'Check the commit ID (copy it from GitHub or git log) and build again with the right base commit.',
            }
          : {
              code: 'last_deployed_commit_not_found',
              cause: `The commit production was last deployed from (${release.baseSha.slice(0, 12)}) is no longer in ${repo.fullName}, probably after a force push.`,
              fix: 'Build again and pick a base commit that matches what is in production now.',
            },
      );
    }
    const [base, head, sfdxProject, forceIgnore] = await Promise.all([
      reader.listFiles(baseSha),
      baseSha === headSha ? null : reader.listFiles(headSha),
      reader.readFile(headSha, 'sfdx-project.json'),
      reader.readFile(headSha, '.forceignore'),
    ]);
    const manifest = buildReleaseManifest({ base, head: head ?? base, sfdxProject, forceIgnore });
    return { headSha, baseSha, manifest };
  }

  /** Saves the components if `generation` is still current. False when a newer build was asked for. */
  async #save(
    tenantId: string,
    releaseId: string,
    generation: number,
    { headSha, baseSha, manifest }: { headSha: string; baseSha: string; manifest: ReleaseManifest },
  ): Promise<boolean> {
    const deleted = manifest.components.filter((c) => c.change === 'deleted').length;
    return this.db.withTenant(tenantId, async (tx) => {
      // Locks the row: a new build request waits for this one to commit, then bumps the generation.
      const { count } = await tx.release.updateMany({
        where: { id: releaseId, manifestGeneration: generation },
        data: {
          headSha,
          baseSha,
          manifestStatus: 'ready',
          manifestError: Prisma.DbNull,
          manifestBuiltAt: this.now(),
          componentCount: manifest.components.length,
          deletedCount: deleted,
          unresolvedFiles: manifest.unresolved as unknown as Prisma.InputJsonValue,
          unresolvedCount: manifest.unresolvedCount,
          sourceApiVersion: manifest.sourceApiVersion,
        },
      });
      if (count === 0) return false;
      await tx.releaseComponent.deleteMany({ where: { releaseId } });
      for (let i = 0; i < manifest.components.length; i += INSERT_CHUNK) {
        await tx.releaseComponent.createMany({
          data: manifest.components.slice(i, i + INSERT_CHUNK).map((component) => ({
            tenantId,
            releaseId,
            type: component.type,
            fullName: component.fullName,
            change: component.change,
            paths: component.paths,
          })),
        });
      }
      return true;
    });
  }

  async #fail(
    tenantId: string,
    releaseId: string,
    generation: number,
    problem: ManifestProblem,
  ): Promise<boolean> {
    return this.db.withTenant(tenantId, async (tx) => {
      const { count } = await tx.release.updateMany({
        where: { id: releaseId, manifestGeneration: generation },
        data: {
          manifestStatus: 'failed',
          manifestError: { ...problem } as Prisma.InputJsonValue,
          componentCount: 0,
          deletedCount: 0,
          unresolvedFiles: [],
          unresolvedCount: 0,
        },
      });
      if (count === 0) return false;
      await tx.releaseComponent.deleteMany({ where: { releaseId } });
      return true;
    });
  }
}

function problemOf(err: unknown): { problem: ManifestProblem; retryable: boolean } {
  if (err instanceof Failure) return { problem: err.problem, retryable: false };
  if (err instanceof ManifestError) return { problem: err.problem, retryable: false };
  if (err instanceof GitProviderError) {
    return {
      problem: { code: err.code, cause: err.cause, fix: err.fix },
      retryable: err.retryable,
    };
  }
  // Database or network trouble outside GitHub: worth another try before reporting it.
  return { problem: UNEXPECTED, retryable: true };
}
