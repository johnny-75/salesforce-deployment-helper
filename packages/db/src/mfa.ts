import type { Prisma, User } from './generated/prisma/client.js';

/**
 * Clears a user's authenticator enrolment and deletes their recovery codes, so the next email
 * sign-in enrols again. Returns how many unused codes stopped working, for the audit event. Shared by the admin MFA reset and the `sfdh-db` runbook command.
 */
export async function clearMfaEnrolment(
  tx: Prisma.TransactionClient,
  userId: string,
  extra: Prisma.UserUpdateInput = {},
): Promise<{ user: User; unusedRecoveryCodes: number }> {
  const user = await tx.user.update({
    where: { id: userId },
    data: { ...extra, mfaSecret: null, mfaEnabledAt: null, mfaLastStep: null },
  });
  const unusedRecoveryCodes = await tx.mfaRecoveryCode.count({ where: { userId, usedAt: null } });
  await tx.mfaRecoveryCode.deleteMany({ where: { userId } });
  return { user, unusedRecoveryCodes };
}
