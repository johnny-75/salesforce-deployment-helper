import { Inject, Injectable, Logger } from '@nestjs/common';
import { Database, Prisma, type TenantTx } from '@sfdh/db';
import {
  ACTIVE_PROD_RETRIEVAL_STATUSES,
  type ProdRetrievalProblem,
  type ProdRetrievalStatus,
  projectApiVersion,
  RETRIEVE_BATCH_LIMIT,
} from '@sfdh/types';
import { AuditService } from '../audit/audit.service.js';
import type { Principal } from '../auth/principal.js';
import { ProjectAccessService, visibleProjectsWhere } from '../auth/project-access.service.js';
import { AppError } from '../errors/app-error.js';
import { isUniqueViolation } from '../errors/prisma-errors.js';
import { PROD_RETRIEVAL_JOB_QUEUE, type ProdRetrievalQueue } from './prod-retrieval-queue.js';

/** A release's latest retrieval of its components from production, as the release page shows it. */
export interface ProdRetrievalDto {
  id: string;
  status: ProdRetrievalStatus;
  /** True when the release's components were built again since: retrieve again for the new list. */
  stale: boolean;
  apiVersion: string;
  componentCount: number;
  batchCount: number;
  batchesStored: number;
  /** Components found in production, missing there (new in the release), and not knowable. */
  inProdCount: number;
  notInProdCount: number;
  unknownCount: number;
  /** Why it is waiting (the org's API requests are low); null unless paused. */
  pausedReason: ProdRetrievalProblem | null;
  /** When a paused retrieval looks at the org's API requests again. */
  resumeAt: string | null;
  error: ProdRetrievalProblem | null;
  /** Display name, or email when the user has no name. */
  requestedBy: string;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
}

/** A release component's production details, from the latest finished retrieval of this build. */
export interface ComponentProdDto {
  /** Null when the app could not tell (Salesforce cannot list the type). */
  inProd: boolean | null;
  lastModifiedBy: string | null;
  lastModifiedAt: string | null;
}

export const PROD_RETRIEVAL_SELECT = {
  id: true,
  status: true,
  manifestGeneration: true,
  apiVersion: true,
  componentCount: true,
  batchCount: true,
  batchesStored: true,
  inProdCount: true,
  notInProdCount: true,
  unknownCount: true,
  pausedReason: true,
  resumeAt: true,
  error: true,
  createdAt: true,
  startedAt: true,
  finishedAt: true,
  requestedBy: { select: { name: true, email: true } },
} as const satisfies Prisma.ProdRetrievalSelect;

type RetrievalRow = Prisma.ProdRetrievalGetPayload<{ select: typeof PROD_RETRIEVAL_SELECT }>;

export function toProdRetrievalDto(
  row: RetrievalRow,
  manifestGeneration: number,
): ProdRetrievalDto {
  return {
    id: row.id,
    status: row.status,
    stale: row.manifestGeneration !== manifestGeneration,
    apiVersion: row.apiVersion,
    componentCount: row.componentCount,
    batchCount: row.batchCount,
    batchesStored: row.batchesStored,
    inProdCount: row.inProdCount,
    notInProdCount: row.notInProdCount,
    unknownCount: row.unknownCount,
    pausedReason:
      row.status === 'paused' ? (row.pausedReason as ProdRetrievalProblem | null) : null,
    resumeAt: row.status === 'paused' ? (row.resumeAt?.toISOString() ?? null) : null,
    error: (row.error as ProdRetrievalProblem | null) ?? null,
    requestedBy: row.requestedBy
      ? (row.requestedBy.name ?? row.requestedBy.email)
      : 'A removed user',
    createdAt: row.createdAt.toISOString(),
    startedAt: row.startedAt?.toISOString() ?? null,
    finishedAt: row.finishedAt?.toISOString() ?? null,
  };
}

/** The release's newest retrieval (one indexed lookup on release_id, id desc). */
export function latestProdRetrieval(tx: TenantTx, releaseId: string) {
  return tx.prodRetrieval.findFirst({
    where: { releaseId },
    orderBy: { id: 'desc' },
    select: PROD_RETRIEVAL_SELECT,
  });
}

/**
 * Production details for a page of components: from the newest finished retrieval of the
 * release's current build, or none. Two indexed queries, whatever the page size.
 */
