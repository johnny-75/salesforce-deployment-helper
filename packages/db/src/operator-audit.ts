import type { OperatorAuditAction } from '@sfdh/types';
import { type AuditRequest, type AuditTarget, redactAuditValue } from './audit.js';
import type { Prisma } from './generated/prisma/client.js';

/** The operator who acted. `id` is null for failed sign-ins by an unknown email and for the CLI. */
export interface OperatorActor {
  id: string | null;
  email: string | null;
}

export interface OperatorAuditEventInput {
  action: OperatorAuditAction;
  operator: OperatorActor;
  target?: AuditTarget | undefined;
  metadata?: Record<string, unknown> | undefined;
  request?: AuditRequest | undefined;
}

const clip = (value: string | null | undefined, max: number) =>
  value === undefined || value === null ? null : value.slice(0, max);

/** Writes one event to the operator audit log, in the caller's transaction. */
export async function recordOperatorAuditEvent(
  tx: Pick<Prisma.TransactionClient, 'operatorAuditEvent'>,
  input: OperatorAuditEventInput,
): Promise<void> {
  await tx.operatorAuditEvent.create({
    data: {
      action: input.action,
      operatorId: input.operator.id,
      operatorEmail: clip(input.operator.email, 320),
      targetType: input.target?.type ?? null,
      targetId: clip(input.target?.id, 200),
      targetLabel: clip(input.target?.label, 320),
      ...(input.metadata !== undefined && {
        metadata: redactAuditValue(input.metadata) as Prisma.InputJsonValue,
      }),
      ip: clip(input.request?.ip, 64),
      userAgent: clip(input.request?.userAgent, 512),
      requestId: clip(input.request?.requestId, 128),
    },
    select: { id: true },
  });
}
