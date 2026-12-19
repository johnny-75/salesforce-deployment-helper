/**
 * The audit log's action catalogue. The API only writes actions listed here, and the web app uses
 * the labels for its filter. Later modules (connections, approvals, deploys) add their actions here.
 */
export const AUDIT_ACTIONS = {
  'auth.login.succeeded': 'Signed in',
  'auth.login.failed': 'Sign-in failed',
  'auth.account.locked': 'Account locked after failed sign-ins',
  'auth.logout': 'Signed out',
  'auth.mfa.enrolled': 'Set up two-factor authentication',
  'auth.mfa.recovery_code.used': 'Signed in with a recovery code',
  'auth.mfa.recovery_codes.regenerated': 'Generated new recovery codes',
  'auth.password_reset.completed': 'Reset their password',
  'auth.password_reset.failed': 'Password reset failed',
  'user.invited': 'Invited a user',
  'user.invitation.accepted': 'Accepted an invitation',
  'user.invitation.email_sent': 'Emailed an invitation',
  'user.invitation.email_failed': 'Invitation email could not be sent',
  'user.invitation.cancelled': 'Cancelled an invitation',
  'user.deactivated': 'Deactivated a user',
  'user.reactivated': 'Reactivated a user',
  'user.role.changed': 'Changed a user’s role',
  'user.project_access.changed': 'Changed a user’s projects and project roles',
  'user.sessions.revoked': 'Signed a user out everywhere',
  'user.mfa.reset': 'Reset a user’s two-factor authentication',
  'user.password_reset.requested': 'Issued a password reset link',
  'sso_connection.created': 'Added an SSO connection',
  'sso_connection.updated': 'Changed an SSO connection',
  'sso_connection.deleted': 'Removed an SSO connection',
  'sso_domain.verified': 'Verified an SSO email domain',
  'sso_domain.verification_failed': 'SSO email domain verification failed',
  'sso_domain.removed': 'Removed an SSO email domain',
  'org_connection.connected': 'Connected a Salesforce org',
  'org_connection.reconnected': 'Reconnected a Salesforce org',
  'org_connection.connect_failed': 'Connecting a Salesforce org failed',
  'org_connection.disconnected': 'Disconnected a Salesforce org',
  'org_connection.access_revoked': 'Revoked the app’s access at Salesforce',
  'org_connection.revoke_failed': 'Revoking the app’s access at Salesforce failed',
  'git_installation.connected': 'Installed the GitHub App',
  'git_installation.reconnected': 'Installed the GitHub App again',
  'git_installation.connect_failed': 'Installing the GitHub App failed',
  'git_installation.suspended': 'The GitHub App was suspended on GitHub',
  'git_installation.unsuspended': 'The GitHub App was unsuspended on GitHub',
  'git_installation.removed': 'The GitHub App was uninstalled on GitHub',
  'repo_connection.added': 'A repository was added to the GitHub App',
  'repo_connection.disabled': 'A repository was removed from the GitHub App',
  'project.created': 'Created a project',
  'project.updated': 'Changed a project’s settings',
  'release.created': 'Created a release',
  'release.base_changed': 'Changed the commit a release is compared with',
  'release.prod_retrieval_started': 'Retrieved a release’s components from production',
  'audit_log.exported': 'Exported the audit log',
  'workspace.created': 'Created the workspace',
  'workspace.admin_recovery': 'Recovered admin access (emergency, by an operator)',
  'workspace.admin_recovery.notice_sent': 'Emailed an admin about emergency admin recovery',
  'workspace.admin_recovery.notice_failed': 'Emergency admin recovery email could not be sent',
  'vault.tenant_key.destroyed':
    'Destroyed the workspace’s encryption key (stored tokens unreadable)',
} as const satisfies Record<string, string>;

export type AuditAction = keyof typeof AUDIT_ACTIONS;

export function isAuditAction(value: unknown): value is AuditAction {
  return typeof value === 'string' && Object.hasOwn(AUDIT_ACTIONS, value);
}

/**
 * Who did it: a signed-in user, the app itself (scheduled jobs), a CI API token (Mode B), or a
 * platform operator (workspace creation and emergency admin recovery only).
 */
export const AUDIT_ACTOR_TYPES = ['user', 'system', 'api_token', 'operator'] as const;
export type AuditActorType = (typeof AUDIT_ACTOR_TYPES)[number];

/**
 * The operator audit log's action catalogue: what platform operators did, across workspaces.
 * Actions on a workspace are also written to that workspace's own audit log.
 */
export const OPERATOR_AUDIT_ACTIONS = {
  'operator.created': 'Operator created (sfdh-db create-operator)',
  'operator.setup_reset': 'Operator sign-in reset (sfdh-db create-operator --reset)',
  'operator.disabled': 'Operator disabled (sfdh-db disable-operator)',
  'operator.setup_completed': 'Operator chose a password',
  'operator.mfa.enrolled': 'Operator set up two-factor authentication',
  'operator.login.succeeded': 'Operator signed in',
  'operator.login.failed': 'Operator sign-in failed',
  'operator.account.locked': 'Operator account locked after failed sign-ins',
  'operator.logout': 'Operator signed out',
  'workspace.created': 'Created a workspace',
  'workspace.invitation.resent': 'Sent the first admin’s invitation again',
  'workspace.admin_recovery.password_reset':
    'Emergency recovery: reset an admin’s password and MFA',
  'workspace.admin_recovery.admin_invited': 'Emergency recovery: invited a replacement admin',
} as const satisfies Record<string, string>;

export type OperatorAuditAction = keyof typeof OPERATOR_AUDIT_ACTIONS;

export function isOperatorAuditAction(value: unknown): value is OperatorAuditAction {
  return typeof value === 'string' && Object.hasOwn(OPERATOR_AUDIT_ACTIONS, value);
}
