import { z } from 'zod';

const email = z
  .string({ error: 'is required' })
  .trim()
  .toLowerCase()
  .pipe(z.email({ message: 'must be a valid email address' }))
  .refine((value) => value.length <= 254, 'must be at most 254 characters');

const totpCode = z
  .string({ error: 'is required' })
  .trim()
  .regex(/^\d{3}\s?\d{3}$/, 'must be the 6-digit code from your authenticator app');

export const operatorLoginSchema = z.object({
  email,
  password: z
    .string({ error: 'is required' })
    .min(1, 'is required')
    .max(1024, 'must be at most 1024 characters'),
});
export type OperatorLoginInput = z.infer<typeof operatorLoginSchema>;

export const operatorSetupCheckSchema = z.object({
  token: z.string({ error: 'is required' }).min(1, 'is required').max(200),
});

export const operatorSetupSchema = z.object({
  token: z.string({ error: 'is required' }).min(1, 'is required').max(200),
  /** Longer than for customers: an operator can create workspaces and recover admin access. */
  password: z
    .string({ error: 'is required' })
    .min(16, 'must be at least 16 characters')
    .max(1024, 'must be at most 1024 characters'),
});
export type OperatorSetupInput = z.infer<typeof operatorSetupSchema>;

export const operatorMfaSchema = z.object({ code: totpCode });

/**
 * Slug format, reserved words and uniqueness are checked by the service, so each gets its own
 * cause and fix; here it only has to be a string.
 */
export const createWorkspaceSchema = z.object({
  name: z
    .string({ error: 'is required' })
    .trim()
    .min(1, 'must not be empty')
    .max(100, 'must be at most 100 characters'),
  slug: z.string({ error: 'is required' }).trim().max(100, 'must be at most 100 characters'),
  adminEmail: email,
});
export type CreateWorkspaceInput = z.infer<typeof createWorkspaceSchema>;

export const workspaceIdSchema = z.uuid({ message: 'must be a workspace ID' });

/** How the operator confirmed the request is genuine, e.g. a ticket from the company's known contact. */
const confirmation = z
  .string({ error: 'is required' })
  .trim()
  .min(
    10,
    'must say how you confirmed the request (at least 10 characters), e.g. a support ticket number',
  )
  .max(1000, 'must be at most 1000 characters');

export const recoveryPasswordResetSchema = z.object({
  userId: z.uuid({ message: 'must be a user ID' }),
  confirmation,
});
export type RecoveryPasswordResetInput = z.infer<typeof recoveryPasswordResetSchema>;

export const recoveryInviteAdminSchema = z.object({ email, confirmation });
export type RecoveryInviteAdminInput = z.infer<typeof recoveryInviteAdminSchema>;

export const operatorAuditQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(200).default(50),
  /** ID of the last event of the previous page. */
  cursor: z.uuid({ message: 'must be an event ID from the previous page' }).optional(),
});
