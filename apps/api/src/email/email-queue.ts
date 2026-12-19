import { EMAIL_ATTEMPTS, EMAIL_BACKOFF_MS, EMAIL_QUEUE, type EmailJob } from '@sfdh/types';
import { AppError } from '../errors/app-error.js';
import { BullJobQueue, type JobQueue, type JobQueueSpec } from '../queues/job-queue.js';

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

const spec: JobQueueSpec<EmailJob> = {
  queue: EMAIL_QUEUE,
  logContext: 'EmailQueue',
  purpose: 'emails',
  jobName: (job) => job.template,
  // Each ID names the one email it is, so retries dedupe.
  jobId: (job) => {
    switch (job.template) {
      case 'invitation':
        return `${job.template}-${job.userId}-${job.token.slice(0, 12)}`;
      case 'admin_recovery_notice':
        return `${job.template}-${job.auditEventId}`;
    }
  },
  retry: { attempts: EMAIL_ATTEMPTS, backoff: { type: 'exponential', delay: EMAIL_BACKOFF_MS } },
  // Never shown: email callers fall back to showing the link instead.
  unavailable: () =>
    new AppError(503, 'email_unavailable', 'The email could not be queued.', 'Share the link.'),
};

/** Turns the queue's "unavailable" error into `false`, so a failed email never fails a request. */
class BestEffortEmailQueue implements EmailQueue {
  constructor(private readonly queue: JobQueue<EmailJob>) {}

  enqueue(job: EmailJob): Promise<boolean> {
    return this.queue.enqueue(job).then(
      () => true,
      () => false,
    );
  }

  close(): Promise<void> {
    return this.queue.close();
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
    throw new Error(`REDIS_URL is not set. The API queues ${spec.purpose} for the worker.`);
  }
  return new BestEffortEmailQueue(
    new BullJobQueue(spec, env.REDIS_URL ?? 'redis://localhost:6379'),
  );
}
