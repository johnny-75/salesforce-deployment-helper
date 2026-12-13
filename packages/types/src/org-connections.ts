/**
 * Salesforce org connections, shared by the API (which runs the OAuth flow, stores the refresh
 * token and queues checks) and the worker (which signs in with the token and checks the org).
 */

/** Queue the API adds "check this org" jobs to. */
export const ORG_CONNECTION_QUEUE = 'org-connections';

export const ORG_TYPES = ['production', 'sandbox'] as const;
export type OrgType = (typeof ORG_TYPES)[number];

/**
 * `checking`: connected, the worker has not finished checking the org yet.
 * `connected`: the worker signed in and read the org. Missing permissions are a warning, not an error.
 * `error`: the worker could not use the connection (token revoked, API disabled …); see `lastError`.
 */
export const ORG_CONNECTION_STATUSES = ['checking', 'connected', 'error'] as const;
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
