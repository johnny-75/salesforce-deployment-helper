import { Logger } from '@nestjs/common';
import { ORG_CONNECTION_QUEUE, type OrgConnectionCheckJob } from '@sfdh/types';
import { Queue } from 'bullmq';
import { Redis } from 'ioredis';
import { AppError } from '../errors/app-error.js';

/**
 * Hands "check this org" to the worker, which signs in to Salesforce with the stored refresh
 * token and reads the org, the user and their permissions. The API never calls Salesforce's
 * data or metadata APIs.
 */
export interface OrgCheckQueue {
  enqueue(job: OrgConnectionCheckJob): Promise<void>;
  close(): Promise<void>;
}

export const ORG_CHECK_QUEUE = Symbol('ORG_CHECK_QUEUE');

const ENQUEUE_TIMEOUT_MS = 5_000;

export function orgCheckUnavailable(): AppError {
  return new AppError(
    503,
    'org_check_unavailable',
    'The org check could not be started because the job queue is not reachable.',
    'Try again in a few minutes.',
  );
}

export class BullOrgCheckQueue implements OrgCheckQueue {
  readonly #connection: Redis;
  readonly #queue: Queue;
  readonly #logger = new Logger('OrgChecks');

  constructor(redisUrl: string) {
    // Fail fast when Redis is down: the user gets a clear error instead of a hanging request.
    this.#connection = new Redis(redisUrl, { maxRetriesPerRequest: 1, enableOfflineQueue: false });
    this.#connection.on('error', (err) => this.#logger.warn(`Redis: ${err.message}`));
    this.#queue = new Queue(ORG_CONNECTION_QUEUE, { connection: this.#connection });
  }

  async enqueue(job: OrgConnectionCheckJob): Promise<void> {
    let timer: NodeJS.Timeout | undefined;
    try {
      await Promise.race([
        // One queued check per connection at a time: asking twice adds one job.
        this.#queue.add('check', job, {
          jobId: `check-${job.orgConnectionId}`,
          attempts: 3,
          backoff: { type: 'exponential', delay: 10_000 },
          removeOnComplete: true,
          // A kept job ID would make the next "check again" a no-op.
          removeOnFail: true,
        }),
        new Promise((_, reject) => {
          timer = setTimeout(() => reject(new Error('timed out')), ENQUEUE_TIMEOUT_MS);
        }),
      ]);
    } catch (err) {
      this.#logger.error(`Could not queue an org check: ${(err as Error).message}`);
      throw orgCheckUnavailable();
    } finally {
      clearTimeout(timer);
    }
  }

  async close(): Promise<void> {
    await this.#queue.close();
    this.#connection.disconnect();
  }
}

/** Test suite only (CI has no Redis): keeps jobs in memory so tests can inspect them. */
export class MemoryOrgCheckQueue implements OrgCheckQueue {
  readonly jobs: OrgConnectionCheckJob[] = [];
  /** Set to make enqueue fail, as when Redis is down. */
  failing = false;

  async enqueue(job: OrgConnectionCheckJob): Promise<void> {
    if (this.failing) throw orgCheckUnavailable();
    this.jobs.push(job);
  }

  async close(): Promise<void> {}
}

export function createOrgCheckQueue(env: NodeJS.ProcessEnv = process.env): OrgCheckQueue {
  if (env.NODE_ENV === 'test') return new MemoryOrgCheckQueue();
  if (!env.REDIS_URL && env.NODE_ENV === 'production') {
    throw new Error('REDIS_URL is not set. The API queues org checks for the worker.');
  }
  return new BullOrgCheckQueue(env.REDIS_URL ?? 'redis://localhost:6379');
}
