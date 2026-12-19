/**
 * Releases and their manifests, shared by the API (which creates releases and queues manifest
 * builds), the worker (which reads both commits from Git and works out the components) and the
 * web app.
 */

/** Queue for release jobs, by job name: `build-manifest`. */
export const RELEASE_QUEUE = 'releases';

/** Retries for `build-manifest` jobs: GitHub being slow or rate limited is worth another try. */
export const RELEASE_MANIFEST_RETRY = {
  attempts: 3,
  backoff: { type: 'exponential', delay: 15_000 },
} as const;

/**
 * How a component differs between the base commit and the release branch head.
 * `deleted` components go in the destructive changes list.
 */
export const COMPONENT_CHANGES = ['added', 'changed', 'deleted'] as const;
export type ComponentChange = (typeof COMPONENT_CHANGES)[number];

/** One metadata component the release changes. */
export interface ManifestComponent {
  /** Metadata API type, e.g. `ApexClass`, `CustomField`. */
  type: string;
  /** Metadata API full name, e.g. `AccountService`, `Account.Region__c`. */
  fullName: string;
  change: ComponentChange;
  /** Repository paths changed for this component (posix, from the repository root). */
  paths: string[];
}

/** A changed file in a package directory that is not a metadata component the app can name. */
export interface UnresolvedFile {
  path: string;
  reason: string;
}

/**
 * `building`: the worker is reading the commits. `ready`: the components are known.
 * `failed`: see the release's `manifestError` (cause and next step).
 */
export const MANIFEST_STATUSES = ['building', 'ready', 'failed'] as const;
export type ManifestStatus = (typeof MANIFEST_STATUSES)[number];

/**
 * Where the base commit came from. `last_deployed`: the project's last deployed commit.
 * `picked`: chosen by the person who created or rebuilt the release (always so for a project's
 * first release, which has no last deployed commit).
 */
export const BASE_SOURCES = ['last_deployed', 'picked'] as const;
export type BaseSource = (typeof BASE_SOURCES)[number];

/** A problem building the manifest, shown with its cause and next step. */
export interface ManifestProblem {
  code: string;
  cause: string;
  fix: string;
}

/** Changed files listed on the release that the app could not name; the rest are only counted. */
export const MAX_UNRESOLVED_FILES = 50;

/** "Build the manifest of this release": after creating it, and on "Build again". */
export interface ReleaseManifestJob {
  tenantId: string;
  releaseId: string;
  /** The build this job is for. A newer request makes older jobs' results stale; they are dropped. */
  generation: number;
}

/** A Git SHA-1 commit ID: 7 to 40 hex characters (short IDs are resolved by the worker). */
export const COMMIT_SHA_PATTERN = /^[0-9a-f]{7,40}$/i;
