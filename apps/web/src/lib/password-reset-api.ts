import { queryOptions } from "@tanstack/react-query";
import { z } from "zod";
import { apiGet, apiPost } from "./api-client";

export const userSchema = z.object({
  id: z.string(),
  email: z.string(),
  name: z.string().nullable(),
  role: z.enum(["admin", "release_manager", "developer", "viewer"]),
  status: z.enum(["invited", "active", "disabled"]),
  hasPassword: z.boolean(),
  mfaEnabled: z.boolean(),
  /** `all`: the role applies in every project. `selected`: only in `projects`, with their roles. */
  projectAccess: z.enum(["all", "selected"]),
  projects: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      role: z.enum(["release_manager", "developer", "viewer"]),
    }),
  ),
  invitedAt: z.string().nullable().optional(),
  inviteExpiresAt: z.string().nullable().optional(),
  lastLoginAt: z.string().nullable().optional(),
  createdAt: z.string().optional(),
});
export const meQuery = queryOptions({
  queryKey: ["me"],
  queryFn: ({ signal }) =>
    apiGet(
      "/api/v1/me",
      z.object({
        user: userSchema,
        permissions: z.array(z.string()),
        tenant: z.object({ id: z.string(), name: z.string(), slug: z.string() }),
        /** Unused MFA recovery codes left, 0–10; always 0 for SSO-only users. */
        recoveryCodesRemaining: z.number().int().min(0).max(10),
      }),
      signal,
    ),
  retry: false,
});
export const usersQuery = queryOptions({
  queryKey: ["users"],
  queryFn: ({ signal }) =>
    apiGet("/api/v1/users", z.object({ users: z.array(userSchema) }), signal),
  retry: false,
});
export function canIssuePasswordReset(permissions: string[], status: string): boolean {
  return permissions.includes("users.manage") && status === "active";
}
export const resetInfoSchema = z.object({
  email: z.string(),
  workspace: z.object({ name: z.string(), slug: z.string() }),
  mfaRequired: z.boolean(),
  recoveryCodesAvailable: z.boolean(),
  expiresAt: z.string(),
});
export type ResetInfo = z.infer<typeof resetInfoSchema>;
export const resetInputSchema = z
  .object({
    token: z.string().min(1),
    password: z.string().min(12).max(1024),
    code: z
      .string()
      .regex(/^\d{3}\s?\d{3}$/)
      .optional(),
    recoveryCode: z
      .string()
      .regex(/^[a-z0-9]{5}-?[a-z0-9]{5}$/i)
      .optional(),
  })
  .refine((value) => !(value.code && value.recoveryCode), "Use one verification method.");
export type ResetInput = z.infer<typeof resetInputSchema>;
export const checkResetLink = (token: string) =>
  apiPost("/api/v1/auth/password-reset/check", resetInfoSchema, { token });
export const completeReset = (input: ResetInput) =>
  apiPost(
    "/api/v1/auth/password-reset/complete",
    z.object({ status: z.literal("password_changed"), email: z.string(), workspace: z.string() }),
    resetInputSchema.parse(input),
  );
export const issueResetLink = (id: string) =>
  apiPost(
    `/api/v1/users/${encodeURIComponent(id)}/password-reset`,
    z.object({
      user: userSchema,
      resetUrl: z.string().url(),
      expiresAt: z.string(),
      mfaRequired: z.boolean(),
    }),
  );
