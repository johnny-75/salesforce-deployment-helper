import { ORG_CONNECTION_QUEUE, type OrgConnectionCheckJob } from '@sfdh/types';
import { AppError } from '../errors/app-error.js';
import {
  createJobQueue,
  type JobQueue,
  type JobQueueSpec,
  type MemoryJobQueue,
} from '../queues/job-queue.js';

/**
 * Hands "check this org" to the worker, which signs in to Salesforce with the stored refresh
 * token and reads the org, the user and their permissions. The API never calls Salesforce's
 * data or metadata APIs.
 */
export type OrgCheckQueue = JobQueue<OrgConnectionCheckJob>;
export type MemoryOrgCheckQueue = MemoryJobQueue<OrgConnectionCheckJob>;

export const ORG_CHECK_QUEUE = Symbol('ORG_CHECK_QUEUE');

export function orgCheckUnavailable(): AppError {
  return new AppError(
    503,
    'org_check_unavailable',
    'The org check could not be started because the job queue is not reachable.',
    'Try again in a few minutes.',
  );
}

const spec: JobQueueSpec<OrgConnectionCheckJob> = {
  queue: ORG_CONNECTION_QUEUE,
  logContext: 'OrgChecks',
  purpose: 'org checks',
  jobName: () => 'check',
  // One queued check per connection at a time: asking twice adds one job.
  jobId: (job) => `check-${job.orgConnectionId}`,
  retry: { attempts: 3, backoff: { type: 'exponential', delay: 10_000 } },
  unavailable: orgCheckUnavailable,
};

export const createOrgCheckQueue = (env: NodeJS.ProcessEnv = process.env): OrgCheckQueue =>
  createJobQueue(spec, env);