export async function componentProdDetails(
  tx: TenantTx,
  releaseId: string,
  manifestGeneration: number,
  components: readonly { type: string; fullName: string }[],
): Promise<Map<string, ComponentProdDto>> {
  const details = new Map<string, ComponentProdDto>();
  if (components.length === 0) return details;
  const retrieval = await tx.prodRetrieval.findFirst({
    where: { releaseId, status: 'ready', manifestGeneration },
    orderBy: { id: 'desc' },
    select: { id: true },
  });
  if (!retrieval) return details;
  const rows = await tx.prodRetrievalComponent.findMany({
    where: {
      retrievalId: retrieval.id,
      OR: components.map((c) => ({ type: c.type, fullName: c.fullName })),
    },
    select: {
      type: true,
      fullName: true,
      inProd: true,
      lastModifiedByName: true,
      lastModifiedAt: true,
    },
  });
  for (const row of rows) {
    details.set(componentRef(row.type, row.fullName), {
      inProd: row.inProd,
      lastModifiedBy: row.lastModifiedByName,
      lastModifiedAt: row.lastModifiedAt?.toISOString() ?? null,
    });
  }
  return details;
}

export const componentRef = (type: string, fullName: string) => `${type}:${fullName}`;

const QUEUE_FAILED: ProdRetrievalProblem = {
  code: 'prod_retrieval_unavailable',
  cause:
    'Retrieving the components from production could not be started because the job queue was not reachable.',
  fix: 'Choose Retrieve again in a few minutes.',
};

/**
 * Retrieving a release's components from its project's production org. Starting one saves the
 * request (with one batch row per 10,000 components) and queues it; the worker calls Salesforce.
 */
@Injectable()
export class ProdRetrievalsService {
  readonly #logger = new Logger('ProdRetrievals');

  constructor(
    @Inject(Database) private readonly db: Database,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(PROD_RETRIEVAL_JOB_QUEUE) private readonly queue: ProdRetrievalQueue,
    @Inject(ProjectAccessService) private readonly projectAccess: ProjectAccessService,
  ) {}

