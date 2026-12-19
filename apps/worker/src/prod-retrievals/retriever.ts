import { createHash } from 'node:crypto';
import { type Database, Prisma } from '@sfdh/db';
import {
  componentKey,
  dailyApiRequests,
  DEFAULT_API_VERSION,
  describeSalesforceError,
  type FilePropertiesLike,
  listLastModified,
  type MetadataClient,
  type PollOptions,
  pollRetrieve,
  prodComponentInfo,
  type RetrieveMember,
  retrieveBatches,
  retrieveRequest,
  type SalesforceAppCredentials,
  startRetrieve,
} from '@sfdh/sf-client';
import type { TokenVault } from '@sfdh/token-vault';
import { VaultError } from '@sfdh/token-vault/reveal';
import {
  type ProdRetrievalProblem,
  RETRIEVE_BATCH_LIMIT,
  RETRIEVE_MAX_PAUSE_MS,
  RETRIEVE_MIN_API_SHARE,
  RETRIEVE_PAUSE_RECHECK_MS,
} from '@sfdh/types';
import type { OrgSessions } from '../org-connections/org-sessions.js';
import { type MetadataStore, retrievalObjectKey } from './store.js';

export type RetrievalOutcome =
  /** The retrieval no longer exists. */
  | { outcome: 'gone' }
  /** Every batch is stored and the components' production details are saved. */
  | { outcome: 'ready' }
  /** The problem is on the retrieval. */
  | { outcome: 'failed' }
  /** The org's API requests are low: run the job again at `resumeAt`. */
  | { outcome: 'paused'; resumeAt: Date };

/** Whether this is the job's last try, so temporary problems are recorded rather than retried. */
export interface RetrievalAttempt {
  final: boolean;
}

/** Thrown to make the queue retry a temporary problem; the next try resumes where this one stopped. */
export class RetryableRetrievalError extends Error {
  constructor(readonly problem: ProdRetrievalProblem) {
    super(problem.cause);
    this.name = 'RetryableRetrievalError';
  }
}

/** Rows per INSERT: 7 columns each, well under Postgres's 65,535 bind parameters. */
const INSERT_CHUNK = 2_000;

const SALESFORCE_NOT_CONFIGURED: ProdRetrievalProblem = {
  code: 'salesforce_not_configured',
  cause:
    'The worker has no Salesforce connected app credentials, so it cannot sign in to the production org.',
  fix: 'Whoever runs this deployment should set SALESFORCE_CLIENT_ID (and SALESFORCE_CLIENT_SECRET) on the worker, the same values as on the API.',
};

const STORAGE_NOT_CONFIGURED: ProdRetrievalProblem = {
  code: 'storage_not_configured',
  cause: 'The worker has no bucket to store retrieved production metadata in.',
  fix: 'Whoever runs this deployment should set S3_METADATA_BUCKET on the worker (see the runbook), then choose Retrieve again.',
};

const MANIFEST_CHANGED: ProdRetrievalProblem = {
  code: 'manifest_changed',
  cause:
    'The release’s components were built again while production was being retrieved, so this retrieval is for an older list.',
  fix: 'Choose Retrieve from production again once the components are ready.',
};

const UNEXPECTED: ProdRetrievalProblem = {
  code: 'prod_retrieval_error',
  cause: 'Something went wrong while retrieving the components from production.',
  fix: 'Choose Retrieve again. If it keeps happening, contact support with the release ID.',
};

const STORAGE_UNAVAILABLE: ProdRetrievalProblem = {
  code: 'storage_unavailable',
  cause: 'The retrieved metadata could not be saved to storage (S3 did not accept it).',
  fix: 'Choose Retrieve again in a few minutes. If it keeps happening, whoever runs this deployment should check the S3 storage and S3_METADATA_BUCKET (see the runbook).',
};

class Failure extends Error {
  constructor(
    readonly problem: ProdRetrievalProblem,
    /** A temporary problem: retried (resuming where it stopped) before it is reported. */
    readonly retryable = false,
  ) {
    super(problem.cause);
  }
}

const RETRIEVAL_SELECT = {
  id: true,
  tenantId: true,
  releaseId: true,
  status: true,
  manifestGeneration: true,
  apiVersion: true,
  componentCount: true,
  pausedAt: true,
  startedAt: true,
  release: { select: { manifestGeneration: true, manifestStatus: true } },
  org: {
    select: {
      id: true,
      tenantId: true,
      loginUrl: true,
      instanceUrl: true,
      refreshTokenSecretId: true,
      status: true,
      orgName: true,
      sfOrgId: true,
    },
  },
  batches: {
    select: { index: true, componentCount: true, status: true, asyncId: true },
    orderBy: { index: 'asc' },
  },
} as const satisfies Prisma.ProdRetrievalSelect;

