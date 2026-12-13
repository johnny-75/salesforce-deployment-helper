import { Logger } from '@nestjs/common';
import { EMAIL_ATTEMPTS, EMAIL_BACKOFF_MS, EMAIL_QUEUE, type EmailJob } from '@sfdh/types';
import { Queue } from 'bullmq';
import { Redis } from 'ioredis';

/**
 * Hands emails to the worker, which sends them over SMTP: the API never sends email during a
 * request. Queueing is best effort: callers carry on (and show the link) when it fails.
 */
export interface EmailQueue {
  /** Returns false if the email could not be queued; never throws. */
  enqueue(job: EmailJob): Promise<boolean>;
  close(): Promise<void>;
}

export const EMAIL_QUEUE_TOKEN = Symbol('EMAIL_QUEUE');

const ENQUEUE_TIMEOUT_MS = 5_000;

/** Job IDs must not contain ':' in BullMQ. Each ID names the one email it is, so retries dedupe. */
function jobId(job: EmailJob): string {
  switch (job.template) {
    case 'invitation':
      return `${job.template}-${job.userId}-${job.token.slice(0, 12)}`;
    case 'admin_recovery_notice':
      return `${job.template}-${job.auditEventId}`;
  }
}

export class BullEmailQueue implements EmailQueue {
  readonly #connection: Redis;
  readonly #queue: Queue;
  readonly #logger = new Logger('EmailQueue');

  constructor(redisUrl: string) {
    // Fail fast when Redis is down, so an invitation is not held up waiting for it.
    this.#connection = new Redis(redisUrl, { maxRetriesPerRequest: 1, enableOfflineQueue: false });
    this.#connection.on('error', (err) => this.#logger.warn(`Redis: ${err.message}`));
    this.#queue = new Queue(EMAIL_QUEUE, { connection: this.#connection });
  }

  async enqueue(job: EmailJob): Promise<boolean> {
    let timer: NodeJS.Timeout | undefined;
    try {
      await Promise.race([
        this.#queue.add(job.template, job, {
          jobId: jobId(job),
          attempts: EMAIL_ATTEMPTS,
          backoff: { type: 'exponential', delay: EMAIL_BACKOFF_MS },
          // The job holds a link token: drop it from Redis as soon as it is done either way.
          removeOnComplete: true,
          removeOnFail: true,
        }),
        new Promise((_, reject) => {
          timer = setTimeout(() => reject(new Error('timed out')), ENQUEUE_TIMEOUT_MS);
        }),
      ]);
      return true;
    } catch (err) {
      this.#logger.error(`Could not queue a ${job.template} email: ${(err as Error).message}`);
      return false;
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
export class MemoryEmailQueue implements EmailQueue {
  readonly jobs: EmailJob[] = [];
  /** Set to make the next enqueue calls fail, as when Redis is down. */
  failing = false;

  async enqueue(job: EmailJob): Promise<boolean> {
    if (this.failing) return false;
    this.jobs.push(job);
    return true;
  }

  async close(): Promise<void> {}
}

export function createEmailQueue(env: NodeJS.ProcessEnv = process.env): EmailQueue {
  if (env.NODE_ENV === 'test') return new MemoryEmailQueue();
  if (!env.REDIS_URL && env.NODE_ENV === 'production') {
    throw new Error('REDIS_URL is not set. The API queues emails for the worker.');
  }
  return new BullEmailQueue(env.REDIS_URL ?? 'redis://localhost:6379');
}
