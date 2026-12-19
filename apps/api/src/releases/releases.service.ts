import { Inject, Injectable, Logger } from '@nestjs/common';
import { Database, Prisma, type TenantTx } from '@sfdh/db';
import {
  type BaseSource,
  branchMatchesPattern,
  type ComponentChange,
  type ManifestProblem,
  type ManifestStatus,
  type Permission,
  type ReleaseState,
  type UnresolvedFile,
} from '@sfdh/types';
import { AuditService } from '../audit/audit.service.js';
import type { Principal } from '../auth/principal.js';
import { ProjectAccessService, visibleProjectsWhere } from '../auth/project-access.service.js';
import { AppError } from '../errors/app-error.js';
import { MANIFEST_QUEUE, type ManifestQueue } from './manifest-queue.js';
import {
  type ComponentProdDto,
  componentProdDetails,
  componentRef,
  latestProdRetrieval,
  type ProdRetrievalDto,
  toProdRetrievalDto,
} from './prod-retrievals.service.js';
import type { CreateReleaseInput, RebuildManifestInput } from './releases.schemas.js';

/** What every list row and the release page show about the manifest. */
export interface ReleaseManifestSummaryDto {
  status: ManifestStatus;
  componentCount: number;
  /** Components in the destructive changes list. */
  deletedCount: number;
}

export interface ReleaseSummaryDto {
  id: string;
  projectId: string;
  projectName: string;
  branch: string;
  /** The branch head the manifest was built from; null until the first build reads it. */
  commitSha: string | null;
  state: ReleaseState;
  /** Display name, or email when the user has no name. */
  createdBy: string;
  createdById: string | null;
  /** Null until approvals exist. */
  approvedBy: string | null;
  /** Null until checks have run. */
  findingCounts: { pass: number; warning: number; blocker: number } | null;
  manifest: ReleaseManifestSummaryDto;
  createdAt: string;
  updatedAt: string;
}

export interface ReleaseManifestDto extends ReleaseManifestSummaryDto {
  /** Why the last build failed; null otherwise. */
  error: ManifestProblem | null;
  builtAt: string | null;
  /** Component counts per metadata type, by type name. */
  types: { type: string; count: number }[];
  /** Changed files the app could not name (at most 50; `unresolvedCount` has the total). */
  unresolvedFiles: UnresolvedFile[];
  unresolvedCount: number;
  sourceApiVersion: string | null;
}

export interface ReleaseDetailDto extends Omit<ReleaseSummaryDto, 'manifest'> {
  /** The commit the release is compared with. Full once a build has resolved it. */
  baseSha: string;
  baseSource: BaseSource;
  /** Null until checks have run. */
  latestCheckRun: null;
  manifest: ReleaseManifestDto;
  /** The latest retrieval of the components from production; null before the first. */
  prodRetrieval: ProdRetrievalDto | null;
  /** What the signed-in user may do in the release's project (`releases.create` allows Build again). */
  permissions: Permission[];
}

export interface ReleaseComponentDto {
  type: string;
  fullName: string;
  change: ComponentChange;
  paths: string[];
  /** The component in production, from the latest finished retrieval of this build; null without one. */
  prod: ComponentProdDto | null;
}

const SUMMARY_SELECT = {
  id: true,
  projectId: true,
  branch: true,
  headSha: true,
  state: true,
  manifestStatus: true,
  componentCount: true,
  deletedCount: true,
  createdById: true,
  createdAt: true,
  updatedAt: true,
  project: { select: { name: true } },
  createdBy: { select: { name: true, email: true } },
} as const satisfies Prisma.ReleaseSelect;

const DETAIL_SELECT = {
  ...SUMMARY_SELECT,
  baseSha: true,
  baseSource: true,
  manifestError: true,
  manifestBuiltAt: true,
  unresolvedFiles: true,
  unresolvedCount: true,
  sourceApiVersion: true,
  manifestGeneration: true,
} as const satisfies Prisma.ReleaseSelect;

type SummaryRow = Prisma.ReleaseGetPayload<{ select: typeof SUMMARY_SELECT }>;
type DetailRow = Prisma.ReleaseGetPayload<{ select: typeof DETAIL_SELECT }>;

