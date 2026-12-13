import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  type AuditActor,
  type AuditEventInput,
  type AuditRequest,
  Database,
  recordAuditEvent,
  type TenantTx,
} from '@sfdh/db';
import type { Principal } from '../auth/principal.js';

/** The part of every audit event that comes from the signed-in user and their request. */
export interface AuditOrigin {
  tenantId: string;
  actor: AuditActor;
  request: AuditRequest;
}

export function originOf(principal: Principal): AuditOrigin {
  return {
    tenantId: principal.tenantId,
    actor: { type: 'user', id: principal.userId, email: principal.email },
    request: principal.request,
  };
}

/**
 * Writes the audit log. Every module that changes something a customer must be able to account
 * for (sign-in, users, connections, approvals, deploys) calls {@link AuditService.record} inside
 * the same tenant transaction as the change, so neither commits without the other.
 */
@Injectable()
export class AuditService {
  readonly #logger = new Logger('Audit');

  constructor(@Inject(Database) private readonly db: Database) {}

  /** In the caller's transaction: the event commits or rolls back with the change. */
  record(tx: TenantTx, event: AuditEventInput): Promise<string> {
    return recordAuditEvent(tx, event);
  }

  /**
   * In a transaction of its own, for things that are recorded because they failed (a wrong
   * password, a locked account), where the caller's transaction rolls back or never existed.
   * A failure to write is logged and swallowed so the user still sees the original error.
   */
  async recordAlone(event: AuditEventInput): Promise<void> {
    try {
      await this.db.withTenant(event.tenantId, (tx) => recordAuditEvent(tx, event));
    } catch (err) {
      this.#logger.error(
        `Could not write audit event ${event.action} (request ${event.request?.requestId ?? 'none'})`,
        err instanceof Error ? err.stack : String(err),
      );
    }
  }
}
