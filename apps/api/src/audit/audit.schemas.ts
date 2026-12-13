import { AUDIT_ACTOR_TYPES, isAuditAction } from '@sfdh/types';
import { z } from 'zod';

export const AUDIT_PAGE_DEFAULT = 50;
export const AUDIT_PAGE_MAX = 200;

const dateTime = z.iso.datetime({ offset: true }).transform((value) => new Date(value));

/** Filters shared by the list and the export. Every filter is optional; together they AND. */
export const auditFilterSchema = z
  .object({
    /** One action, or several separated by commas. */
    action: z
      .string()
      .trim()
      .min(1)
      .transform((value) => value.split(',').map((a) => a.trim()))
      .refine((actions) => actions.every(isAuditAction), {
        message: 'contains an unknown action; GET /v1/audit-events/actions lists them',
      })
      .optional(),
    actorType: z.enum(AUDIT_ACTOR_TYPES).optional(),
    actorId: z.uuid().optional(),
    /** Part of the actor's email, case-insensitive. */
    actorEmail: z.string().trim().min(1).max(320).optional(),
    targetType: z.string().trim().min(1).max(64).optional(),
    targetId: z.string().trim().min(1).max(200).optional(),
    /** Inclusive lower bound. */
    from: dateTime.optional(),
    /** Exclusive upper bound. */
    to: dateTime.optional(),
  })
  .refine((f) => !f.from || !f.to || f.from < f.to, {
    message: 'from must be earlier than to',
    path: ['from'],
  });

export type AuditFilter = z.infer<typeof auditFilterSchema>;

export const auditListSchema = z.intersection(
  auditFilterSchema,
  z.object({
    limit: z.coerce.number().int().min(1).max(AUDIT_PAGE_MAX).default(AUDIT_PAGE_DEFAULT),
    cursor: z.string().min(1).max(200).optional(),
  }),
);

export const auditExportSchema = z.intersection(
  auditFilterSchema,
  z.object({ format: z.enum(['csv', 'json']).default('csv') }),
);
