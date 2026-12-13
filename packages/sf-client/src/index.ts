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
  checkOrgAccess,
  latestApiVersion,
  missingPermissions,
  newestVersion,
  type OrgAccess,
  type RestClient,
  type SoqlClient,
} from './org-check.js';
export { describeSalesforceError, SalesforceError, type SalesforceProblem } from './errors.js';
