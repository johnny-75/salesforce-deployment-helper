import { Inject, Injectable } from '@nestjs/common';
import { Database, type Prisma } from '@sfdh/db';
import {
  isProjectScoped,
  type Permission,
  PROJECT_ROLES,
  projectPermissions,
  type ProjectRole,
  ROLE_PERMISSIONS,
} from '@sfdh/types';
import type { Principal } from './principal.js';

/** A user's access to one project. */
export interface ProjectGrant {
  /** The role that applies in the project: the project role for limited users. */
  role: Principal['role'];
  permissions: Permission[];
}

/** Projects a principal may see: every project, or only those they have a role in. */
export function visibleProjectsWhere(principal: Principal): Prisma.ProjectWhereInput {
  return isProjectScoped(principal) ? { memberships: { some: { userId: principal.userId } } } : {};
}

/** The grant for a project, given the user's role in it (only read for limited users). */
export function grantOf(
  principal: Principal,
  projectRole: ProjectRole | null,
): ProjectGrant | null {
  const permissions = projectPermissions(principal, projectRole);
  if (!permissions) return null;
  return {
    role: isProjectScoped(principal) && projectRole ? projectRole : principal.role,
    permissions,
  };
}

/** The least project role that grants a permission, for "ask an admin for …" messages. */
export function leastProjectRoleWith(permission: Permission): ProjectRole | null {
  const fromLeast = [...PROJECT_ROLES].reverse();
  return fromLeast.find((role) => ROLE_PERMISSIONS[role].includes(permission)) ?? null;
}

/**
 * Resolves what a user may do in a project, in one place: the workspace role for everyone not
 * limited to selected projects (no query), else their project membership (one indexed lookup).
 */
@Injectable()
export class ProjectAccessService {
  constructor(@Inject(Database) private readonly db: Database) {}

  /** `null`: the user has no access to the project, or it does not exist (for limited users). */
  async grant(principal: Principal, projectId: string): Promise<ProjectGrant | null> {
    if (!isProjectScoped(principal)) return grantOf(principal, null);
    const membership = await this.db.withTenant(principal.tenantId, (tx) =>
      tx.projectMembership.findUnique({
        where: { userId_projectId: { userId: principal.userId, projectId } },
        select: { role: true },
      }),
    );
    return grantOf(principal, membership?.role ?? null);
  }
}
