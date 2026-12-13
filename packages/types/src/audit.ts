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
  'user.sessions.revoked': 'Signed a user out everywhere',
  'user.mfa.reset': 'Reset a user’s two-factor authentication',
  'user.password_reset.requested': 'Issued a password reset link',
  'sso_connection.created': 'Added an SSO connection',
  'sso_connection.updated': 'Changed an SSO connection',
  'sso_connection.deleted': 'Removed an SSO connection',
  'sso_domain.verified': 'Verified an SSO email domain',
  'sso_domain.verification_failed': 'SSO email domain verification failed',
  'sso_domain.removed': 'Removed an SSO email domain',
  'audit_log.exported': 'Exported the audit log',
} as const satisfies Record<string, string>;

export type AuditAction = keyof typeof AUDIT_ACTIONS;

export function isAuditAction(value: unknown): value is AuditAction {
  return typeof value === 'string' && Object.hasOwn(AUDIT_ACTIONS, value);
}

/** Who did it: a signed-in user, the app itself (scheduled jobs), or a CI API token (Mode B). */
export const AUDIT_ACTOR_TYPES = ['user', 'system', 'api_token'] as const;
export type AuditActorType = (typeof AUDIT_ACTOR_TYPES)[number];
