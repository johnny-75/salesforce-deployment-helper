import { type Database, type OrgConnection, Prisma } from '@sfdh/db';
import {
  type ApiRequestLimit,
  checkOrgAccess,
  dailyApiRequests,
  describeSalesforceError,
  latestApiVersion,
  type OrgAccess,
  type OrgSession,
  type OrgSessionInput,
  openOrgSession,
  type SalesforceAppCredentials,
  type SalesforceProblem,
} from '@sfdh/sf-client';
import type { TokenVault } from '@sfdh/token-vault';
import { type SecretReader, VaultError } from '@sfdh/token-vault/reveal';
import type { OrgConnectionProblem } from '@sfdh/types';

export type OrgCheckOutcome =
  /** The connection no longer exists, was disconnected, or was reconnected while this check ran. */
  | 'gone'
  /** Signed in and read the org. Missing permissions are recorded as a warning. */
  | 'connected'
  /** Could not use the connection; the problem is on the row. */
  | 'error';

/** Opens a Salesforce session; replaced in tests. */
export type SessionOpener = (
  app: SalesforceAppCredentials,
  input: OrgSessionInput,
) => Promise<OrgSession>;

/** Whether this is the job's last try, so temporary problems are recorded rather than retried. */
export interface CheckAttempt {
  final: boolean;
}

const NOT_CONFIGURED: OrgConnectionProblem = {
  code: 'salesforce_not_configured',
  cause: 'The worker has no Salesforce connected app credentials, so it cannot sign in to orgs.',
  fix: 'Whoever runs this deployment should set SALESFORCE_CLIENT_ID (and SALESFORCE_CLIENT_SECRET) on the worker, the same values as on the API.',
};

/** Thrown to make the queue retry a temporary problem. */
export class RetryableOrgCheckError extends Error {
  constructor(readonly problem: SalesforceProblem) {
    super(problem.cause);
    this.name = 'RetryableOrgCheckError';
  }
}

/**
 * Checks a connected org's health: signs in with the stored refresh token (refreshing the access
 * token), reads the org and the connected user, records which required permissions the user lacks
 * and how many of the org's daily API requests are left. Runs after connecting, on "Check again"
 * and every 6 hours. A revoked token makes the connection `error` (Broken, with Reconnect).
 * The refresh token is decrypted for this check only. If Salesforce rotates it, the new one is
 * stored straight away.
 */
export class OrgConnectionChecker {
  constructor(
    private readonly db: Database,
    private readonly reader: SecretReader,
    private readonly vault: TokenVault,
    private readonly app: SalesforceAppCredentials | null,
    private readonly log: (message: string) => void = () => {},
    private readonly open: SessionOpener = openOrgSession,
    private readonly now: () => Date = () => new Date(),
  ) {}

  async check(
    tenantId: string,
    orgConnectionId: string,
    attempt: CheckAttempt = { final: true },
  ): Promise<OrgCheckOutcome> {
    const row = await this.db.withTenant(tenantId, (tx) =>
      tx.orgConnection.findUnique({ where: { id: orgConnectionId } }),
    );
    if (!row?.refreshTokenSecretId) return 'gone';
    if (!this.app) return this.fail(row, NOT_CONFIGURED);
    const app = this.app;
    const secretId = row.refreshTokenSecretId;

    let access: OrgAccess;
    let maxApiVersion: string | null = null;
    let apiRequests: ApiRequestLimit | null = null;
    try {
      access = await this.reader.withSecret(tenantId, secretId, async (token) => {
        const session = await this.open(app, {
          loginUrl: row.loginUrl,
          instanceUrl: row.instanceUrl,
          refreshToken: token,
          onRefreshTokenRotated: (rotated) => this.storeRotated(row, rotated),
        });
        const result = await checkOrgAccess(session.connection, row.sfUserId);
        // Project settings refuse API versions above this. Both reads never fail the check.
        [maxApiVersion, apiRequests] = await Promise.all([
          latestApiVersion(session.connection),
          dailyApiRequests(session.connection, session.connection.version),
        ]);
        await session.rotationsSettled();
        return result;
      });
    } catch (err) {
      if (err instanceof VaultError) {
        return this.fail(row, { code: err.code, cause: err.cause, fix: err.fix });
      }
      const problem = describeSalesforceError(err);
      this.log(`org ${row.id} (${tenantId}): check failed: ${problem.code}`);
      if (problem.retryable && !attempt.final) throw new RetryableOrgCheckError(problem);
      return this.fail(row, problem);
    }

    if (access.org.id !== row.sfOrgId) {
      return this.fail(row, {
        code: 'org_mismatch',
        cause: `The stored token signs in to another org (${access.org.id}) than this connection (${row.sfOrgId}).`,
        fix: 'Connect the org again.',
      });
    }
    if (!access.user.isActive) {
      return this.fail(row, {
        code: 'user_inactive',
        cause: `The connected Salesforce user ${access.user.username} has been deactivated.`,
        fix: 'Reactivate the user in Salesforce, or connect the org again with another (integration) user.',
      });
    }
    // Assigned inside the callback above, which TypeScript does not follow.
    const limits = apiRequests as ApiRequestLimit | null;
    const updated = await this.update(row, {
      status: 'connected',
      orgName: access.org.name,
      orgType: access.org.isSandbox ? 'sandbox' : 'production',
      username: access.user.username,
      missingPermissions: access.missingPermissions,
      // Unreadable this time: keep what an earlier check found.
      ...(maxApiVersion ? { maxApiVersion } : {}),
      ...(limits && { apiRequestsMax: limits.max, apiRequestsRemaining: limits.remaining }),
      lastError: Prisma.DbNull,
    });
    if (updated && access.missingPermissions.length > 0) {
      this.log(`org ${row.id} (${tenantId}): user lacks ${access.missingPermissions.join(', ')}`);
    }
    return updated ? 'connected' : 'gone';
  }

  private async fail(row: OrgConnection, problem: OrgConnectionProblem): Promise<OrgCheckOutcome> {
    const { code, cause, fix } = problem;
    const updated = await this.update(row, {
      status: 'error',
      lastError: { code, cause, fix },
    });
    return updated ? 'error' : 'gone';
  }

  /**
   * Writes the result only if the connection still holds the token this check used: a reconnect
   * while the check ran starts its own check, and this stale result must not overwrite it.
   */
  private async update(
    row: OrgConnection,
    data: Prisma.OrgConnectionUpdateManyMutationInput,
  ): Promise<boolean> {
    const { count } = await this.db.withTenant(row.tenantId, (tx) =>
      tx.orgConnection.updateMany({
        where: { id: row.id, refreshTokenSecretId: row.refreshTokenSecretId },
        data: { ...data, lastCheckedAt: this.now() },
      }),
    );
    return count > 0;
  }

  private async storeRotated(row: OrgConnection, refreshToken: string): Promise<void> {
    const secretId = row.refreshTokenSecretId;
    if (!secretId) return;
    await this.db.withTenant(row.tenantId, (tx) =>
      this.vault.replace(tx, row.tenantId, secretId, refreshToken),
    );
    this.log(`org ${row.id} (${row.tenantId}): Salesforce rotated the refresh token; stored`);
  }
}
