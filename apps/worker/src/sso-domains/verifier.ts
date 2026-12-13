import {
  type AuditActor,
  type Database,
  Prisma,
  recordAuditEvent,
  type SsoDomain,
  SYSTEM_ACTOR,
} from '@sfdh/db';
import { SSO_DOMAIN_GRACE_MS, ssoDomainTxtRecord } from '@sfdh/types';
import type { TxtResolver } from './dns.js';

/** Who asked for the check: an admin ("verify now"), or the hourly re-check. */
export type CheckTrigger =
  { type: 'request'; actor: AuditActor; requestId?: string | undefined } | { type: 'recheck' };

export type CheckOutcome =
  /** The claim no longer exists (removed by an admin, or another workspace verified first). */
  | 'gone'
  /** Pending → verified. Other workspaces' claims on the domain were removed. */
  | 'verified'
  /** Was verified, record still there. */
  | 'still_verified'
  /** The record holds this workspace's value, but another workspace verified the domain first. */
  | 'claimed_elsewhere'
  /** Pending and no matching record. */
  | 'not_found'
  /** Verified, record missing, still inside the 7-day grace period. */
  | 'record_missing'
  /** Verified, record missing for 7 days: back to pending. */
  | 'verification_lost'
  /** DNS did not answer; nothing changed. */
  | 'lookup_failed';

const DOMAIN_TARGET = (row: Pick<SsoDomain, 'id' | 'domain'>) => ({
  type: 'sso_domain',
  id: row.id,
  label: row.domain,
});

/** A unique violation, here the one-verified-claim-per-domain index losing a race. */
function isUniqueViolation(err: unknown): boolean {
  if (err instanceof Prisma.PrismaClientKnownRequestError) return err.code === 'P2002';
  return /23505|unique constraint/i.test(String((err as Error)?.message ?? err));
}

/**
 * Checks SSO email domains against DNS and moves them between pending and verified. The only
 * code that looks up verification records; the API just queues checks.
 */
export class SsoDomainVerifier {
  constructor(
    private readonly db: Database,
    private readonly resolveTxt: TxtResolver,
    private readonly log: (message: string) => void = () => {},
    private readonly now: () => Date = () => new Date(),
  ) {}

  /** Checks one claim. Safe to repeat: each outcome leaves the claim in a settled state. */
  async check(tenantId: string, domainId: string, trigger: CheckTrigger): Promise<CheckOutcome> {
    const row = await this.db.withTenant(tenantId, (tx) =>
      tx.ssoDomain.findUnique({ where: { id: domainId } }),
    );
    if (!row) return 'gone';
    const record = ssoDomainTxtRecord(row.domain, row.verificationToken);
    const lookup = await this.resolveTxt(record.name);
    const at = this.now();
    const actor = trigger.type === 'request' ? trigger.actor : SYSTEM_ACTOR;
    const request = trigger.type === 'request' ? { requestId: trigger.requestId } : undefined;

    if (lookup.kind === 'failed') {
      await this.db.withTenant(tenantId, async (tx) => {
        await tx.ssoDomain.updateMany({
          where: { id: row.id },
          data: { lastCheckedAt: at, lastCheckResult: 'lookup_failed' },
        });
        // Only an admin's own request is logged; a flaky resolver on the hourly run is not news.
        if (trigger.type === 'request') {
          await recordAuditEvent(tx, {
            tenantId,
            action: 'sso_domain.verification_failed',
            actor,
            request,
            target: DOMAIN_TARGET(row),
            metadata: { reason: 'lookup_failed', detail: lookup.reason, recordName: record.name },
          });
        }
      });
      this.log(`sso domain ${row.domain} (${tenantId}): DNS lookup failed (${lookup.reason})`);
      return 'lookup_failed';
    }

    const found = lookup.kind === 'records' && lookup.values.includes(record.value);
    if (found) {
      return row.status === 'verified'
        ? this.stillVerified(tenantId, row, at)
        : this.verify(tenantId, row, at, actor, request);
    }
    return row.status === 'verified'
      ? this.recordMissing(tenantId, row, at)
      : this.notFound(tenantId, row, at, trigger, actor, request);
  }

  /** The hourly re-check: every claim of every workspace, one at a time. Returns outcome counts. */
  async recheckAll(): Promise<Partial<Record<CheckOutcome | 'error', number>>> {
    const counts: Partial<Record<CheckOutcome | 'error', number>> = {};
    for (const claim of await this.db.listSsoDomainsForJobs()) {
      let outcome: CheckOutcome | 'error';
      try {
        outcome = await this.check(claim.tenantId, claim.id, { type: 'recheck' });
      } catch (err) {
        // One bad claim must not stop the others from being checked.
        outcome = 'error';
        this.log(
          `sso domain ${claim.domain} (${claim.tenantId}): check failed: ${(err as Error).message}`,
        );
      }
      counts[outcome] = (counts[outcome] ?? 0) + 1;
    }
    return counts;
  }

  private async stillVerified(tenantId: string, row: SsoDomain, at: Date): Promise<CheckOutcome> {
    await this.db.withTenant(tenantId, (tx) =>
      tx.ssoDomain.updateMany({
        where: { id: row.id },
        data: { lastCheckedAt: at, lastCheckResult: 'found', recordMissingSince: null },
      }),
    );
    return 'still_verified';
  }

