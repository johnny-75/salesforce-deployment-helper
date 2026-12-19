/**
 * Roles per project. By default a user's workspace role applies in every project. An admin can
 * instead limit a user to selected projects, with a role in each. Admins always have access to
 * every project. Shared by the API's permission guard and the web app, so both agree.
 */
import { ROLE_PERMISSIONS, type Permission, type Role } from './index.js';

/** Roles a user limited to selected projects can have in one of them. */
export const PROJECT_ROLES = ['release_manager', 'developer', 'viewer'] as const;
export type ProjectRole = (typeof PROJECT_ROLES)[number];

export function isProjectRole(value: unknown): value is ProjectRole {
  return typeof value === 'string' && (PROJECT_ROLES as readonly string[]).includes(value);
}

/** `all`: the workspace role applies in every project. `selected`: only the chosen projects. */
export const PROJECT_ACCESS = ['all', 'selected'] as const;
export type ProjectAccess = (typeof PROJECT_ACCESS)[number];

/**
 * Permissions that belong to project work (releases, checks, approvals, overrides, reports and a
 * project's settings). For a user limited to selected projects they come from the project role.
 * Everything else (connections, users, API tokens, the audit log) stays workspace-wide.
 */
export const PROJECT_PERMISSIONS = [
  'projects.manage',
  'releases.create',
  'checks.run',
  'blockers.override',
  'deploys.approve',
  'reports.view',
] as const satisfies readonly Permission[];
export type ProjectPermission = (typeof PROJECT_PERMISSIONS)[number];

export function isProjectPermission(permission: Permission): permission is ProjectPermission {
  return (PROJECT_PERMISSIONS as readonly string[]).includes(permission);
}

/**
 * Workspace-wide permissions a user limited to selected projects does not get, because what they
 * show spans every project: the audit log names projects the user may not know about.
 */
export const NOT_FOR_PROJECT_SCOPED: readonly Permission[] = ['audit.view'];

/** Who is asking: their workspace role and whether they are limited to selected projects. */
export interface AccessSubject {
  role: Role;
  projectScoped: boolean;
}

/** Limited users only; admins are never limited, whatever the flag says. */
export function isProjectScoped(subject: AccessSubject): boolean {
  return subject.projectScoped && subject.role !== 'admin';
}

/**
 * What the user can do outside any one project. A limited user has no project permissions here,
 * so, for example, they cannot create new projects.
 */
export function workspacePermissions(subject: AccessSubject): Permission[] {
  const all = ROLE_PERMISSIONS[subject.role];
  return isProjectScoped(subject)
    ? all.filter((p) => !isProjectPermission(p) && !NOT_FOR_PROJECT_SCOPED.includes(p))
    : [...all];
}

/**
 * What the user can do in one project: their workspace role, or for a limited user the role in
 * that project on top of their workspace-wide permissions. `null` when they have no access to it.
 */
export function projectPermissions(
  subject: AccessSubject,
  projectRole: ProjectRole | null,
): Permission[] | null {
  if (!isProjectScoped(subject)) return [...ROLE_PERMISSIONS[subject.role]];
  if (!projectRole) return null;
  const inProject = ROLE_PERMISSIONS[projectRole].filter(isProjectPermission);
  return [...workspacePermissions(subject), ...inProject];
}
