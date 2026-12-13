/**
 * Outgoing email, shared by the API (which queues emails) and the worker (which sends them over
 * SMTP). Every email the app sends goes through this one queue; later emails (password reset,
 * deploy notifications) add a variant to {@link EmailJob}.
 */

/** Queue the API adds email jobs to and the worker sends from. */
export const EMAIL_QUEUE = 'email';

/** Tries per email before it counts as failed: about 4 hours of retries with backoff. */
export const EMAIL_ATTEMPTS = 8;

/** First retry after 1 minute, then doubling (1, 2, 4 … 64 minutes). */
export const EMAIL_BACKOFF_MS = 60_000;

/**
 * The invitation email. Carries the link token because only its hash is stored; the worker
 * checks the token is still the user's current one before sending, so a replaced or accepted
 * invitation is never emailed. The job is removed from Redis once it finishes or finally fails.
 */
export interface InvitationEmailJob {
  template: 'invitation';
  tenantId: string;
  userId: string;
  token: string;
  /** Request that issued the invitation, so the email's audit event links back to it. */
  requestId?: string | undefined;
}

/**
 * Tells every active admin of a workspace that a platform operator used emergency admin recovery
 * on it, so an admin who did not ask for it can raise the alarm. Holds no link or token: the
 * worker reads the audit event and the admins from the database.
 */
export interface AdminRecoveryNoticeEmailJob {
  template: 'admin_recovery_notice';
  tenantId: string;
  /** The workspace audit event (`workspace.admin_recovery`) describing what was done. */
  auditEventId: string;
  requestId?: string | undefined;
}

export type EmailJob = InvitationEmailJob | AdminRecoveryNoticeEmailJob;
export type EmailTemplate = EmailJob['template'];
