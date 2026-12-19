import { describe, expect, it } from 'vitest';
import {
  PERMISSIONS,
  PROJECT_PERMISSIONS,
  ROLE_PERMISSIONS,
  isProjectPermission,
  projectPermissions,
  workspacePermissions,
} from './index.js';

const limited = (role: 'release_manager' | 'developer' | 'viewer') => ({
  role,
  projectScoped: true,
});

describe('roles per project', () => {
  it('keeps connections, users, API tokens and the audit log workspace-wide', () => {
    const workspaceWide = PERMISSIONS.filter((p) => !isProjectPermission(p));
    expect(workspaceWide.sort()).toEqual(
      [
        'api_tokens.manage',
        'audit.view',
        'connections.manage',
        'users.manage',
        'users.view',
      ].sort(),
    );
  });

  it('gives users with all projects their workspace role everywhere', () => {
    const subject = { role: 'developer' as const, projectScoped: false };
    expect(workspacePermissions(subject)).toEqual(ROLE_PERMISSIONS.developer);
    expect(projectPermissions(subject, null)).toEqual(ROLE_PERMISSIONS.developer);
  });

  it('never limits an admin', () => {
    const subject = { role: 'admin' as const, projectScoped: true };
    expect(workspacePermissions(subject)).toEqual(ROLE_PERMISSIONS.admin);
    expect(projectPermissions(subject, null)).toEqual(ROLE_PERMISSIONS.admin);
  });

  it('gives a limited user no project permissions outside a project', () => {
    const perms = workspacePermissions(limited('release_manager'));
    for (const p of PROJECT_PERMISSIONS) expect(perms).not.toContain(p);
    expect(perms).toContain('users.view');
  });

  it('keeps the workspace-wide audit log from limited users, since it names every project', () => {
    expect(workspacePermissions(limited('release_manager'))).not.toContain('audit.view');
    expect(projectPermissions(limited('viewer'), 'release_manager')).not.toContain('audit.view');
  });

  it('gives a limited user no access to projects they are not in', () => {
    expect(projectPermissions(limited('release_manager'), null)).toBeNull();
  });

  it('uses the project role inside a project', () => {
    // Release manager in A, developer in B: may approve and override in A only.
    const subject = limited('viewer');
    const inA = projectPermissions(subject, 'release_manager');
    const inB = projectPermissions(subject, 'developer');
    expect(inA).toContain('deploys.approve');
    expect(inA).toContain('blockers.override');
    expect(inB).not.toContain('deploys.approve');
    expect(inB).not.toContain('blockers.override');
    expect(inB).toContain('releases.create');
  });

  it('never gives a project role workspace-wide permissions it does not have', () => {
    const perms = projectPermissions(limited('viewer'), 'release_manager');
    expect(perms).not.toContain('connections.manage');
    expect(perms).not.toContain('users.manage');
    expect(perms).not.toContain('api_tokens.manage');
  });
});
