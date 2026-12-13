import type { AuditAction, AuditActorType } from '@sfdh/types';
import type { Prisma } from './generated/prisma/client.js';

/** Who did it. `id` is null for the system, and for failed sign-ins by an unknown person. */
export interface AuditActor {
  type: AuditActorType;
  id: string | null;
  email: string | null;
}

/** Where the request came from. Empty for scheduled jobs. */
export interface AuditRequest {
  ip?: string | undefined;
  userAgent?: string | undefined;
  requestId?: string | undefined;
}

export interface AuditTarget {
  type: string;
  id: string;
  /** Readable name at the time: an email, a connection name. */
  label?: string | null | undefined;
}

export interface AuditEventInput {
  tenantId: string;
  action: AuditAction;
  actor: AuditActor;
  target?: AuditTarget | undefined;
  /** Only the fields that changed, or a snapshot. Secret-looking keys are removed. */
  before?: Record<string, unknown> | undefined;
  after?: Record<string, unknown> | undefined;
  metadata?: Record<string, unknown> | undefined;
  request?: AuditRequest | undefined;
}

export const SYSTEM_ACTOR: AuditActor = { type: 'system', id: null, email: null };

/** Keys that never reach the audit log, however a caller builds before/after. */
const SECRET_KEY = /secret|password|token|hash|private|cookie|^mfa(secret|laststep)$/i;

/** Drops secret-looking keys at any depth, so a careless snapshot cannot leak a credential. */
export function redactAuditValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(redactAuditValue);
  if (value instanceof Date) return value.toISOString();
  if (typeof value === 'bigint') return value.toString();
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, inner] of Object.entries(value)) {
      if (SECRET_KEY.test(key)) continue;
      if (inner === undefined) continue;
      out[key] = redactAuditValue(inner);
    }
    return out;
  }
  return value;
}

function json(value: Record<string, unknown> | undefined): Prisma.InputJsonValue | undefined {
  return value === undefined ? undefined : (redactAuditValue(value) as Prisma.InputJsonValue);
}

const clip = (value: string | null | undefined, max: number) =>
  value === undefined || value === null ? null : value.slice(0, max);

/**
 * Writes one audit event in the caller's tenant transaction, so the event and the change it
 * describes commit or roll back together. The database sets the timestamp. Returns the event ID.
 */
export async function recordAuditEvent(
  tx: Prisma.TransactionClient,
  input: AuditEventInput,
): Promise<string> {
  const before = json(input.before);
  const after = json(input.after);
  const metadata = json(input.metadata);
  const { id } = await tx.auditEvent.create({
    data: {
      tenantId: input.tenantId,
      action: input.action,
      actorType: input.actor.type,
      actorId: input.actor.id,
      actorEmail: clip(input.actor.email, 320),
      targetType: input.target?.type ?? null,
      targetId: clip(input.target?.id, 200),
      targetLabel: clip(input.target?.label, 320),
      ...(before !== undefined && { before }),
      ...(after !== undefined && { after }),
      ...(metadata !== undefined && { metadata }),
      ip: clip(input.request?.ip, 64),
      userAgent: clip(input.request?.userAgent, 512),
      requestId: clip(input.request?.requestId, 128),
    },
    select: { id: true },
  });
  return id;
}

/** The fields of `after` whose values differ from `before`, as a before/after pair. */
export function auditDiff<T extends Record<string, unknown>>(
  before: T,
  after: T,
): { before: Partial<T>; after: Partial<T> } | null {
  const was: Partial<T> = {};
  const now: Partial<T> = {};
  for (const key of Object.keys(after) as (keyof T)[]) {
    if (JSON.stringify(before[key]) !== JSON.stringify(after[key])) {
      was[key] = before[key];
      now[key] = after[key];
    }
  }
  return Object.keys(now).length === 0 ? null : { before: was, after: now };
}
