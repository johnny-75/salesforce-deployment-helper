import { Logger } from '@nestjs/common';
import { SSO_DOMAIN_QUEUE, type SsoDomainVerifyJob } from '@sfdh/types';
import { Queue } from 'bullmq';
import { Redis } from 'ioredis';
import { AppError } from '../errors/app-error.js';

/**
 * Hands "verify this domain now" to the worker, which does the DNS lookup: the API makes no
 * outbound calls of its own.
 */
export interface DomainCheckQueue {
  enqueue(job: SsoDomainVerifyJob): Promise<void>;
  close(): Promise<void>;
}

export const DOMAIN_CHECK_QUEUE = Symbol('DOMAIN_CHECK_QUEUE');

const ENQUEUE_TIMEOUT_MS = 5_000;

function unavailable(): AppError {
  return new AppError(
    503,
    'domain_check_unavailable',
    'The domain check could not be started because the job queue is not reachable.',
    'Try again in a few minutes. The hourly re-check will also verify the domain once the record is published.',
  );
}

export class BullDomainCheckQueue implements DomainCheckQueue {
  readonly #connection: Redis;
  readonly #queue: Queue;
  readonly #logger = new Logger('DomainChecks');

  constructor(redisUrl: string) {
    // Fail fast when Redis is down: the admin gets a clear error instead of a hanging request.
    this.#connection = new Redis(redisUrl, { maxRetriesPerRequest: 1, enableOfflineQueue: false });
    this.#connection.on('error', (err) => this.#logger.warn(`Redis: ${err.message}`));
    this.#queue = new Queue(SSO_DOMAIN_QUEUE, { connection: this.#connection });
  }

  async enqueue(job: SsoDomainVerifyJob): Promise<void> {
    let timer: NodeJS.Timeout | undefined;
    try {
      await Promise.race([
        // One queued check per claim at a time: clicking "verify" twice adds one job.
        this.#queue.add('verify', job, {
          jobId: `verify-${job.domainId}`,
          removeOnComplete: true,
          removeOnFail: true,
        }),
        new Promise((_, reject) => {
          timer = setTimeout(() => reject(new Error('timed out')), ENQUEUE_TIMEOUT_MS);
        }),
      ]);
    } catch (err) {
      this.#logger.error(`Could not queue a domain check: ${(err as Error).message}`);
      throw unavailable();
    } finally {
      clearTimeout(timer);
    }
  }

  async close(): Promise<void> {
    await this.#queue.close();
    this.#connection.disconnect();
  }
}

/** Test suite only (CI has no Redis): keeps jobs in memory so tests can run them by hand. */
export class MemoryDomainCheckQueue implements DomainCheckQueue {
  readonly jobs: SsoDomainVerifyJob[] = [];

  async enqueue(job: SsoDomainVerifyJob): Promise<void> {
    this.jobs.push(job);
  }

  async close(): Promise<void> {}
}

export function createDomainCheckQueue(env: NodeJS.ProcessEnv = process.env): DomainCheckQueue {
  if (env.NODE_ENV === 'test') return new MemoryDomainCheckQueue();
  if (!env.REDIS_URL && env.NODE_ENV === 'production') {
    throw new Error('REDIS_URL is not set. The API queues SSO domain checks for the worker.');
  }
  return new BullDomainCheckQueue(env.REDIS_URL ?? 'redis://localhost:6379');
}
