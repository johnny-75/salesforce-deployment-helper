import type { Prisma } from './generated/prisma/client.js';

/**
 * SSO connections that make a workspace require SSO for everyone but admins: enabled, enforced,
 * and with at least one verified email domain. A connection whose domains are all pending does
 * not enforce, so a workspace cannot lock its users out of password sign-in before it has proved
 * it owns the domain they sign in with.
 */
export const ENFORCING_SSO_CONNECTION = {
  enabled: true,
  enforced: true,
  domains: { some: { status: 'verified' } },
} as const satisfies Prisma.SsoConnectionWhereInput;

/** Does the workspace in this tenant transaction require SSO for non-admins? */
export async function ssoEnforced(tx: Prisma.TransactionClient): Promise<boolean> {
  return (await tx.ssoConnection.count({ where: ENFORCING_SSO_CONNECTION })) > 0;
}
