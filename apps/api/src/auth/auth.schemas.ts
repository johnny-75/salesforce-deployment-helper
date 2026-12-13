import { z } from 'zod';
import { normaliseRecoveryCode } from './recovery-codes.js';

const email = z
  .string({ error: 'is required' })
  .trim()
  .toLowerCase()
  .pipe(z.email({ message: 'must be a valid email address' }))
  .refine((value) => value.length <= 254, 'must be at most 254 characters');

const workspace = z
  .string()
  .trim()
  .toLowerCase()
  .min(1, 'must not be empty')
  .max(100, 'must be at most 100 characters');

export const loginSchema = z.object({
  email,
  password: z
    .string({ error: 'is required' })
    .min(1, 'is required')
    .max(1024, 'must be at most 1024 characters'),
  workspace: workspace.optional(),
});
export type LoginInput = z.infer<typeof loginSchema>;

const totpCode = z
  .string({ error: 'is required' })
  .trim()
  .regex(/^\d{3}\s?\d{3}$/, 'must be the 6-digit code from your authenticator app');

/** A one-time token from an emailed or admin-shared link. */
const linkToken = z.string({ error: 'is required' }).min(1, 'is required').max(200);

/** The same rules wherever a user chooses a password (invitation, password reset). */
const newPassword = z
  .string({ error: 'is required' })
  .min(12, 'must be at least 12 characters')
  .max(1024, 'must be at most 1024 characters');

/** Accepted with or without the dash, in any case; parsed to the stored form. */
const recoveryCode = z
  .string({ error: 'is required' })
  .max(40, 'must be a recovery code like abcde-fghjk')
  .transform((value, ctx) => {
    const normalised = normaliseRecoveryCode(value);
    if (normalised === null) {
      ctx.addIssue({ code: 'custom', message: 'must be a recovery code like abcde-fghjk' });
      return z.NEVER;
    }
    return normalised;
  });

/** The second sign-in step: the authenticator code, or one of the user's recovery codes. */
export const mfaVerifySchema = z
  .object({ code: totpCode.optional(), recoveryCode: recoveryCode.optional() })
  .refine(
    (v) => (v.code === undefined) !== (v.recoveryCode === undefined),
    'give either code (from your authenticator app) or recoveryCode, not both',
  );
export type MfaVerifyInput = z.infer<typeof mfaVerifySchema>;

export const regenerateRecoveryCodesSchema = z.object({
  password: z
    .string({ error: 'is required' })
    .min(1, 'is required')
    .max(1024, 'must be at most 1024 characters'),
  code: totpCode,
});
export type RegenerateRecoveryCodesInput = z.infer<typeof regenerateRecoveryCodesSchema>;

export const acceptInvitationSchema = z.object({
  token: linkToken,
  name: z.string().trim().min(1, 'must not be empty').max(200).optional(),
  password: newPassword.optional(),
});
export type AcceptInvitationInput = z.infer<typeof acceptInvitationSchema>;

export const passwordResetCheckSchema = z.object({ token: linkToken });

export const passwordResetCompleteSchema = z
  .object({
    token: linkToken,
    password: newPassword,
    /** When the user has set up an authenticator app, this or `recoveryCode` is required. */
    code: totpCode.optional(),
    recoveryCode: recoveryCode.optional(),
  })
  .refine(
    (v) => v.code === undefined || v.recoveryCode === undefined,
    'give either code (from your authenticator app) or recoveryCode, not both',
  );
export type PasswordResetCompleteInput = z.infer<typeof passwordResetCompleteSchema>;

export const discoverSchema = z.object({ email });

/** Only a path inside the web app, so the sign-in redirect cannot be pointed at another site. */
export function safeReturnTo(value: unknown): string {
  if (typeof value !== 'string') return '/';
  if (!value.startsWith('/') || value.startsWith('//') || value.includes('\\')) return '/';
  if (value.length > 1000 || [...value].some((c) => c.charCodeAt(0) < 0x20)) return '/';
  return value;
}

export const ssoStartSchema = z
  .object({
    email: email.optional(),
    workspace: workspace.optional(),
    returnTo: z.string().optional(),
  })
  .refine((q) => q.email || q.workspace, 'give either email or workspace');
