/**
 * Git repository connections, shared by the API (which runs the GitHub App installation, receives
 * webhooks and queues syncs) and the worker (which signs in as the installation and lists its
 * repositories). Installation tokens are minted per job and never stored.
 */

/** Queue the API adds "sync this installation" jobs to. */
export const GIT_INSTALLATION_QUEUE = 'git-installations';

/** Git hosts. GitHub first; GitLab and Bitbucket plug in behind the same provider interface later. */
export const GIT_PROVIDERS = ['github'] as const;
export type GitProviderId = (typeof GIT_PROVIDERS)[number];

/**
 * `active`: installed; its selected repositories can be used.
 * `suspended`: suspended on GitHub; nothing can be read until it is unsuspended.
 * `removed`: uninstalled on GitHub; its repositories are disabled for good.
 */
export const GIT_INSTALLATION_STATUSES = ['active', 'suspended', 'removed'] as const;
export type GitInstallationStatus = (typeof GIT_INSTALLATION_STATUSES)[number];

/** `active`: selectable for projects. `disabled`: no longer in the installation (see the reason). */
export const REPO_CONNECTION_STATUSES = ['active', 'disabled'] as const;
export type RepoConnectionStatus = (typeof REPO_CONNECTION_STATUSES)[number];

export const REPO_DISABLED_REASONS = {
  removed_from_installation: 'The repository was removed from the GitHub App installation.',
  installation_removed: 'The GitHub App was uninstalled.',
} as const satisfies Record<string, string>;
export type RepoDisabledReason = keyof typeof REPO_DISABLED_REASONS;

export function isRepoDisabledReason(value: unknown): value is RepoDisabledReason {
  return typeof value === 'string' && Object.hasOwn(REPO_DISABLED_REASONS, value);
}

/**
 * Repository permissions the GitHub App is registered with, and needs. Nothing else: it cannot
 * write code, open pull requests or read issues.
 */
export const GITHUB_APP_PERMISSIONS = {
  contents: 'read',
  metadata: 'read',
  checks: 'write',
  statuses: 'write',
} as const satisfies Record<string, 'read' | 'write'>;

export type GitHubAppPermission = keyof typeof GITHUB_APP_PERMISSIONS;

/** A problem with a Git connection, shown to users with its cause and next step. */
export interface GitConnectionProblem {
  code: string;
  cause: string;
  fix: string;
}

/** "Sync this installation": after installing, after a webhook, or when someone asks. */
export interface GitInstallationSyncJob {
  tenantId: string;
  gitInstallationId: string;
  /** Who asked, for logs. Null for webhooks. */
  requestedBy: { id: string; email: string } | null;
  requestId?: string | undefined;
}
