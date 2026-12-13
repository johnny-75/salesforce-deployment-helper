import { z } from "zod";
import { apiPost } from "./api-client";

/** Authenticator code: 6 digits, one space in the middle allowed. */
export const authenticatorCodeSchema = z.string().regex(/^\d{3}\s?\d{3}$/);
/** Recovery code: 10 letters and digits, with or without the dash, any case. */
export const recoveryCodeSchema = z.string().regex(/^[a-z0-9]{5}-?[a-z0-9]{5}$/i);

/** Warn when this many recovery codes or fewer are left. */
export const LOW_RECOVERY_CODES = 3;
export function recoveryCodesAreLow(remaining: number): boolean {
  return remaining <= LOW_RECOVERY_CODES;
}

const loginResultSchema = z.discriminatedUnion("status", [
  z.object({
    status: z.literal("mfa_setup_required"),
    otpauthUrl: z.string(),
    secret: z.string(),
  }),
  z.object({ status: z.literal("mfa_required") }),
]);
export type LoginResult = z.infer<typeof loginResultSchema>;

const loginInputSchema = z.object({
  email: z.string().trim().min(1),
  password: z.string().min(1).max(1024),
  workspace: z.string().min(1).optional(),
});
export type LoginInput = z.infer<typeof loginInputSchema>;

/** Step 1 of email sign-in; the API sets a 10-minute cookie that only works for the code step. */
export const login = (input: LoginInput) =>
  apiPost("/api/v1/auth/login", loginResultSchema, loginInputSchema.parse(input));

/** Exactly one of the two: the authenticator code or a recovery code. */
export const verifyInputSchema = z.union([
  z.strictObject({ code: authenticatorCodeSchema }),
  z.strictObject({ recoveryCode: recoveryCodeSchema }),
]);
export type VerifyInput = z.infer<typeof verifyInputSchema>;

const recoveryCodesSchema = z.array(z.string()).length(10);
const verifyResultSchema = z.object({
  status: z.literal("signed_in"),
  /** Only when this code confirmed MFA setup; shown once, never again. */
  recoveryCodes: recoveryCodesSchema.optional(),
  /** Only when the user signed in with a recovery code. */
  recoveryCodesRemaining: z.number().int().min(0).max(10).optional(),
});
export type VerifyResult = z.infer<typeof verifyResultSchema>;

/** Step 2 of email sign-in. */
export const verifyMfa = (input: VerifyInput) =>
  apiPost("/api/v1/auth/mfa/verify", verifyResultSchema, verifyInputSchema.parse(input));

/** A new set needs the password and a current authenticator code; a recovery code is not accepted. */
export const newCodesInputSchema = z.strictObject({
  password: z.string().min(1).max(1024),
  code: authenticatorCodeSchema,
});
export type NewCodesInput = z.infer<typeof newCodesInputSchema>;

/** Replaces the signed-in user's recovery codes; every earlier code stops working. */
export const generateRecoveryCodes = (input: NewCodesInput) =>
  apiPost(
    "/api/v1/auth/mfa/recovery-codes",
    z.object({ recoveryCodes: recoveryCodesSchema }),
    newCodesInputSchema.parse(input),
  );

const discoverResultSchema = z.object({
  /** True only for a verified domain of an enabled SSO connection. */
  sso: z.boolean(),
  /** True when password sign-in is turned off for non-admins. */
  enforced: z.boolean(),
  startUrl: z.string().nullable(),
});
export type SsoDiscovery = z.infer<typeof discoverResultSchema>;

/** Tells the sign-in page whether to offer "Sign in with SSO" for an email. */
export const discoverSso = (email: string) =>
  apiPost("/api/v1/auth/sso/discover", discoverResultSchema, {
    email: z.string().trim().min(1).parse(email),
  });

/** The password is optional only because a workspace with SSO lets the user sign in without one. */
export const invitationInputSchema = z.strictObject({
  token: z.string().min(1),
  name: z.string().min(1).max(200).optional(),
  password: z.string().min(12).max(1024).optional(),
});
export type InvitationInput = z.infer<typeof invitationInputSchema>;

const invitationResultSchema = z.discriminatedUnion("status", [
  ...loginResultSchema.options,
  z.object({ status: z.literal("accepted"), workspace: z.string(), ssoStartUrl: z.string() }),
]);
export type InvitationResult = z.infer<typeof invitationResultSchema>;

/** Activates an invited user; with a password it continues at the code step like a sign-in. */
export const acceptInvitation = (input: InvitationInput) =>
  apiPost(
    "/api/v1/auth/invitations/accept",
    invitationResultSchema,
    invitationInputSchema.parse(input),
  );

/** Ends the current session; answers 204 and is safe when already signed out. */
export const logout = () => apiPost("/api/v1/auth/logout", z.void());