  private async verify(
    tenantId: string,
    row: SsoDomain,
    at: Date,
    actor: AuditActor,
    request: { requestId?: string | undefined } | undefined,
  ): Promise<CheckOutcome> {
    let updated: number;
    try {
      updated = await this.db.withTenant(tenantId, async (tx) => {
        const { count } = await tx.ssoDomain.updateMany({
          where: { id: row.id, status: 'pending' },
          data: {
            status: 'verified',
            verifiedAt: at,
            lastCheckedAt: at,
            lastCheckResult: 'found',
            recordMissingSince: null,
            verificationLostAt: null,
          },
        });
        if (count > 0) {
          await recordAuditEvent(tx, {
            tenantId,
            action: 'sso_domain.verified',
            actor,
            request,
            target: DOMAIN_TARGET(row),
            metadata: { connectionId: row.connectionId },
          });
        }
        return count;
      });
    } catch (err) {
      if (!isUniqueViolation(err)) throw err;
      // Another workspace verified this domain first. Its own run removes our claim too; doing it
      // here as well means the admin sees the result of this check straight away.
      await this.removeClaim(tenantId, row.id, row.domain, 'verified_by_another_workspace');
      return 'claimed_elsewhere';
    }
    if (updated === 0) return 'gone';
    this.log(`sso domain ${row.domain} verified for tenant ${tenantId}`);
    await this.removeOtherClaims(row.domain, tenantId);
    return 'verified';
  }

  private async notFound(
    tenantId: string,
    row: SsoDomain,
    at: Date,
    trigger: CheckTrigger,
    actor: AuditActor,
    request: { requestId?: string | undefined } | undefined,
  ): Promise<CheckOutcome> {
    await this.db.withTenant(tenantId, async (tx) => {
      await tx.ssoDomain.updateMany({
        where: { id: row.id },
        data: { lastCheckedAt: at, lastCheckResult: 'missing' },
      });
      // A pending domain is re-checked every hour until its record appears; only the admin's
      // own "verify now" is worth an audit event.
      if (trigger.type === 'request') {
        await recordAuditEvent(tx, {
          tenantId,
          action: 'sso_domain.verification_failed',
          actor,
          request,
          target: DOMAIN_TARGET(row),
          metadata: { reason: 'record_not_found', recordName: `_sfdh-verification.${row.domain}` },
        });
      }
    });
    return 'not_found';
  }

  private async recordMissing(tenantId: string, row: SsoDomain, at: Date): Promise<CheckOutcome> {
    const since = row.recordMissingSince ?? at;
    if (at.getTime() - since.getTime() < SSO_DOMAIN_GRACE_MS) {
      await this.db.withTenant(tenantId, (tx) =>
        tx.ssoDomain.updateMany({
          where: { id: row.id },
          data: { lastCheckedAt: at, lastCheckResult: 'missing', recordMissingSince: since },
        }),
      );
      return 'record_missing';
    }
    await this.db.withTenant(tenantId, async (tx) => {
      const { count } = await tx.ssoDomain.updateMany({
        where: { id: row.id, status: 'verified' },
        data: {
          status: 'pending',
          verifiedAt: null,
          lastCheckedAt: at,
          lastCheckResult: 'missing',
          recordMissingSince: null,
          verificationLostAt: at,
        },
      });
      if (count > 0) {
        await recordAuditEvent(tx, {
          tenantId,
          action: 'sso_domain.verification_failed',
          actor: SYSTEM_ACTOR,
          target: DOMAIN_TARGET(row),
          before: { status: 'verified' },
          after: { status: 'pending' },
          metadata: { reason: 'record_missing', missingSince: since.toISOString() },
        });
      }
    });
    this.log(`sso domain ${row.domain} (${tenantId}): record gone 7 days, back to pending`);
    return 'verification_lost';
  }

  /** The first workspace to verify a domain wins: every other workspace's claim is removed. */
  private async removeOtherClaims(domain: string, winnerTenantId: string): Promise<void> {
    const others = (await this.db.listSsoDomainClaims(domain)).filter(
      (c) => c.tenantId !== winnerTenantId,
    );
    for (const claim of others) {
      await this.removeClaim(claim.tenantId, claim.id, domain, 'verified_by_another_workspace');
    }
  }

  private async removeClaim(
    tenantId: string,
    id: string,
    domain: string,
    reason: string,
  ): Promise<void> {
    await this.db.withTenant(tenantId, async (tx) => {
      const existing = await tx.ssoDomain.findUnique({ where: { id } });
      if (!existing) return;
      await tx.ssoDomain.deleteMany({ where: { id } });
      await recordAuditEvent(tx, {
        tenantId,
        action: 'sso_domain.removed',
        actor: SYSTEM_ACTOR,
        target: { type: 'sso_domain', id, label: domain },
        before: { domain, status: existing.status, connectionId: existing.connectionId },
        metadata: { reason },
      });
    });
    this.log(`sso domain ${domain}: removed tenant ${tenantId}'s claim (${reason})`);
  }
}
