import { Logger } from '@nestjs/common';
import { GIT_INSTALLATION_QUEUE, type GitInstallationSyncJob } from '@sfdh/types';
import { Queue } from 'bullmq';
import { Redis } from 'ioredis';
import { AppError } from '../errors/app-error.js';

/**
 * Hands "sync this installation" to the worker, which mints an installation token and lists the
 * repositories. The API never reads repositories itself.
 */
export interface GitSyncQueue {
  enqueue(job: GitInstallationSyncJob): Promise<void>;
  close(): Promise<void>;
}

export const GIT_SYNC_QUEUE = Symbol('GIT_SYNC_QUEUE');

const ENQUEUE_TIMEOUT_MS = 5_000;

export function gitSyncUnavailable(): AppError {
  return new AppError(
    503,
    'git_sync_unavailable',
    'The repository sync could not be started because the job queue is not reachable.',
    'Try again in a few minutes.',
  );
}

export class BullGitSyncQueue implements GitSyncQueue {
  readonly #connection: Redis;
  readonly #queue: Queue;
  readonly #logger = new Logger('GitSyncs');

  constructor(redisUrl: string) {
    // Fail fast when Redis is down: the user gets a clear error instead of a hanging request.
    this.#connection = new Redis(redisUrl, { maxRetriesPerRequest: 1, enableOfflineQueue: false });
    this.#connection.on('error', (err) => this.#logger.warn(`Redis: ${err.message}`));
    this.#queue = new Queue(GIT_INSTALLATION_QUEUE, { connection: this.#connection });
  }

  async enqueue(job: GitInstallationSyncJob): Promise<void> {
    let timer: NodeJS.Timeout | undefined;
    try {
      await Promise.race([
        // One queued sync per installation: asking twice adds one job. A webhook that arrives
        // while a sync runs needs no second job; the running sync notices the change and re-reads.
        this.#queue.add('sync', job, {
          jobId: `sync-${job.gitInstallationId}`,
          attempts: 3,
          backoff: { type: 'exponential', delay: 10_000 },
          removeOnComplete: true,
          removeOnFail: true,
        }),
        new Promise((_, reject) => {
          timer = setTimeout(() => reject(new Error('timed out')), ENQUEUE_TIMEOUT_MS);
        }),
      ]);
    } catch (err) {
      this.#logger.error(`Could not queue a repository sync: ${(err as Error).message}`);
      throw gitSyncUnavailable();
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
export class MemoryGitSyncQueue implements GitSyncQueue {
  readonly jobs: GitInstallationSyncJob[] = [];
  /** Set to make enqueue fail, as when Redis is down. */
  failing = false;

  async enqueue(job: GitInstallationSyncJob): Promise<void> {
    if (this.failing) throw gitSyncUnavailable();
    this.jobs.push(job);
  }

  async close(): Promise<void> {}
}

export function createGitSyncQueue(env: NodeJS.ProcessEnv = process.env): GitSyncQueue {
  if (env.NODE_ENV === 'test') return new MemoryGitSyncQueue();
  if (!env.REDIS_URL && env.NODE_ENV === 'production') {
    throw new Error('REDIS_URL is not set. The API queues repository syncs for the worker.');
  }
  return new BullGitSyncQueue(env.REDIS_URL ?? 'redis://localhost:6379');
}
