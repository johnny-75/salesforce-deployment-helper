import { Logger } from '@nestjs/common';
import { type JobsOptions, Queue } from 'bullmq';
import { Redis } from 'ioredis';
import type { AppError } from '../errors/app-error.js';

/**
 * Hands work to the worker over BullMQ. The API never calls Salesforce, Git, DNS or SMTP itself
 * (a project-wide rule): it enqueues a job and the worker does the call.
 *
 * Add a queue by writing a {@link JobQueueSpec} next to the module that uses it and providing
 * `createJobQueue(spec)` under an injection token. Tests get a {@link MemoryJobQueue} instead.
 */
export interface JobQueue<T> {
  /** Throws the spec's `unavailable()` error when Redis can't take the job within 5 seconds. */
  enqueue(job: T): Promise<void>;
  close(): Promise<void>;
}

export interface JobQueueSpec<T> {
  /** The BullMQ queue name, shared with the worker through `@sfdh/types`. */
  queue: string;
  /** Logger context, such as `OrgChecks`. */
  logContext: string;
  /** What the queue is for, finishing "The API queues …": the startup error when Redis is unset. */
  purpose: string;
  /** The BullMQ job name. */
  jobName: (job: T) => string;
  /**
   * The job ID. One waiting job per ID, so asking twice adds one job. BullMQ forbids ':' in IDs.
   * Jobs are removed once done or failed, so the next request for the same ID queues again.
   */
  jobId: (job: T) => string;
  /** Retries and backoff for the worker. */
  retry?: Pick<JobsOptions, 'attempts' | 'backoff'>;
  /** The explained error a user sees when the job can't be queued. */
  unavailable: () => AppError;
}

export const ENQUEUE_TIMEOUT_MS = 5_000;
const DEFAULT_REDIS_URL = 'redis://localhost:6379';

export class BullJobQueue<T> implements JobQueue<T> {
  readonly #connection: Redis;
  readonly #queue: Queue;
  readonly #logger: Logger;

  constructor(
    private readonly spec: JobQueueSpec<T>,
    redisUrl: string,
  ) {
    this.#logger = new Logger(spec.logContext);
    // Fail fast when Redis is down: the user gets a clear error instead of a hanging request.
    this.#connection = new Redis(redisUrl, { maxRetriesPerRequest: 1, enableOfflineQueue: false });
    this.#connection.on('error', (err) => this.#logger.warn(`Redis: ${err.message}`));
    this.#queue = new Queue(spec.queue, { connection: this.#connection });
  }

  async enqueue(job: T): Promise<void> {
    let timer: NodeJS.Timeout | undefined;
    try {
      await Promise.race([
        this.#queue.add(this.spec.jobName(job), job, {
          ...this.spec.retry,
          jobId: this.spec.jobId(job),
          // Jobs can hold link tokens, and a kept job ID would make the next request a no-op.
          removeOnComplete: true,
          removeOnFail: true,
        }),
        new Promise((_, reject) => {
          timer = setTimeout(() => reject(new Error('timed out')), ENQUEUE_TIMEOUT_MS);
        }),
      ]);
    } catch (err) {
      this.#logger.error(
        `Could not queue ${this.spec.jobName(job)} on ${this.spec.queue}: ${(err as Error).message}`,
      );
      throw this.spec.unavailable();
    } finally {
      clearTimeout(timer);
    }
  }

  async close(): Promise<void> {
    await this.#queue.close();
    this.#connection.disconnect();
  }
}

/** Test suite only (CI has no Redis): keeps jobs in memory so tests can inspect or run them. */
export class MemoryJobQueue<T> implements JobQueue<T> {
  readonly jobs: T[] = [];
  /** Set to make enqueue fail, as when Redis is down. */
  failing = false;

  constructor(private readonly unavailable: () => AppError) {}

  async enqueue(job: T): Promise<void> {
    if (this.failing) throw this.unavailable();
    this.jobs.push(job);
  }

  async close(): Promise<void> {}
}

/** The queue for this environment: in memory under test, Redis otherwise (required in production). */
export function createJobQueue<T>(
  spec: JobQueueSpec<T>,
  env: NodeJS.ProcessEnv = process.env,
): JobQueue<T> {
  if (env.NODE_ENV === 'test') return new MemoryJobQueue(spec.unavailable);
  if (!env.REDIS_URL && env.NODE_ENV === 'production') {
    throw new Error(`REDIS_URL is not set. The API queues ${spec.purpose} for the worker.`);
  }
  return new BullJobQueue(spec, env.REDIS_URL ?? DEFAULT_REDIS_URL);
}
