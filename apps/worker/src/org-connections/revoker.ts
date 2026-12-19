import { type Database, type OrgTokenRevocation, recordAuditEvent, SYSTEM_ACTOR } from '@sfdh/db';
import {
  describeSalesforceError,
  type FetchLike,
  type RevokeOutcome,
  revokeRefreshToken,
  type SalesforceProblem,
} from '@sfdh/sf-client';
import type { TokenVault } from '@sfdh/token-vault';
import { type SecretReader, VaultError } from '@sfdh/token-vault/reveal';
import type { OrgConnectionProblem } from '@sfdh/types';

export type RevokeJobOutcome =
  /** Nothing to do: already revoked by an earlier job. */
  | 'gone'
  /** Salesforce revoked the token, or no longer knew it. Token deleted here too. */
  | 'revoked'
  /** The stored token can never be read again, so it can't be revoked; it was deleted. */
  | 'unrevokable'
  /** Not revoked this time; the row stays for the next try. */
  | 'pending';

/** Whether this is the job's last try, so temporary problems are recorded rather than retried. */
export interface RevokeAttempt {
  final: boolean;
}

/** Thrown to make the queue retry a temporary problem. */
export class RetryableRevokeError extends Error {
  constructor(readonly problem: OrgConnectionProblem) {
    super(problem.cause);
    this.name = 'RetryableRevokeError';
  }
}

/** Vault problems that mean the token is gone for good: nothing can ever revoke it from here. */
const UNREADABLE_FOR_GOOD = new Set([
  'secret_not_found',
  'secret_unreadable',
  'tenant_key_destroyed',
]);

const REVOKE_IN_SALESFORCE =
  'To make sure, a Salesforce admin can revoke it in Setup → Connected Apps OAuth Usage.';

/**
 * Revokes a disconnected org's refresh token at Salesforce, then deletes the token and its
 * revocation row in one transaction, with an audit event. A disconnect already cut the token off
 * from the connection; this finishes the job at Salesforce. Temporary failures are retried by the
 * queue, then by the 6-hourly sweep; the token stays encrypted in the vault until then.
 */
export class OrgTokenRevoker {
  constructor(
    private readonly db: Database,
    private readonly reader: SecretReader,
    private readonly vault: TokenVault,
    private readonly log: (message: string) => void = () => {},
    private readonly fetchImpl: FetchLike = fetch,
  ) {}

  async revoke(
    tenantId: string,
    revocationId: string,
    attempt: RevokeAttempt = { final: true },
  ): Promise<RevokeJobOutcome> {
    const row = await this.db.withTenant(tenantId, (tx) =>
      tx.orgTokenRevocation.findUnique({ where: { id: revocationId } }),
    );
    if (!row) return 'gone';

    let outcome: RevokeOutcome;
    try {
      outcome = await this.reader.withSecret(tenantId, row.secretId, (token) =>
        revokeRefreshToken(row.loginUrl, token, this.fetchImpl),
      );
    } catch (err) {
      if (err instanceof VaultError && UNREADABLE_FOR_GOOD.has(err.code)) {
        return this.giveUp(row, { code: err.code, cause: err.cause, fix: REVOKE_IN_SALESFORCE });
      }
      const problem: SalesforceProblem =
        err instanceof VaultError
          ? { code: err.code, cause: err.cause, fix: err.fix, retryable: false }
          : describeSalesforceError(err);
      this.log(`org token revocation ${row.id} (${tenantId}): failed: ${problem.code}`);
      if (problem.retryable && !attempt.final) {
        throw new RetryableRevokeError({
          code: problem.code,
          cause: problem.cause,
          fix: problem.fix,
        });
      }
      return this.stillPending(row, problem);
    }
    return this.finish(row, outcome);
  }

  private async finish(row: OrgTokenRevocation, outcome: RevokeOutcome): Promise<RevokeJobOutcome> {
    const done = await this.db.withTenant(row.tenantId, async (tx) => {
      // Of two jobs for one revocation, only the one that deletes the row writes the event.
      const { count } = await tx.orgTokenRevocation.deleteMany({ where: { id: row.id } });
      if (count === 0) return false;
      await this.vault.delete(tx, row.tenantId, row.secretId);
      await recordAuditEvent(tx, {
        tenantId: row.tenantId,
        action: 'org_connection.access_revoked',
        actor: SYSTEM_ACTOR,
        target: { type: 'org_connection', id: row.orgConnectionId, label: row.orgLabel },
        metadata: {
          orgId: row.sfOrgId,
          loginUrl: row.loginUrl,
          // "already_invalid": Salesforce no longer knew it (revoked there, or expired).
          result: outcome,
          attempts: row.attempts + 1,
          requestedById: row.requestedById,
        },
      });
      return true;
    });
    if (done) this.log(`org ${row.orgConnectionId} (${row.tenantId}): access revoked (${outcome})`);
    return done ? 'revoked' : 'gone';
  }

  /** The token can't be read: delete what is left and say so in the audit log. */
  private async giveUp(
    row: OrgTokenRevocation,
    problem: OrgConnectionProblem,
  ): Promise<RevokeJobOutcome> {
    const done = await this.db.withTenant(row.tenantId, async (tx) => {
      const { count } = await tx.orgTokenRevocation.deleteMany({ where: { id: row.id } });
      if (count === 0) return false;
      await this.vault.delete(tx, row.tenantId, row.secretId);
      await recordAuditEvent(tx, {
        tenantId: row.tenantId,
        action: 'org_connection.revoke_failed',
        actor: SYSTEM_ACTOR,
        target: { type: 'org_connection', id: row.orgConnectionId, label: row.orgLabel },
        metadata: { orgId: row.sfOrgId, reason: problem.code, final: true, fix: problem.fix },
      });
      return true;
    });
    this.log(
      `org token revocation ${row.id} (${row.tenantId}): unreadable, deleted: ${problem.code}`,
    );
    return done ? 'unrevokable' : 'gone';
  }

  /**
   * Records the failure and keeps the row for the sweep. The first failure is audited, so admins
   * see that Salesforce access is not revoked yet; later retries only log.
   */
  private async stillPending(
    row: OrgTokenRevocation,
    problem: SalesforceProblem,
  ): Promise<RevokeJobOutcome> {
    const { code, cause, fix } = problem;
    await this.db.withTenant(row.tenantId, async (tx) => {
      const { count } = await tx.orgTokenRevocation.updateMany({
        where: { id: row.id },
        data: { attempts: { increment: 1 }, lastError: { code, cause, fix } },
      });
      if (count === 0 || row.attempts > 0) return;
      await recordAuditEvent(tx, {
        tenantId: row.tenantId,
        action: 'org_connection.revoke_failed',
        actor: SYSTEM_ACTOR,
        target: { type: 'org_connection', id: row.orgConnectionId, label: row.orgLabel },
        metadata: { orgId: row.sfOrgId, reason: code, final: false, retrying: 'every 6 hours' },
      });
    });
    return 'pending';
  }
}
