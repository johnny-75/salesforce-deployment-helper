import { describe, expect, it } from 'vitest';
import { PERMISSIONS, ROLES, can, type Permission, type Role } from './index.js';

// The RBAC matrix from the Security & Compliance Design, row by row. A change here is a
// security decision: update the design doc first.
const MATRIX: Record<Permission, Record<Role, boolean>> = {
  'connections.manage': { admin: true, release_manager: false, developer: false, viewer: false },
  'projects.manage': { admin: true, release_manager: true, developer: false, viewer: false },
  'releases.create': { admin: true, release_manager: true, developer: true, viewer: false },
  'checks.run': { admin: true, release_manager: true, developer: true, viewer: false },
  'blockers.override': { admin: true, release_manager: true, developer: false, viewer: false },
  'deploys.approve': { admin: true, release_manager: true, developer: false, viewer: false },
  'api_tokens.manage': { admin: true, release_manager: false, developer: false, viewer: false },
  'reports.view': { admin: true, release_manager: true, developer: true, viewer: true },
  'audit.view': { admin: true, release_manager: true, developer: true, viewer: true },
  'users.view': { admin: true, release_manager: true, developer: true, viewer: true },
  'users.manage': { admin: true, release_manager: false, developer: false, viewer: false },
};

describe('RBAC matrix', () => {
  it('covers every permission', () => {
    expect(Object.keys(MATRIX).sort()).toEqual([...PERMISSIONS].sort());
  });

  for (const permission of PERMISSIONS) {
    for (const role of ROLES) {
      it(`${role} ${MATRIX[permission][role] ? 'can' : 'cannot'} ${permission}`, () => {
        expect(can(role, permission)).toBe(MATRIX[permission][role]);
      });
    }
  }
});
