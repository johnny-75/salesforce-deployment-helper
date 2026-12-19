import { PROD_RETRIEVAL_QUEUE, PROD_RETRIEVAL_RETRY, type ProdRetrievalJob } from '@sfdh/types';
import { AppError } from '../errors/app-error.js';
import {
  createJobQueue,
  type JobQueue,
  type JobQueueSpec,
  type MemoryJobQueue,
} from '../queues/job-queue.js';

/**
 * Hands "retrieve this release's components from production" to the worker, which calls the
 * Metadata API and stores the result. The API never calls Salesforce or S3.
 */
export type ProdRetrievalQueue = JobQueue<ProdRetrievalJob>;
export type MemoryProdRetrievalQueue = MemoryJobQueue<ProdRetrievalJob>;

export const PROD_RETRIEVAL_JOB_QUEUE = Symbol('PROD_RETRIEVAL_JOB_QUEUE');

export function prodRetrievalQueueUnavailable(): AppError {
  return new AppError(
    503,
    'prod_retrieval_unavailable',
    'Retrieving the components from production could not be started because the job queue is not reachable.',
    'Choose Retrieve again in a few minutes.',
  );
}

const spec: JobQueueSpec<ProdRetrievalJob> = {
  queue: PROD_RETRIEVAL_QUEUE,
  logContext: 'ProdRetrievals',
  purpose: 'production retrievals',
  jobName: () => 'retrieve-prod',
  jobId: (job) => `retrieval-${job.retrievalId}`,
  retry: PROD_RETRIEVAL_RETRY,
  unavailable: prodRetrievalQueueUnavailable,
};

export const createProdRetrievalQueue = (
  env: NodeJS.ProcessEnv = process.env,
): ProdRetrievalQueue => createJobQueue(spec, env);
