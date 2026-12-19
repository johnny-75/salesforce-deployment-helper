import {
  ORG_CHECK_RETRY,
  ORG_CONNECTION_QUEUE,
  ORG_REVOKE_RETRY,
  type OrgConnectionCheckJob,
  type OrgTokenRevokeJob,
} from '@sfdh/types';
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
  retry: ORG_CHECK_RETRY,
  unavailable: orgCheckUnavailable,
};

export const createOrgCheckQueue = (env: NodeJS.ProcessEnv = process.env): OrgCheckQueue =>
  createJobQueue(spec, env);

/**
 * Hands "revoke this disconnected org's token at Salesforce" to the worker. The disconnect itself
 * is already saved; if this can't be queued, the worker's 6-hourly sweep picks the token up.
 */
export type OrgRevokeQueue = JobQueue<OrgTokenRevokeJob>;
export type MemoryOrgRevokeQueue = MemoryJobQueue<OrgTokenRevokeJob>;

export const ORG_REVOKE_QUEUE = Symbol('ORG_REVOKE_QUEUE');

const revokeSpec: JobQueueSpec<OrgTokenRevokeJob> = {
  queue: ORG_CONNECTION_QUEUE,
  logContext: 'OrgRevocations',
  purpose: 'org token revocations',
  jobName: () => 'revoke',
  jobId: (job) => `revoke-${job.revocationId}`,
  retry: ORG_REVOKE_RETRY,
  unavailable: () =>
    new AppError(
      503,
      'org_revoke_unavailable',
      'Revoking the app’s access at Salesforce could not be queued.',
      'Nothing to do: the org is disconnected, and the app retries the revocation within 6 hours.',
    ),
};

export const createOrgRevokeQueue = (env: NodeJS.ProcessEnv = process.env): OrgRevokeQueue =>
  createJobQueue(revokeSpec, env);
