/**
 * Projects: a repository tied to a production org, the sandboxes releases are validated in, and
 * the settings every release follows. Shared by the API and the web app.
 */

/** Mode A (`self_deploy`), Mode B (`ci_gate`) or both. */
export const DEPLOY_MODES = ['self_deploy', 'ci_gate', 'both'] as const;
export type DeployMode = (typeof DEPLOY_MODES)[number];

/** Test levels a project can validate with by default. */
export const TEST_LEVELS = ['RunLocalTests', 'RunSpecifiedTests'] as const;
export type TestLevel = (typeof TEST_LEVELS)[number];

/** Roles that hold `blockers.override` and so can be allowed to override in a project. */
export const OVERRIDE_ROLES = ['admin', 'release_manager'] as const;
export type OverrideRole = (typeof OVERRIDE_ROLES)[number];

/** The newest project policy schema. Stored with the policy so older ones can be migrated. */
export const PROJECT_POLICY_VERSION = 1;

/** A project's policy, stored as typed JSON with its schema version. */
export interface ProjectPolicy {
  version: typeof PROJECT_POLICY_VERSION;
  /** Test level validations use unless the release says otherwise. */
  defaultTestLevel: TestLevel;
  /** Roles that may override blockers in this project (never more than hold `blockers.override`). */
  overrideRoles: OverrideRole[];
}

export const DEFAULT_PROJECT_POLICY: ProjectPolicy = {
  version: PROJECT_POLICY_VERSION,
  defaultTestLevel: 'RunLocalTests',
  overrideRoles: ['admin', 'release_manager'],
};

export const DEFAULT_RELEASE_BRANCH_PATTERN = 'release/*';

/** The New project wizard's steps, in order. */
export const PROJECT_WIZARD_STEPS = [
  'name',
  'repository',
  'production_org',
  'validation_orgs',
  'settings',
] as const;
export type ProjectWizardStep = (typeof PROJECT_WIZARD_STEPS)[number];

/** How long a wizard draft is kept after its last change. */
export const PROJECT_DRAFT_TTL_MS = 24 * 60 * 60_000;

/** A problem with a project's settings, shown with its cause and next step. */
export interface ProjectProblem {
  /** The setting it is about, e.g. `prodOrgConnectionId`. */
  field: string;
  code: string;
  cause: string;
  fix: string;
}

/** Metadata API version used when neither the project nor the org check gives one. */
export const DEFAULT_API_VERSION = '62.0';

/**
 * The API version a project's jobs use: its own setting, else the newest its production org
 * supports, else the default.
 */
export function projectApiVersion(
  project: { apiVersion: string | null },
  org: { maxApiVersion: string | null },
): string {
  return project.apiVersion ?? org.maxApiVersion ?? DEFAULT_API_VERSION;
}

/** "62.0" → 62. */
export function apiVersionNumber(version: string): number {
  return Number.parseFloat(version);
}

/**
 * Whether a branch is one releases may be cut from: `*` in the project's release branch pattern
 * matches any characters except `/` (so `release/*` matches `release/1.4`, not `release/1/hotfix`).
 */
export function branchMatchesPattern(pattern: string, branch: string): boolean {
  const source = pattern
    .split('*')
    .map((part) => part.replace(/[.+?^${}()|[\]\\]/g, '\\$&'))
    .join('[^/]*');
  return new RegExp(`^${source}$`).test(branch);
}
