import { Inject, Injectable } from '@nestjs/common';
import { Database } from '@sfdh/db';
import { OPERATOR_AUDIT_ACTIONS, type OperatorAuditAction } from '@sfdh/types';

export interface OperatorAuditEventDto {
  id: string;
  occurredAt: string;
  action: string;
  /** Readable label for the action. */
  label: string;
  operator: { id: string | null; email: string | null };
  target: { type: string; id: string | null; label: string | null } | null;
  metadata: unknown;
  ip: string | null;
  userAgent: string | null;
  requestId: string | null;
}

export interface OperatorAuditPage {
  events: OperatorAuditEventDto[];
  /** Pass as `cursor` for the next (older) page; null on the last page. */
  nextCursor: string | null;
}

@Injectable()
export class OperatorAuditService {
  constructor(@Inject(Database) private readonly db: Database) {}

  async list(query: { limit: number; cursor?: string | undefined }): Promise<OperatorAuditPage> {
    const rows = await this.db.withOperators((tx) =>
      tx.operatorAuditEvent.findMany({
        orderBy: [{ occurredAt: 'desc' }, { id: 'desc' }],
        take: query.limit + 1,
        ...(query.cursor && { cursor: { id: query.cursor }, skip: 1 }),
      }),
    );
    const page = rows.slice(0, query.limit);
    return {
      events: page.map((e) => ({
        id: e.id,
        occurredAt: e.occurredAt.toISOString(),
        action: e.action,
        label: OPERATOR_AUDIT_ACTIONS[e.action as OperatorAuditAction] ?? e.action,
        operator: { id: e.operatorId, email: e.operatorEmail },
        target: e.targetType ? { type: e.targetType, id: e.targetId, label: e.targetLabel } : null,
        metadata: e.metadata,
        ip: e.ip,
        userAgent: e.userAgent,
        requestId: e.requestId,
      })),
      nextCursor: rows.length > query.limit ? (page.at(-1)?.id ?? null) : null,
    };
  }
}