export function toReleaseSummaryDto(row: SummaryRow): ReleaseSummaryDto {
  return {
    id: row.id,
    projectId: row.projectId,
    projectName: row.project.name,
    branch: row.branch,
    commitSha: row.headSha,
    state: row.state,
    createdBy: row.createdBy ? (row.createdBy.name ?? row.createdBy.email) : 'A removed user',
    createdById: row.createdById,
    approvedBy: null,
    findingCounts: null,
    manifest: {
      status: row.manifestStatus,
      componentCount: row.componentCount,
      deletedCount: row.deletedCount,
    },
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function toReleaseDetailDto(
  row: DetailRow,
  types: { type: string; count: number }[],
  retrieval: ProdRetrievalDto | null,
  permissions: Permission[],
): ReleaseDetailDto {
  const summary = toReleaseSummaryDto(row);
  return {
    ...summary,
    baseSha: row.baseSha,
    baseSource: row.baseSource,
    latestCheckRun: null,
    manifest: {
      ...summary.manifest,
      error: (row.manifestError as ManifestProblem | null) ?? null,
      builtAt: row.manifestBuiltAt?.toISOString() ?? null,
      types: row.manifestStatus === 'ready' ? types : [],
      unresolvedFiles: row.unresolvedFiles as unknown as UnresolvedFile[],
      unresolvedCount: row.unresolvedCount,
      sourceApiVersion: row.sourceApiVersion,
    },
    prodRetrieval: retrieval,
    permissions,
  };
}

/** Opaque component cursor: the (type, full name) of the last row of the previous page. */
function encodeComponentCursor(type: string, fullName: string): string {
  return Buffer.from(JSON.stringify([type, fullName]), 'utf8').toString('base64url');
}

function decodeComponentCursor(cursor: string): [string, string] {
  try {
    const value: unknown = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
    if (
      Array.isArray(value) &&
      value.length === 2 &&
      typeof value[0] === 'string' &&
      typeof value[1] === 'string'
    ) {
      return [value[0], value[1]];
    }
  } catch {
    // Falls through to the explained error.
  }
  throw new AppError(
    400,
    'invalid_cursor',
    'The cursor is not valid.',
    'Use the nextCursor value from the previous page exactly as returned, or start again without a cursor.',
  );
}

const QUEUE_FAILED: ManifestProblem = {
  code: 'manifest_build_unavailable',
  cause:
    'Working out the release’s components could not be started because the job queue was not reachable.',
  fix: 'Choose Build again in a few minutes.',
};

/**
 * Releases: a release branch of a project, compared with a base commit. Creating one (or asking
 * for a new build) saves the request and queues a manifest build; the worker reads GitHub.
 */
@Injectable()
export class ReleasesService {
  readonly #logger = new Logger('Releases');

  constructor(
    @Inject(Database) private readonly db: Database,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(MANIFEST_QUEUE) private readonly queue: ManifestQueue,
    @Inject(ProjectAccessService) private readonly projectAccess: ProjectAccessService,
  ) {}

  /** The route is a project route: the guard has checked `releases.create` in this project. */
  async create(
    principal: Principal,
    projectId: string,
    input: CreateReleaseInput,
  ): Promise<ReleaseDetailDto> {
    const { tenantId } = principal;
    const id = await this.db.withTenant(tenantId, async (tx) => {
      const project = await tx.project.findUnique({
        where: { id: projectId },
        select: {
          id: true,
          name: true,
          releaseBranchPattern: true,
          lastDeployedCommitSha: true,
          repoConnection: {
            select: { fullName: true, status: true, installation: { select: { status: true } } },
          },
        },
      });
      if (!project) throw AppError.notFound('The project');
      if (!branchMatchesPattern(project.releaseBranchPattern, input.branch)) {
        throw new AppError(
          400,
          'not_a_release_branch',
          `${input.branch} is not a release branch of ${project.name}: release branches match ${project.releaseBranchPattern}.`,
          'Pick a branch that matches the pattern, or ask a release manager to change the release branch pattern in the project’s settings.',
        );
      }
      const repo = project.repoConnection;
      if (repo.status !== 'active' || repo.installation.status !== 'active') {
        throw AppError.conflict(
          `The GitHub App can no longer read ${repo.fullName}, so the release’s components cannot be worked out.`,
          'Add the repository back to the GitHub App installation (Repositories → Manage on GitHub), then create the release.',
        );
      }
      const baseSha = input.baseSha ?? project.lastDeployedCommitSha;
      if (!baseSha) {
        throw new AppError(
          400,
          'base_commit_required',
          `${project.name} has not been deployed through the app yet, so there is no last deployed commit to compare the release with.`,
          'Enter a base commit: the commit production matches now, for example the one you last deployed by hand. Only changes after it go into the release.',
        );
      }
      const baseSource: BaseSource = input.baseSha ? 'picked' : 'last_deployed';
      const row = await tx.release.create({
        data: {
          tenantId,
          projectId: project.id,
          branch: input.branch,
          baseSha,
          baseSource,
          createdById: principal.userId,
        },
        select: { id: true },
      });
      await this.audit.record(tx, {
        tenantId,
        action: 'release.created',
        actor: { type: 'user', id: principal.userId, email: principal.email },
        target: { type: 'release', id: row.id, label: `${project.name} · ${input.branch}` },
        after: { branch: input.branch, baseSha, baseSource },
        metadata: { projectId: project.id, projectName: project.name },
        request: principal.request,
      });
      return row.id;
    });
    await this.#enqueue(tenantId, id, 1);
    return this.get(principal, id);
  }

  /** Builds the manifest again: after new commits, after a failure, or with another base commit. */
  async rebuild(
    principal: Principal,
    id: string,
    input: RebuildManifestInput,
  ): Promise<ReleaseDetailDto> {
    const { tenantId } = principal;
    const projectId = await this.#visibleProjectId(principal, id);
    const grant = await this.projectAccess.grant(principal, projectId);
    if (!grant) throw AppError.notFound('The release');
    if (!grant.permissions.includes('releases.create')) {
      throw AppError.forbidden(
        'Your role in this release’s project cannot build releases.',
        'Ask a release manager or developer of the project to build it again, or an admin for a role that can.',
      );
    }
    const generation = await this.db.withTenant(tenantId, async (tx) => {
      const release = await tx.release.findUnique({
        where: { id },
        select: {
          state: true,
          branch: true,
          baseSha: true,
          baseSource: true,
          project: { select: { name: true, lastDeployedCommitSha: true } },
        },
      });
      if (!release) throw AppError.notFound('The release');
      if (release.state !== 'draft') {
        throw AppError.conflict(
          'The release’s components can only change while it is a draft; this one is past that.',
          'Create a new release from the branch to ship further changes.',
        );
      }
      const lastDeployed = release.project.lastDeployedCommitSha;
      let baseSha = release.baseSha;
      let baseSource = release.baseSource;
      if (input.baseSha) {
        baseSha = input.baseSha;
        baseSource = 'picked';
      } else if (baseSource === 'last_deployed' && lastDeployed) {
        // Production may have been deployed since: compare with what it runs now.
        baseSha = lastDeployed;
      }
      const updated = await tx.release.update({
        where: { id },
        data: {
          baseSha,
          baseSource,
          manifestStatus: 'building',
          manifestError: Prisma.DbNull,
          manifestGeneration: { increment: 1 },
        },
        select: { manifestGeneration: true },
      });
      if (!sameCommit(baseSha, release.baseSha)) {
        await this.audit.record(tx, {
          tenantId,
          action: 'release.base_changed',
          actor: { type: 'user', id: principal.userId, email: principal.email },
          target: { type: 'release', id, label: `${release.project.name} · ${release.branch}` },
          before: { baseSha: release.baseSha, baseSource: release.baseSource },
          after: { baseSha, baseSource },
          request: principal.request,
        });
      }
      return updated.manifestGeneration;
    });
    await this.#enqueue(tenantId, id, generation);
    return this.get(principal, id);
  }

  async list(
    principal: Principal,
    filter: { projectId?: string | undefined },
    page: { limit: number; cursor?: string | undefined },
  ): Promise<{ releases: ReleaseSummaryDto[]; nextCursor: string | null }> {
    const rows = await this.db.withTenant(principal.tenantId, (tx) =>
      tx.release.findMany({
        where: {
          project: visibleProjectsWhere(principal),
          ...(filter.projectId && { projectId: filter.projectId }),
          // IDs are UUIDv7: smaller is older, so the next page starts below the last ID.
          ...(page.cursor && { id: { lt: page.cursor } }),
        },
        orderBy: { id: 'desc' },
        take: page.limit + 1,
        select: SUMMARY_SELECT,
      }),
    );
    const more = rows.length > page.limit;
    const items = more ? rows.slice(0, page.limit) : rows;
    return {
      releases: items.map(toReleaseSummaryDto),
      nextCursor: more ? (items.at(-1)?.id ?? null) : null,
    };
  }

  async get(principal: Principal, id: string): Promise<ReleaseDetailDto> {
    const { row, types, retrieval } = await this.db.withTenant(principal.tenantId, async (tx) => {
      const found = await tx.release.findFirst({
        where: { id, project: visibleProjectsWhere(principal) },
        select: DETAIL_SELECT,
      });
      if (!found) throw AppError.notFound('The release');
      const [counts, latest] = await Promise.all([
        found.manifestStatus === 'ready' ? typeCounts(tx, id) : [],
        latestProdRetrieval(tx, id),
      ]);
      return {
        row: found,
        types: counts,
        retrieval: latest && toProdRetrievalDto(latest, found.manifestGeneration),
      };
    });
    // No query for users with every project; one indexed lookup for users limited to some.
    const grant = await this.projectAccess.grant(principal, row.projectId);
    if (!grant) throw AppError.notFound('The release');
    return toReleaseDetailDto(row, types, retrieval, grant.permissions);
  }

  /** The release's project, or "not found" when the user can't see that project. */
  async #visibleProjectId(principal: Principal, id: string): Promise<string> {
    const release = await this.db.withTenant(principal.tenantId, (tx) =>
      tx.release.findFirst({
        where: { id, project: visibleProjectsWhere(principal) },
        select: { projectId: true },
      }),
    );
    if (!release) throw AppError.notFound('The release');
    return release.projectId;
  }

  async components(
    principal: Principal,
    id: string,
    query: {
      type?: string | undefined;
      change?: ComponentChange | undefined;
      limit: number;
      cursor?: string | undefined;
    },
  ): Promise<{ components: ReleaseComponentDto[]; nextCursor: string | null }> {
    const after = query.cursor ? decodeComponentCursor(query.cursor) : null;
    const { rows, prod } = await this.db.withTenant(principal.tenantId, async (tx) => {
      const release = await tx.release.findFirst({
        where: { id, project: visibleProjectsWhere(principal) },
        select: { id: true, manifestGeneration: true },
      });
      if (!release) throw AppError.notFound('The release');
      const page = await tx.releaseComponent.findMany({
        where: {
          releaseId: id,
          ...(query.type && { type: query.type }),
          ...(query.change && { change: query.change }),
          ...(after && {
            OR: [{ type: { gt: after[0] } }, { type: after[0], fullName: { gt: after[1] } }],
          }),
        },
        orderBy: [{ type: 'asc' }, { fullName: 'asc' }],
        take: query.limit + 1,
        select: { type: true, fullName: true, change: true, paths: true },
      });
      const shown = page.slice(0, query.limit);
      return {
        rows: page,
        prod: await componentProdDetails(tx, id, release.manifestGeneration, shown),
      };
    });
    const more = rows.length > query.limit;
    const items = more ? rows.slice(0, query.limit) : rows;
    const last = items.at(-1);
    return {
      components: items.map((c) => ({
        ...c,
        prod: prod.get(componentRef(c.type, c.fullName)) ?? null,
      })),
      nextCursor: more && last ? encodeComponentCursor(last.type, last.fullName) : null,
    };
  }

  /**
   * Queues the build. The release is already saved, so a queue outage is recorded on it (with
   * Build again as the next step) instead of failing the request.
   */
  async #enqueue(tenantId: string, releaseId: string, generation: number): Promise<void> {
    try {
      await this.queue.enqueue({ tenantId, releaseId, generation });
    } catch (err) {
      this.#logger.warn(`release ${releaseId}: build ${generation} not queued`);
      await this.db.withTenant(tenantId, (tx) =>
        tx.release.updateMany({
          where: { id: releaseId, manifestGeneration: generation },
          data: {
            manifestStatus: 'failed',
            manifestError: { ...QUEUE_FAILED } as Prisma.InputJsonValue,
          },
        }),
      );
      if (!(err instanceof AppError)) throw err;
    }
  }
}

function sameCommit(a: string, b: string): boolean {
  return a.startsWith(b) || b.startsWith(a);
}

/** Uses the (release_id, type, full_name) primary key: one index scan, no table sort. */
async function typeCounts(tx: TenantTx, releaseId: string) {
  const groups = await tx.releaseComponent.groupBy({
    by: ['type'],
    where: { releaseId },
    _count: { _all: true },
    orderBy: { type: 'asc' },
  });
  return groups.map((group) => ({ type: group.type, count: group._count._all }));
}
