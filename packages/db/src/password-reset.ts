import { createHash, randomBytes } from 'node:crypto';
import { type AuditActor, type AuditRequest, recordAuditEvent } from './audit.js';
import type { Prisma, User } from './generated/prisma/client.js';
import { clearMfaEnrolment } from './mfa.js';
import { ssoEnforced } from './sso-policy.js';

/** A reset link works for one hour. */
export const PASSWORD_RESET_TTL_MS = 60 * 60_000;
/** Wrong MFA codes on one link before it is cancelled. */
export const MAX_PASSWORD_RESET_FAILURES = 5;

/** Path of the web app page that opens a reset link. */
export function passwordResetPath(token: string): string {
  return `/reset-password/${token}`;
}

export function passwordResetTokenHash(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

export type IssuePasswordResetResult =
  | { ok: true; user: User; token: string; expiresAt: Date }
  | {
      ok: false;
      /** `sso_required`: the workspace enforces SSO and the user is not an admin. */
      reason: 'not_found' | 'not_active' | 'sso_required';
      user?: User;
    };

/**
 * Issues a one-time password reset link for a user, replacing any earlier link, and writes the
 * audit event in the same transaction. Shared by the API (an admin) and the `sfdh-db` runbook
 * command (when the only admin is locked out), so both apply the same rules.
 */
export async function issuePasswordReset(
  tx: Prisma.TransactionClient,
  input: {
    tenantId: string;
    where: { id: string } | { email: string };
    actor: AuditActor;
    request?: AuditRequest;
    /** How the link was issued, kept on the audit event. */
    via: 'api' | 'runbook' | 'operator_console';
    /** Extra metadata for both audit events (emergency recovery adds its confirmation note). */
    metadata?: Record<string, unknown>;
    /**
     * Also clear the authenticator enrolment and recovery codes (lost phone), with its own `user.mfa.reset` audit
     * event. For the runbook and emergency admin recovery; in the app an admin resets MFA
     * separately.
     */
    resetMfa?: boolean;
  },
): Promise<IssuePasswordResetResult> {
  const target = await tx.user.findFirst({ where: input.where });
  if (!target) return { ok: false, reason: 'not_found' };
  if (target.status !== 'active') return { ok: false, reason: 'not_active', user: target };
  if (target.role !== 'admin') {
    // Users of a workspace that enforces SSO sign in through the identity provider; only admins
    // keep a password, as a break-glass route.
    if (await ssoEnforced(tx)) return { ok: false, reason: 'sso_required', user: target };
  }

  const mfaWasEnabled = target.mfaEnabledAt !== null;
  if (input.resetMfa) {
    const { unusedRecoveryCodes } = await clearMfaEnrolment(tx, target.id);
    await recordAuditEvent(tx, {
      tenantId: input.tenantId,
      action: 'user.mfa.reset',
      actor: input.actor,
      target: { type: 'user', id: target.id, label: target.email },
      before: { mfaEnabled: mfaWasEnabled },
      after: { mfaEnabled: false },
      metadata: { ...input.metadata, via: input.via, unusedRecoveryCodes },
      ...(input.request && { request: input.request }),
    });
  }

  const token = randomBytes(32).toString('base64url');
  const expiresAt = new Date(Date.now() + PASSWORD_RESET_TTL_MS);
  const user = await tx.user.update({
    where: { id: target.id },
    data: {
      passwordResetTokenHash: passwordResetTokenHash(token),
      passwordResetExpiresAt: expiresAt,
      passwordResetFailures: 0,
    },
  });
  await recordAuditEvent(tx, {
    tenantId: input.tenantId,
    action: 'user.password_reset.requested',
    actor: input.actor,
    target: { type: 'user', id: user.id, label: user.email },
    metadata: {
      ...input.metadata,
      expiresAt,
      via: input.via,
      replacedEarlierLink: target.passwordResetTokenHash !== null,
      mfaRequired: user.mfaEnabledAt !== null,
    },
    ...(input.request && { request: input.request }),
  });
  return { ok: true, user, token, expiresAt };
}
