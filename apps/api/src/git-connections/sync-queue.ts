import { GIT_INSTALLATION_QUEUE, type GitInstallationSyncJob } from '@sfdh/types';
import { AppError } from '../errors/app-error.js';
import {
  createJobQueue,
  type JobQueue,
  type JobQueueSpec,
  type MemoryJobQueue,
} from '../queues/job-queue.js';

/**
 * Hands "sync this installation" to the worker, which mints an installation token and lists the
 * repositories. The API never reads repositories itself.
 */
export type GitSyncQueue = JobQueue<GitInstallationSyncJob>;
export type MemoryGitSyncQueue = MemoryJobQueue<GitInstallationSyncJob>;

export const GIT_SYNC_QUEUE = Symbol('GIT_SYNC_QUEUE');

export function gitSyncUnavailable(): AppError {
  return new AppError(
    503,
    'git_sync_unavailable',
    'The repository sync could not be started because the job queue is not reachable.',
    'Try again in a few minutes.',
  );
}

const spec: JobQueueSpec<GitInstallationSyncJob> = {
  queue: GIT_INSTALLATION_QUEUE,
  logContext: 'GitSyncs',
  purpose: 'repository syncs',
  jobName: () => 'sync',
  // One queued sync per installation: asking twice adds one job. A webhook that arrives while a
  // sync runs needs no second job; the running sync notices the change and re-reads.
  jobId: (job) => `sync-${job.gitInstallationId}`,
  retry: { attempts: 3, backoff: { type: 'exponential', delay: 10_000 } },
  unavailable: gitSyncUnavailable,
};

export const createGitSyncQueue = (env: NodeJS.ProcessEnv = process.env): GitSyncQueue =>
  createJobQueue(spec, env);
