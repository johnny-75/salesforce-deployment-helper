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