type RetrievalRow = Prisma.ProdRetrievalGetPayload<{ select: typeof RETRIEVAL_SELECT }>;

export interface RetrieverOptions {
  poll?: PollOptions;
  now?: () => Date;
  log?: (message: string) => void;
}

/**
 * Retrieves the production versions of a release's components: checks the org has API requests
 * to spare, runs a Metadata API retrieve per batch of at most 10,000 components (the async ID is
 * saved the moment Salesforce returns it, so a restarted worker polls the same retrieve), stores
 * each zip encrypted with the tenant key in S3 with its SHA-256, and records who last changed each
 * component in production and when (listMetadata, run while Salesforce packages the zips).
 */
export class ProdRetriever {
  readonly #log: (message: string) => void;
  readonly #now: () => Date;

  constructor(
    private readonly db: Database,
    private readonly sessions: OrgSessions,
    private readonly vault: TokenVault,
    private readonly app: SalesforceAppCredentials | null,
    private readonly store: MetadataStore | null,
    private readonly options: RetrieverOptions = {},
  ) {
    this.#log = options.log ?? (() => {});
    this.#now = options.now ?? (() => new Date());
  }

  async run(
    tenantId: string,
    retrievalId: string,
    attempt: RetrievalAttempt = { final: true },
  ): Promise<RetrievalOutcome> {
    const row = await this.#load(tenantId, retrievalId);
    if (!row) return { outcome: 'gone' };
    if (row.status === 'ready') return { outcome: 'ready' };
    if (row.status === 'failed') return { outcome: 'failed' };

    const label = `prod retrieval ${retrievalId} (${tenantId})`;
    try {
      if (row.release.manifestGeneration !== row.manifestGeneration) {
        throw new Failure(MANIFEST_CHANGED);
      }
      if (!this.app) throw new Failure(SALESFORCE_NOT_CONFIGURED);
      if (!this.store) throw new Failure(STORAGE_NOT_CONFIGURED);
      const { org } = row;
      if (!org.refreshTokenSecretId || org.status === 'disconnected') {
        throw new Failure({
          code: 'org_not_connected',
          cause: `The project’s production org (${org.orgName ?? org.sfOrgId}) is no longer connected.`,
          fix: 'Connect the org again on the Salesforce orgs page, then choose Retrieve again.',
        });
      }
      const store = this.store;
      const result = await this.sessions.run(
        this.app,
        { ...org, refreshTokenSecretId: org.refreshTokenSecretId },
        (session) =>
          this.#retrieve(row, session.connection.metadata as unknown as MetadataClient, {
            limits: session.connection,
            store,
          }),
        { apiVersion: row.apiVersion },
      );
      this.#log(`${label}: ${result.outcome}`);
      return result;
    } catch (err) {
      const { problem, retryable } = problemOf(err);
      if (retryable && !attempt.final) {
        this.#log(`${label}: ${problem.code}, retrying`);
        throw new RetryableRetrievalError(problem);
      }
      if (problem === UNEXPECTED)
        this.#log(`${label}: unexpected error: ${(err as Error).message}`);
      await this.fail(tenantId, retrievalId, problem);
      this.#log(`${label}: failed (${problem.code})`);
      return { outcome: 'failed' };
    }
  }

  /** Records a failure, unless the retrieval already finished. Also used when a job is lost. */
  async fail(tenantId: string, retrievalId: string, problem: ProdRetrievalProblem): Promise<void> {
    await this.db.withTenant(tenantId, (tx) =>
      tx.prodRetrieval.updateMany({
        where: { id: retrievalId, status: { in: ['queued', 'retrieving', 'paused'] } },
        data: {
          status: 'failed',
          error: { ...problem } as Prisma.InputJsonValue,
          pausedReason: Prisma.DbNull,
          resumeAt: null,
          finishedAt: this.#now(),
        },
      }),
    );
  }

  async #load(tenantId: string, retrievalId: string): Promise<RetrievalRow | null> {
    return this.db.withTenant(tenantId, (tx) =>
      tx.prodRetrieval.findUnique({ where: { id: retrievalId }, select: RETRIEVAL_SELECT }),
    );
  }

  async #retrieve(
    row: RetrievalRow,
    metadata: MetadataClient,
    deps: { limits: Parameters<typeof dailyApiRequests>[0]; store: MetadataStore },
  ): Promise<RetrievalOutcome> {
    const { tenantId, id } = row;
    const apiVersion = row.apiVersion || DEFAULT_API_VERSION;

    // A retrieve already sent is followed to the end whatever the limits: stopping would waste it.
    const inFlight = row.batches.some((b) => b.status === 'retrieving');
    if (!inFlight) {
      const limits = await dailyApiRequests(deps.limits, apiVersion);
      if (limits && limits.max > 0 && limits.remaining / limits.max < RETRIEVE_MIN_API_SHARE) {
        return this.#pause(row, limits);
      }
    }

    await this.db.withTenant(tenantId, (tx) =>
      tx.prodRetrieval.updateMany({
        where: { id, status: { in: ['queued', 'retrieving', 'paused'] } },
        data: {
          status: 'retrieving',
          pausedReason: Prisma.DbNull,
          pausedAt: null,
          resumeAt: null,
          ...(!row.startedAt && { startedAt: this.#now() }),
        },
      }),
    );

    const members = await this.#members(row);
    const batches = retrieveBatches(members, RETRIEVE_BATCH_LIMIT);
    if (
      batches.length !== row.batches.length ||
      batches.some((batch, i) => batch.length !== row.batches[i]?.componentCount)
    ) {
      throw new Failure(MANIFEST_CHANGED);
    }

    // Who changed what, and when: read while Salesforce packages the zips.
    const listing = listLastModified(metadata, members, apiVersion);
    // Awaited below; this only keeps an early rejection from going unhandled meanwhile.
    listing.catch(() => {});

    const retrieved: FilePropertiesLike[] = [];
    for (const [i, batch] of batches.entries()) {
      const stored = row.batches[i];
      if (!stored || stored.status === 'stored') continue;
      let asyncId = stored.asyncId;
      if (stored.status === 'pending' || !asyncId) {
        asyncId = await startRetrieve(metadata, await retrieveRequest(batch, apiVersion));
        // Saved before polling: a worker restarted from here polls this retrieve, never a new one.
        await this.db.withTenant(tenantId, (tx) =>
          tx.prodRetrievalBatch.update({
            where: { retrievalId_index: { retrievalId: id, index: i } },
            data: { status: 'retrieving', asyncId, startedAt: this.#now() },
          }),
        );
        this.#log(`prod retrieval ${id}: batch ${i + 1}/${batches.length} started (${asyncId})`);
      }
      const result = await pollRetrieve(metadata, asyncId, this.options.poll);
      retrieved.push(...result.fileProperties);
      await this.#storeBatch(row, i, result.zip, deps.store);
    }

    const info = prodComponentInfo(members, await listing, retrieved);
    return this.#finish(row, members, info);
  }

  async #pause(
    row: RetrievalRow,
    limits: { max: number; remaining: number },
  ): Promise<RetrievalOutcome> {
    const now = this.#now();
    const pausedAt = row.pausedAt ?? now;
    const percent = Math.floor((limits.remaining / limits.max) * 1000) / 10;
    const left = `Only ${limits.remaining.toLocaleString('en-US')} of the production org’s ${limits.max.toLocaleString('en-US')} daily API requests (${percent}%) are left`;
    if (now.getTime() - pausedAt.getTime() >= RETRIEVE_MAX_PAUSE_MS) {
      throw new Failure({
        code: 'api_limit_low',
        cause: `${left}, and that has not changed for 24 hours, so the retrieve was not started.`,
        fix: 'Find what uses the org’s API requests (Setup → System Overview, or the API Usage report), or ask Salesforce to raise the limit. Then choose Retrieve again.',
      });
    }
    const resumeAt = new Date(now.getTime() + RETRIEVE_PAUSE_RECHECK_MS);
    const reason: ProdRetrievalProblem = {
      code: 'api_limit_low',
      cause: `${left}. Retrieving now could use up requests the org’s other integrations need, so the app waits until more than 10% is free.`,
      fix: 'Nothing to do: the app looks again every 15 minutes and carries on by itself (the limit is a rolling 24 hours). To go sooner, reduce what else is using the org’s API.',
    };
    await this.db.withTenant(row.tenantId, (tx) =>
      tx.prodRetrieval.updateMany({
        where: { id: row.id, status: { in: ['queued', 'paused'] } },
        data: {
          status: 'paused',
          pausedReason: { ...reason } as Prisma.InputJsonValue,
          pausedAt,
          resumeAt,
        },
      }),
    );
    return { outcome: 'paused', resumeAt };
  }

  /** The release's components in (type, full name) order: the order batches were counted in. */
  async #members(row: RetrievalRow): Promise<RetrieveMember[]> {
    return this.db.withTenant(row.tenantId, (tx) =>
      tx.releaseComponent.findMany({
        where: { releaseId: row.releaseId },
        orderBy: [{ type: 'asc' }, { fullName: 'asc' }],
        select: { type: true, fullName: true },
      }),
    );
  }

  async #storeBatch(
    row: RetrievalRow,
    index: number,
    zip: Buffer,
    store: MetadataStore,
  ): Promise<void> {
    const key = retrievalObjectKey(row.tenantId, row.id, index);
    const sha256 = createHash('sha256').update(zip).digest('hex');
    const sealed = await this.db.withTenant(row.tenantId, (tx) =>
      this.vault.sealObject(tx, row.tenantId, key, zip),
    );
    try {
      await store.put(key, sealed, createHash('sha256').update(sealed).digest('hex'));
    } catch {
      // S3's message can name the bucket and endpoint; the problem says what to check.
      throw new Failure(STORAGE_UNAVAILABLE, true);
    }
    await this.db.withTenant(row.tenantId, async (tx) => {
      await tx.prodRetrievalBatch.update({
        where: { retrievalId_index: { retrievalId: row.id, index } },
        data: {
          status: 'stored',
          storedAt: this.#now(),
          objectKey: key,
          sha256,
          sizeBytes: zip.length,
        },
      });
      await tx.prodRetrieval.update({
        where: { id: row.id },
        data: { batchesStored: { increment: 1 } },
      });
    });
  }

  async #finish(
    row: RetrievalRow,
    members: RetrieveMember[],
    info: ReturnType<typeof prodComponentInfo>,
  ): Promise<RetrievalOutcome> {
    const rows = members.map((member) => {
      const details = info.get(componentKey(member.type, member.fullName));
      return {
        tenantId: row.tenantId,
        retrievalId: row.id,
        type: member.type,
        fullName: member.fullName,
        inProd: details?.inProd ?? null,
        lastModifiedById: details?.lastModified?.byId ?? null,
        lastModifiedByName: details?.lastModified?.byName ?? null,
        lastModifiedAt: details?.lastModified?.at ?? null,
      };
    });
    const count = (value: boolean | null) => rows.filter((r) => r.inProd === value).length;
    const saved = await this.db.withTenant(row.tenantId, async (tx) => {
      // A build that lands after this commits makes the retrieval stale; drift compares generations.
      const release = await tx.release.findUnique({
        where: { id: row.releaseId },
        select: { manifestGeneration: true },
      });
      if (release?.manifestGeneration !== row.manifestGeneration) return false;
      const { count: updated } = await tx.prodRetrieval.updateMany({
        where: { id: row.id, status: 'retrieving' },
        data: {
          status: 'ready',
          inProdCount: count(true),
          notInProdCount: count(false),
          unknownCount: count(null),
          finishedAt: this.#now(),
        },
      });
      if (updated === 0) return true;
      await tx.prodRetrievalComponent.deleteMany({ where: { retrievalId: row.id } });
      for (let i = 0; i < rows.length; i += INSERT_CHUNK) {
        await tx.prodRetrievalComponent.createMany({ data: rows.slice(i, i + INSERT_CHUNK) });
      }
      return true;
    });
    if (!saved) throw new Failure(MANIFEST_CHANGED);
    return { outcome: 'ready' };
  }
}

function problemOf(err: unknown): { problem: ProdRetrievalProblem; retryable: boolean } {
  if (err instanceof Failure) return { problem: err.problem, retryable: err.retryable };
  if (err instanceof VaultError) {
    return { problem: { code: err.code, cause: err.cause, fix: err.fix }, retryable: false };
  }
  if (
    err instanceof Prisma.PrismaClientKnownRequestError ||
    err instanceof Prisma.PrismaClientUnknownRequestError
  ) {
    // Database trouble: worth another try (which resumes) before reporting it.
    return { problem: UNEXPECTED, retryable: true };
  }
  const { code, cause, fix, retryable } = describeSalesforceError(err, 'Retrieve again');
  return { problem: { code, cause, fix }, retryable };
}
