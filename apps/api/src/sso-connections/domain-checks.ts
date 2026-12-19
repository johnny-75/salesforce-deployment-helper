import { SSO_DOMAIN_QUEUE, type SsoDomainVerifyJob } from '@sfdh/types';
import { AppError } from '../errors/app-error.js';
import {
  createJobQueue,
  type JobQueue,
  type JobQueueSpec,
  type MemoryJobQueue,
} from '../queues/job-queue.js';

/**
 * Hands "verify this domain now" to the worker, which does the DNS lookup: the API makes no
 * outbound calls of its own.
 */
export type DomainCheckQueue = JobQueue<SsoDomainVerifyJob>;
export type MemoryDomainCheckQueue = MemoryJobQueue<SsoDomainVerifyJob>;

export const DOMAIN_CHECK_QUEUE = Symbol('DOMAIN_CHECK_QUEUE');

function unavailable(): AppError {
  return new AppError(
    503,
    'domain_check_unavailable',
    'The domain check could not be started because the job queue is not reachable.',
    'Try again in a few minutes. The hourly re-check will also verify the domain once the record is published.',
  );
}

const spec: JobQueueSpec<SsoDomainVerifyJob> = {
  queue: SSO_DOMAIN_QUEUE,
  logContext: 'DomainChecks',
  purpose: 'SSO domain checks',
  jobName: () => 'verify',
  // One queued check per claim at a time: clicking "verify" twice adds one job.
  jobId: (job) => `verify-${job.domainId}`,
  unavailable,
};

export const createDomainCheckQueue = (env: NodeJS.ProcessEnv = process.env): DomainCheckQueue =>
  createJobQueue(spec, env);
