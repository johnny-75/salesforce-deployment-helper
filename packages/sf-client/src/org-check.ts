import {
  isRequiredOrgPermission,
  REQUIRED_ORG_PERMISSIONS,
  type RequiredOrgPermission,
} from '@sfdh/types';

/** The one thing the org check needs from a Salesforce connection: run a SOQL query. */
export interface SoqlClient {
  query(soql: string): PromiseLike<{ records: unknown[] }>;
}

async function records<T>(client: SoqlClient, soql: string): Promise<T[]> {
  return (await client.query(soql)).records as T[];
}

export interface OrgAccess {
  org: {
    /** 18-character org ID. */
    id: string;
    name: string;
    isSandbox: boolean;
    /** Edition, e.g. "Enterprise Edition", "Developer Edition". */
    edition: string | null;
  };
  user: { id: string; username: string; isActive: boolean };
  /** Required permissions the user has on neither their profile nor any permission set. */
  missingPermissions: RequiredOrgPermission[];
}

const SALESFORCE_ID = /^[0-9A-Za-z]{15}(?:[0-9A-Za-z]{3})?$/;

const PERMISSION_FIELDS = [
  ...Object.keys(REQUIRED_ORG_PERMISSIONS),
  // Modify All Data includes Modify Metadata.
  'PermissionsModifyAllData',
] as const;

type PermissionRow = { PermissionSet?: Record<string, unknown> | null };

/**
 * Which required permissions none of the user's permission sets grant. Every user has one
 * permission set assignment for their profile (IsOwnedByProfile) plus one per permission set or
 * permission set group, so this covers profile and permission sets alike.
 */
export function missingPermissions(rows: PermissionRow[]): RequiredOrgPermission[] {
  const granted = new Set<string>();
  for (const row of rows) {
    const set = row.PermissionSet ?? {};
    for (const field of PERMISSION_FIELDS) {
      if (set[field] === true) granted.add(field);
    }
  }
  if (granted.has('PermissionsModifyAllData')) granted.add('PermissionsModifyMetadata');
  return Object.keys(REQUIRED_ORG_PERMISSIONS)
    .filter(isRequiredOrgPermission)
    .filter((permission) => !granted.has(permission));
}

/** Errors that mean the user may not read permission set assignments (no View Setup). */
const UNREADABLE = /INSUFFICIENT_ACCESS|INVALID_TYPE|INVALID_FIELD|NOT_FOUND/;

/**
 * Reads the org (name, sandbox or production), the connected user, and which required permissions
 * the user lacks. Three SOQL queries; nothing is changed in the org.
 */
export async function checkOrgAccess(client: SoqlClient, userId: string): Promise<OrgAccess> {
  if (!SALESFORCE_ID.test(userId)) throw new Error(`Not a Salesforce user ID: ${userId}`);
  const [org] = await records<{
    Id: string;
    Name: string;
    IsSandbox: boolean;
    OrganizationType: string | null;
  }>(client, 'SELECT Id, Name, IsSandbox, OrganizationType FROM Organization LIMIT 1');
  if (!org) throw new Error('The Organization record could not be read.');

  const [user] = await records<{ Id: string; Username: string; IsActive: boolean }>(
    client,
    `SELECT Id, Username, IsActive FROM User WHERE Id = '${userId}'`,
  );
  if (!user) throw new Error('The connected user could not be read.');

  let missing: RequiredOrgPermission[];
  try {
    const assignments = await records<PermissionRow>(
      client,
      `SELECT ${PERMISSION_FIELDS.map((f) => `PermissionSet.${f}`).join(', ')} ` +
        `FROM PermissionSetAssignment WHERE AssigneeId = '${userId}'`,
    );
    missing = missingPermissions(assignments);
  } catch (err) {
    const code = (err as { errorCode?: unknown; name?: unknown }).errorCode ?? (err as Error).name;
    if (typeof code !== 'string' || !UNREADABLE.test(code)) throw err;
    // A user who cannot read their own permission assignments lacks View Setup, and the app
    // cannot tell about the rest: report every required permission, so nothing is assumed.
    missing = Object.keys(REQUIRED_ORG_PERMISSIONS).filter(isRequiredOrgPermission);
  }

  return {
    org: { id: org.Id, name: org.Name, isSandbox: org.IsSandbox, edition: org.OrganizationType },
    user: { id: user.Id, username: user.Username, isActive: user.IsActive },
    missingPermissions: missing,
  };
}

/** The one thing reading API versions needs: a GET on a REST path. */
export interface RestClient {
  request(path: string): PromiseLike<unknown>;
}

/**
 * The newest API version the org supports (e.g. "62.0"), from `GET /services/data/`, which lists
 * every version the org's instance serves. Null when the list cannot be read; that never fails a
 * check, the version is simply unknown until the next one.
 */
export async function latestApiVersion(client: RestClient): Promise<string | null> {
  let versions: unknown;
  try {
    versions = await client.request('/services/data/');
  } catch {
    return null;
  }
  return newestVersion(versions);
}

export function newestVersion(versions: unknown): string | null {
  if (!Array.isArray(versions)) return null;
  let newest: number | null = null;
  for (const entry of versions) {
    const version = (entry as { version?: unknown } | null)?.version;
    if (typeof version !== 'string' || !/^[0-9]{2,3}\.0$/.test(version)) continue;
    const n = Number.parseFloat(version);
    if (newest === null || n > newest) newest = n;
  }
  return newest === null ? null : `${newest}.0`;
}

export interface ApiRequestLimit {
  max: number;
  remaining: number;
}

/**
 * The org's daily API requests (`DailyApiRequests` from REST `/limits`): the rolling 24-hour
 * allowance and how much of it is left. Null when it cannot be read; like the API version, that
 * never fails a check.
 */
export async function dailyApiRequests(
  client: RestClient,
  apiVersion: string,
): Promise<ApiRequestLimit | null> {
  let limits: unknown;
  try {
    limits = await client.request(`/services/data/v${apiVersion}/limits/`);
  } catch {
    return null;
  }
  const daily = (limits as { DailyApiRequests?: { Max?: unknown; Remaining?: unknown } } | null)
    ?.DailyApiRequests;
  const max = daily?.Max;
  const remaining = daily?.Remaining;
  if (!Number.isSafeInteger(max) || !Number.isSafeInteger(remaining)) return null;
  return { max: max as number, remaining: Math.max(0, remaining as number) };
}
