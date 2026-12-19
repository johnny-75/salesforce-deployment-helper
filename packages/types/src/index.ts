/** Shared domain types used by every app and package. */

export const ROLES = ['admin', 'release_manager', 'developer', 'viewer'] as const;
export type Role = (typeof ROLES)[number];

export const SEVERITIES = ['pass', 'warning', 'blocker'] as const;
export type Severity = (typeof SEVERITIES)[number];

export const CHECK_IDS = ['drift', 'validation', 'preflight', 'backup'] as const;
export type CheckId = (typeof CHECK_IDS)[number];

/** One result produced by a check. Every non-pass finding must say why it happened and what to do next. */
export interface Finding {
  check: CheckId;
  severity: Severity;
  /** Metadata component, e.g. `ApexClass:AccountService`. Absent for org-level findings. */
  component?: string;
  cause: string;
  fix: string;
}

/** Mode A release lifecycle. Any blocker returns the release to `draft`. */
export const RELEASE_STATES = [
  'draft',
  'checking',
  'ready',
  'approved',
  'backing_up',
  'deploying',
  'deployed',
  'failed',
] as const;
export type ReleaseState = (typeof RELEASE_STATES)[number];

export type DeploymentExecutor = 'app' | 'ci';

export type CheckRunResult = 'pass' | 'fail';

/**
 * Permissions from the RBAC matrix in the Security & Compliance Design.
 * The API enforces these; the web app uses the same table to hide actions a role cannot take.
 */
export const PERMISSIONS = [
  'connections.manage',
  'projects.manage',
  'releases.create',
  'checks.run',
  'blockers.override',
  'deploys.approve',
  'api_tokens.manage',
  'reports.view',
  'audit.view',
  'users.view',
  'users.manage',
] as const;
export type Permission = (typeof PERMISSIONS)[number];

export const ROLE_PERMISSIONS: Readonly<Record<Role, readonly Permission[]>> = {
  admin: PERMISSIONS,
  release_manager: [
    'projects.manage',
    'releases.create',
    'checks.run',
    'blockers.override',
    'deploys.approve',
    'reports.view',
    'audit.view',
    'users.view',
  ],
  developer: ['releases.create', 'checks.run', 'reports.view', 'audit.view', 'users.view'],
  viewer: ['reports.view', 'audit.view', 'users.view'],
};

export function can(role: Role, permission: Permission): boolean {
  return ROLE_PERMISSIONS[role].includes(permission);
}

export function isRole(value: unknown): value is Role {
  return typeof value === 'string' && (ROLES as readonly string[]).includes(value);
}

export * from './audit.js';
export * from './sso-domains.js';
export * from './email.js';
export * from './org-connections.js';
export * from './git-connections.js';
export * from './projects.js';
export * from './project-roles.js';
export * from './releases.js';
export * from './prod-retrievals.js';
