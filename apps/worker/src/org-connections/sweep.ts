import type { Database } from '@sfdh/db';
import {
  ORG_CHECK_RETRY,
  ORG_REVOKE_RETRY,
  type OrgConnectionCheckJob,
  type OrgTokenRevokeJob,
} from '@sfdh/types';
import type { JobsOptions } from 'bullmq';

/** The part of a BullMQ queue the sweep uses; a list in tests. */
export interface JobAdder {
  add(name: string, data: unknown, opts: JobsOptions): Promise<unknown>;
}

/** Job options shared with the API's queues: the same job IDs, so a queued job is not doubled. */
export const checkJobOptions = (orgConnectionId: string): JobsOptions => ({
  ...ORG_CHECK_RETRY,
  jobId: `check-${orgConnectionId}`,
  removeOnComplete: true,
  removeOnFail: true,
});

export const revokeJobOptions = (revocationId: string): JobsOptions => ({
  ...ORG_REVOKE_RETRY,
  jobId: `revoke-${revocationId}`,
  removeOnComplete: true,
  removeOnFail: true,
});

/**
 * The 6-hourly health sweep: queues a health check for every org that has a token (least recently
 * checked first), and another try for every token still waiting to be revoked at Salesforce. The
 * checks run as ordinary `check` jobs, with their retries and the worker's concurrency limit.
 */
export class OrgHealthSweep {
  constructor(
    private readonly db: Database,
    private readonly queue: JobAdder,
  ) {}

  async run(): Promise<{ checks: number; revocations: number }> {
    const [orgs, revocations] = await Promise.all([
      this.db.listOrgConnectionsForJobs(),
      this.db.listOrgTokenRevocationsForJobs(),
    ]);
    for (const org of orgs) {
      const job: OrgConnectionCheckJob = {
        tenantId: org.tenantId,
        orgConnectionId: org.id,
        requestedBy: null,
      };
      await this.queue.add('check', job, checkJobOptions(org.id));
    }
    for (const revocation of revocations) {
      const job: OrgTokenRevokeJob = { tenantId: revocation.tenantId, revocationId: revocation.id };
      await this.queue.add('revoke', job, revokeJobOptions(revocation.id));
    }
    return { checks: orgs.length, revocations: revocations.length };
  }
}
