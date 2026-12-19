/**
 * Retrieving the production versions of a release's components: the API starts a retrieval, the
 * worker runs it (Metadata API `retrieve` in batches, `listMetadata` for who last changed each
 * component) and the drift check compares what it stored. Shared with the web app.
 */

/** Queue for production retrievals, job name `retrieve-prod`. */
export const PROD_RETRIEVAL_QUEUE = 'prod-retrievals';

/**
 * Retries for `retrieve-prod` jobs: Salesforce being unreachable is worth another try, and each
 * try resumes polling the retrieves already started instead of starting them again.
 */
export const PROD_RETRIEVAL_RETRY = {
  attempts: 4,
  backoff: { type: 'exponential', delay: 30_000 },
} as const;

/** The Metadata API's limit on components in one `retrieve` call; bigger manifests are split. */
export const RETRIEVE_BATCH_LIMIT = 10_000;

/**
 * Below this share of the org's daily API requests left, a retrieval waits instead of starting,
 * so it never uses up what the org's other integrations need.
 */
export const RETRIEVE_MIN_API_SHARE = 0.1;

/** How often a paused retrieval looks at the org's API requests again. */
export const RETRIEVE_PAUSE_RECHECK_MS = 15 * 60_000;

/** A retrieval paused longer than this (the API limit is a rolling 24 hours) fails instead. */
export const RETRIEVE_MAX_PAUSE_MS = 24 * 60 * 60_000;

/**
 * `queued`: waiting for a worker. `retrieving`: Salesforce is packaging the components.
 * `paused`: waiting for the org's API requests to free up (see `pausedReason`). `ready`: every
 * batch is stored. `failed`: see `error` (cause and next step).
 */
export const PROD_RETRIEVAL_STATUSES = [
  'queued',
  'retrieving',
  'paused',
  'ready',
  'failed',
] as const;
export type ProdRetrievalStatus = (typeof PROD_RETRIEVAL_STATUSES)[number];

/** Statuses a retrieval can still leave on its own: the release page keeps refreshing. */
export const ACTIVE_PROD_RETRIEVAL_STATUSES = ['queued', 'retrieving', 'paused'] as const;

export function isActiveProdRetrieval(status: ProdRetrievalStatus): boolean {
  return (ACTIVE_PROD_RETRIEVAL_STATUSES as readonly string[]).includes(status);
}

/** A problem with a retrieval (or the reason it is paused), shown with its cause and next step. */
export interface ProdRetrievalProblem {
  code: string;
  cause: string;
  fix: string;
}

/** "Retrieve the production versions of this release's components." */
export interface ProdRetrievalJob {
  tenantId: string;
  retrievalId: string;
}
