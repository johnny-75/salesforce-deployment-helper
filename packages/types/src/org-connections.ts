/**
 * Salesforce org connections, shared by the API (which runs the OAuth flow, stores the refresh
 * token and queues checks) and the worker (which signs in with the token and checks the org).
 */

/**
 * Queue for org connection jobs, by job name: `check` (after connecting, on "Check again" and every
 * 6 hours), `revoke` (after a disconnect) and the worker's own scheduled `sweep`.
 */
export const ORG_CONNECTION_QUEUE = 'org-connections';

/** Retries for `check` jobs, the same whether the API or the 6-hourly sweep queues them. */
export const ORG_CHECK_RETRY = {
  attempts: 3,
  backoff: { type: 'exponential', delay: 10_000 },
} as const;

/** Retries for `revoke` jobs; the 6-hourly sweep keeps trying after these. */
export const ORG_REVOKE_RETRY = {
  attempts: 5,
  backoff: { type: 'exponential', delay: 30_000 },
} as const;

/** Health checks of every connected org: every 6 hours, UTC. */
export const ORG_HEALTH_SCHEDULE = '40 */6 * * *';

/** Below this share of the org's daily API requests left, the connection shows a warning. */
export const LOW_API_REQUESTS_SHARE = 0.1;

export const ORG_TYPES = ['production', 'sandbox'] as const;
export type OrgType = (typeof ORG_TYPES)[number];

/**
 * `checking`: connected, the worker has not finished checking the org yet.
 * `connected`: the worker signed in and read the org. Missing permissions are a warning, not an error.
 * `error`: the worker could not use the connection (token revoked, API disabled …); see `lastError`.
 *   The web app shows it as Broken, with Reconnect.
 * `disconnected`: an admin disconnected it while projects still use it. Its token is gone; it
 *   stays so those projects keep their settings, and connecting the org again brings it back.
 */
export const ORG_CONNECTION_STATUSES = ['checking', 'connected', 'error', 'disconnected'] as const;
export type OrgConnectionStatus = (typeof ORG_CONNECTION_STATUSES)[number];

/** OAuth scopes the app asks for. Nothing else: no `full`, no `web`. */
export const SALESFORCE_OAUTH_SCOPES = ['api', 'refresh_token'] as const;

/**
 * User permissions the connected (integration) user needs, keyed by their `PermissionSet` field.
 * Checked on the user's profile and every permission set (and group) assigned to them.
 */
export const REQUIRED_ORG_PERMISSIONS = {
  PermissionsModifyMetadata: 'Modify Metadata Through Metadata API Functions',
  PermissionsViewSetup: 'View Setup and Configuration',
} as const satisfies Record<string, string>;

export type RequiredOrgPermission = keyof typeof REQUIRED_ORG_PERMISSIONS;

export function isRequiredOrgPermission(value: unknown): value is RequiredOrgPermission {
  return typeof value === 'string' && Object.hasOwn(REQUIRED_ORG_PERMISSIONS, value);
}

/** A problem with a connection, shown to users with its cause and next step. */
export interface OrgConnectionProblem {
  code: string;
  cause: string;
  fix: string;
}

/** "Check this org": after connecting, or when someone asks for a re-check. */
export interface OrgConnectionCheckJob {
  tenantId: string;
  orgConnectionId: string;
  /** Who asked, for logs; the worker's results are not audit events. */
  requestedBy: { id: string; email: string } | null;
  requestId?: string | undefined;
}

/** "Revoke this token at Salesforce, then delete it": queued by a disconnect. */
export interface OrgTokenRevokeJob {
  tenantId: string;
  /** The org_token_revocations row; it holds the vault secret until Salesforce confirms. */
  revocationId: string;
  requestId?: string | undefined;
}
