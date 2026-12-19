/**
 * Salesforce client: jsforce v3 (and, from drift detection on, @salesforce/source-deploy-retrieve).
 * Only apps/worker may import this package (ESLint enforces it).
 */
export {
  DEFAULT_API_VERSION,
  openOrgSession,
  type OrgSession,
  type OrgSessionInput,
  type SalesforceAppCredentials,
} from './session.js';
export {
  type ApiRequestLimit,
  checkOrgAccess,
  dailyApiRequests,
  latestApiVersion,
  missingPermissions,
  newestVersion,
  type OrgAccess,
  type RestClient,
  type SoqlClient,
} from './org-check.js';
export {
  type FetchLike,
  REVOKE_TIMEOUT_MS,
  type RevokeOutcome,
  revokeRefreshToken,
} from './revoke.js';
export { describeSalesforceError, SalesforceError, type SalesforceProblem } from './errors.js';
export {
  buildReleaseManifest,
  ManifestError,
  manifestXml,
  type ReleaseManifest,
  type ReleaseManifestInput,
  readSfdxProject,
  type RepoFile,
} from './manifest.js';