  /** Starts a retrieval, or returns the one already running for the release. */
  async start(principal: Principal, releaseId: string): Promise<ProdRetrievalDto> {
    const { tenantId } = principal;
    const release = await this.db.withTenant(tenantId, (tx) =>
      tx.release.findFirst({
        where: { id: releaseId, project: visibleProjectsWhere(principal) },
        select: {
          projectId: true,
          branch: true,
          manifestStatus: true,
          manifestGeneration: true,
          componentCount: true,
          project: {
            select: {
              name: true,
              apiVersion: true,
              prodOrg: {
                select: {
                  id: true,
                  orgName: true,
                  sfOrgId: true,
                  status: true,
                  refreshTokenSecretId: true,
                  maxApiVersion: true,
                },
              },
            },
          },
        },
      }),
    );
    if (!release) throw AppError.notFound('The release');
    const grant = await this.projectAccess.grant(principal, release.projectId);
    if (!grant) throw AppError.notFound('The release');
    if (!grant.permissions.includes('checks.run')) {
      throw AppError.forbidden(
        'Your role in this release’s project cannot run checks, so it cannot retrieve the components from production.',
        'Ask a release manager or developer of the project to retrieve them, or an admin for a role that can.',
      );
    }
    if (release.manifestStatus !== 'ready') {
      throw new AppError(
        409,
        'manifest_not_ready',
        release.manifestStatus === 'building'
          ? 'The release’s components are still being worked out, so the app does not know yet what to retrieve.'
          : 'The release’s components could not be worked out, so the app does not know what to retrieve.',
        release.manifestStatus === 'building'
          ? 'Wait until the components are listed on the release, then choose Retrieve from production.'
          : 'Fix the problem shown under Components and choose Build again, then retrieve.',
      );
    }
    if (release.componentCount === 0) {
      throw new AppError(
        409,
        'nothing_to_retrieve',
        'The release changes no components, so there is nothing to retrieve from production.',
        'Push metadata changes to the release branch and choose Build again.',
      );
    }
    const { prodOrg } = release.project;
    if (!prodOrg.refreshTokenSecretId || prodOrg.status === 'disconnected') {
      throw new AppError(
        409,
        'org_not_connected',
        `The project’s production org (${prodOrg.orgName ?? prodOrg.sfOrgId}) is not connected.`,
        'Ask a workspace admin to connect it again on the Salesforce orgs page, then retrieve.',
      );
    }

    const batchCount = Math.ceil(release.componentCount / RETRIEVE_BATCH_LIMIT);
    const created = await this.#create(principal, releaseId, {
      orgConnectionId: prodOrg.id,
      manifestGeneration: release.manifestGeneration,
      apiVersion: projectApiVersion(release.project, prodOrg),
      componentCount: release.componentCount,
      batchCount,
      label: `${release.project.name} · ${release.branch}`,
      projectId: release.projectId,
    });
    if (created.isNew) await this.#enqueue(tenantId, created.id);
    return this.#dto(tenantId, created.id, release.manifestGeneration);
  }

  async #create(
    principal: Principal,
    releaseId: string,
    input: {
      orgConnectionId: string;
      manifestGeneration: number;
      apiVersion: string;
      componentCount: number;
      batchCount: number;
      label: string;
      projectId: string;
    },
  ): Promise<{ id: string; isNew: boolean }> {
    const { tenantId } = principal;
    const active = () =>
      this.db.withTenant(tenantId, (tx) =>
        tx.prodRetrieval.findFirst({
          where: { releaseId, status: { in: [...ACTIVE_PROD_RETRIEVAL_STATUSES] } },
          select: { id: true },
        }),
      );
    const running = await active();
    if (running) return { id: running.id, isNew: false };
    try {
      return await this.db.withTenant(tenantId, async (tx) => {
        const row = await tx.prodRetrieval.create({
          data: {
            tenantId,
            releaseId,
            orgConnectionId: input.orgConnectionId,
            manifestGeneration: input.manifestGeneration,
            apiVersion: input.apiVersion,
            componentCount: input.componentCount,
            batchCount: input.batchCount,
            requestedById: principal.userId,
          },
          select: { id: true },
        });
        await tx.prodRetrievalBatch.createMany({
          data: Array.from({ length: input.batchCount }, (_, index) => ({
            tenantId,
            retrievalId: row.id,
            index,
            componentCount: Math.min(
              RETRIEVE_BATCH_LIMIT,
              input.componentCount - index * RETRIEVE_BATCH_LIMIT,
            ),
          })),
        });
        await this.audit.record(tx, {
          tenantId,
          action: 'release.prod_retrieval_started',
          actor: { type: 'user', id: principal.userId, email: principal.email },
          target: { type: 'release', id: releaseId, label: input.label },
          metadata: {
            projectId: input.projectId,
            retrievalId: row.id,
            orgConnectionId: input.orgConnectionId,
            componentCount: input.componentCount,
          },
          request: principal.request,
        });
        return { id: row.id, isNew: true };
      });
    } catch (err) {
      // Two clicks at once: the partial unique index let one through; show that one.
      if (!isUniqueViolation(err)) throw err;
      const winner = await active();
      if (!winner) throw err;
      return { id: winner.id, isNew: false };
    }
  }

  async #dto(tenantId: string, id: string, manifestGeneration: number): Promise<ProdRetrievalDto> {
    const row = await this.db.withTenant(tenantId, (tx) =>
      tx.prodRetrieval.findUniqueOrThrow({ where: { id }, select: PROD_RETRIEVAL_SELECT }),
    );
    return toProdRetrievalDto(row, manifestGeneration);
  }

  /** A queue outage is recorded on the retrieval (with Retrieve again as the next step). */
  async #enqueue(tenantId: string, retrievalId: string): Promise<void> {
    try {
      await this.queue.enqueue({ tenantId, retrievalId });
    } catch (err) {
      this.#logger.warn(`retrieval ${retrievalId}: not queued`);
      await this.db.withTenant(tenantId, (tx) =>
        tx.prodRetrieval.updateMany({
          where: { id: retrievalId, status: 'queued' },
          data: {
            status: 'failed',
            error: { ...QUEUE_FAILED } as Prisma.InputJsonValue,
            finishedAt: new Date(),
          },
        }),
      );
      if (!(err instanceof AppError)) throw err;
    }
  }
}
