import { RELEASE_MANIFEST_RETRY, RELEASE_QUEUE, type ReleaseManifestJob } from '@sfdh/types';
import { AppError } from '../errors/app-error.js';
import {
  createJobQueue,
  type JobQueue,
  type JobQueueSpec,
  type MemoryJobQueue,
} from '../queues/job-queue.js';

/**
 * Hands "build this release's manifest" to the worker, which reads the base commit and the
 * release branch head from GitHub and works out the components. The API never calls GitHub.
 */
export type ManifestQueue = JobQueue<ReleaseManifestJob>;
export type MemoryManifestQueue = MemoryJobQueue<ReleaseManifestJob>;

export const MANIFEST_QUEUE = Symbol('MANIFEST_QUEUE');

export function manifestQueueUnavailable(): AppError {
  return new AppError(
    503,
    'manifest_build_unavailable',
    'Working out the release’s components could not be started because the job queue is not reachable.',
    'Try Build again in a few minutes.',
  );
}

const spec: JobQueueSpec<ReleaseManifestJob> = {
  queue: RELEASE_QUEUE,
  logContext: 'ReleaseManifests',
  purpose: 'release manifest builds',
  jobName: () => 'build-manifest',
  // One job per build request: a newer request has a new generation, and older jobs drop out.
  jobId: (job) => `manifest-${job.releaseId}-${job.generation}`,
  retry: RELEASE_MANIFEST_RETRY,
  unavailable: manifestQueueUnavailable,
};

export const createManifestQueue = (env: NodeJS.ProcessEnv = process.env): ManifestQueue =>
  createJobQueue(spec, env);
