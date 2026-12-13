import { infiniteQueryOptions, queryOptions } from "@tanstack/react-query";
import { z } from "zod";
import { ApiError, apiGet, apiPost } from "./api-client";
import { authenticatorCodeSchema } from "./mfa-api";

// The operator console's API (docs/sprint-1/operator.md). It has its own session cookie:
// a customer session, admins included, is refused by every endpoint here.

/** The console's pages; they never use the customer session or the customer frame. */
export function isOperatorPath(pathname: string): boolean {
  return pathname === "/operator" || pathname.startsWith("/operator/");
}

/** Operator pages that work without an operator session: sign-in and the setup link. */
export function isOperatorPublicPath(pathname: string): boolean {
  return pathname === "/operator/login" || pathname.startsWith("/operator/setup/");
}

/** Why the API says the operator must sign in (again), or null for any other failure. */
export function operatorSignedOutReason(
  error: unknown,
): "operator_unauthenticated" | "mfa_required" | null {
  if (!(error instanceof ApiError) || error.status !== 401) return null;
  return error.code === "operator_unauthenticated" || error.code === "mfa_required"
    ? error.code
    : null;
}

function checked<T>(schema: z.ZodType<T>, input: unknown): T {
  const parsed = schema.safeParse(input);
  if (!parsed.success)
    throw new ApiError(
      parsed.error.issues.map((issue) => issue.message).join(" "),
      "Correct this and try again.",
    );
  return parsed.data;
}

const email = z
  .string()
  .trim()
  .toLowerCase()
  .pipe(z.email("Enter a valid email address.").max(254, "The email address is too long."));

/** Operators need a longer password than workspace users. */
export const OPERATOR_PASSWORD_MIN = 16;
const operatorPassword = z
  .string()
  .min(OPERATOR_PASSWORD_MIN, `The password must be at least ${OPERATOR_PASSWORD_MIN} characters.`)
  .max(1024, "The password must be at most 1024 characters.");

const mfaStepSchema = z.discriminatedUnion("status", [
  z.object({ status: z.literal("mfa_setup_required"), otpauthUrl: z.string(), secret: z.string() }),
  z.object({ status: z.literal("mfa_required") }),
]);
export type OperatorMfaStep = z.infer<typeof mfaStepSchema>;

const setupLinkSchema = z.object({
  email: z.string(),
  name: z.string().nullable(),
  expiresAt: z.string(),
});
export type OperatorSetupLink = z.infer<typeof setupLinkSchema>;

export const checkSetupLink = (token: string) =>
  apiPost("/api/v1/operator/auth/setup/check", setupLinkSchema, { token });

export const setupInputSchema = z.strictObject({
  token: z.string().min(1),
  password: operatorPassword,
});
/** Sets the first password and uses up the link; the authenticator setup follows. */
export const completeSetup = (input: { token: string; password: string }) =>
  apiPost("/api/v1/operator/auth/setup", mfaStepSchema, checked(setupInputSchema, input));

const loginInputSchema = z.strictObject({
  email: z.string().trim().min(1, "Enter your email address."),
  password: z.string().min(1, "Enter your password.").max(1024),
});
/** Step 1; a code is always required afterwards. */
export const operatorLogin = (input: { email: string; password: string }) =>
  apiPost("/api/v1/operator/auth/login", mfaStepSchema, checked(loginInputSchema, input));

const codeInputSchema = z.strictObject({ code: authenticatorCodeSchema });
/** Step 2. Operators have no recovery codes: only the authenticator code is accepted. */
export const operatorVerify = (input: unknown) =>
  apiPost(
    "/api/v1/operator/auth/mfa/verify",
    z.object({ status: z.literal("signed_in") }),
    codeInputSchema.parse(input),
  );

export const operatorLogout = () => apiPost("/api/v1/operator/auth/logout", z.void());

const operatorMeSchema = z.object({
  operator: z.object({ id: z.string(), email: z.string(), name: z.string().nullable() }),
  sessionExpiresAt: z.string(),
  idleTimeoutMinutes: z.number(),
});
export const operatorMeQuery = queryOptions({
  queryKey: ["operator", "me"],
  queryFn: ({ signal }) => apiGet("/api/v1/operator/me", operatorMeSchema, signal),
  retry: false,
});

const memberStatus = z.enum(["invited", "active", "disabled"]);
const workspaceSchema = z.object({
  id: z.string(),
  name: z.string(),
  slug: z.string(),
  createdAt: z.string(),
  userCount: z.number(),
  firstAdmin: z
    .object({
      email: z.string(),
      status: memberStatus,
      accepted: z.boolean(),
      inviteExpiresAt: z.string().nullable(),
    })
    .nullable(),
});
export type OperatorWorkspace = z.infer<typeof workspaceSchema>;

/** "Send again" exists only until the first admin accepts. */
export function canResendInvitation(workspace: Pick<OperatorWorkspace, "firstAdmin">): boolean {
  return workspace.firstAdmin !== null && !workspace.firstAdmin.accepted;
}

export const workspacesQuery = queryOptions({
  queryKey: ["operator", "workspaces"],
  queryFn: ({ signal }) =>
    apiGet(
      "/api/v1/operator/workspaces",
      z.object({ workspaces: z.array(workspaceSchema) }),
      signal,
    ),
  retry: false,
});

const delivery = z.enum(["queued", "not_queued"]);
const invitationSchema = z.object({
  email: z.string(),
  inviteUrl: z.string(),
  expiresAt: z.string(),
  emailDelivery: delivery,
});
export type OperatorInvitation = z.infer<typeof invitationSchema>;

export const workspaceInputSchema = z.strictObject({
  name: z
    .string()
    .trim()
    .min(1, "Enter the company name.")
    .max(100, "The company name must be at most 100 characters."),
  slug: z
    .string()
    .trim()
    .regex(
      /^(?=.{3,40}$)[a-z0-9](?:[a-z0-9-]*[a-z0-9])$/,
      "The slug must be 3–40 lowercase letters, digits and dashes, starting and ending with a letter or digit.",
    ),
  adminEmail: email,
});
export type WorkspaceInput = z.input<typeof workspaceInputSchema>;

/** A starting point for the slug from the company name; the operator can change it. */
export function suggestSlug(name: string): string {
  return name
    .normalize("NFKD")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40)
    .replace(/-+$/, "");
}

/** Creates the workspace and invites its first admin; the link comes back once. */
export const createWorkspace = (input: WorkspaceInput) =>
  apiPost(
    "/api/v1/operator/workspaces",
    z.object({ workspace: workspaceSchema, invitation: invitationSchema }),
    checked(workspaceInputSchema, input),
  );

const workspacePath = (id: string) => `/api/v1/operator/workspaces/${encodeURIComponent(id)}`;

/** A new link for the first admin; the old one stops working. */
export const resendInvitation = (id: string) =>
  apiPost(`${workspacePath(id)}/invitation`, invitationSchema);

const recoveryAdminSchema = z.object({
  id: z.string(),
  email: z.string(),
  name: z.string().nullable(),
  status: memberStatus,
  mfaEnabled: z.boolean(),
  lastLoginAt: z.string().nullable(),
});
export type RecoveryAdmin = z.infer<typeof recoveryAdminSchema>;

/** Admins only: nobody else in a workspace is ever listed for an operator. */
export const recoveryAdminsQuery = (id: string) =>
  queryOptions({
    queryKey: ["operator", "recovery-admins", id],
    queryFn: ({ signal }) =>
      apiGet(
        `${workspacePath(id)}/recovery/admins`,
        z.object({ admins: z.array(recoveryAdminSchema) }),
        signal,
      ),
    retry: false,
    staleTime: 0,
    gcTime: 0,
  });

export const CONFIRMATION_MIN = 10;
/** How the operator confirmed the request is genuine; stored in both audit logs. */
export const confirmationSchema = z
  .string()
  .trim()
  .min(
    CONFIRMATION_MIN,
    `Say how you confirmed the request (at least ${CONFIRMATION_MIN} characters), for example a support ticket number.`,
  )
  .max(1000, "The confirmation note must be at most 1000 characters.");

const passwordResetInput = z.strictObject({
  userId: z.string().min(1),
  confirmation: confirmationSchema,
});
const passwordResetResult = z.object({
  admin: z.object({ id: z.string(), email: z.string() }),
  resetUrl: z.string(),
  expiresAt: z.string(),
  adminsNotified: z.number(),
  noticeDelivery: delivery,
});
/** Emergency recovery: clears an active admin's MFA and returns a 1-hour reset link once. */
export const recoverAdminPassword = (id: string, input: { userId: string; confirmation: string }) =>
  apiPost(
    `${workspacePath(id)}/recovery/password-reset`,
    passwordResetResult,
    checked(passwordResetInput, input),
  );

const adminInvitationInput = z.strictObject({ email, confirmation: confirmationSchema });
const adminInvitationResult = z.object({
  invitation: invitationSchema,
  adminsNotified: z.number(),
  noticeDelivery: delivery,
});
/** Emergency recovery: invites a replacement admin; existing members are refused by the API. */
export const inviteReplacementAdmin = (
  id: string,
  input: { email: string; confirmation: string },
) =>
  apiPost(
    `${workspacePath(id)}/recovery/admin-invitation`,
    adminInvitationResult,
    checked(adminInvitationInput, input),
  );

const operatorAuditEventSchema = z.object({
  id: z.string(),
  occurredAt: z.string(),
  action: z.string(),
  label: z.string(),
  operator: z.object({ id: z.string().nullable(), email: z.string().nullable() }),
  target: z
    .object({ type: z.string(), id: z.string().nullable(), label: z.string().nullable() })
    .nullable(),
  metadata: z.unknown(),
  ip: z.string().nullable(),
  userAgent: z.string().nullable(),
  requestId: z.string().nullable(),
});
export type OperatorAuditEvent = z.infer<typeof operatorAuditEventSchema>;

export const operatorAuditQuery = infiniteQueryOptions({
  queryKey: ["operator", "audit-events"],
  initialPageParam: null as string | null,
  queryFn: ({ pageParam, signal }) => {
    const params = new URLSearchParams({ limit: "50" });
    if (pageParam) params.set("cursor", pageParam);
    return apiGet(
      `/api/v1/operator/audit-events?${params.toString()}`,
      z.object({ events: z.array(operatorAuditEventSchema), nextCursor: z.string().nullable() }),
      signal,
    );
  },
  getNextPageParam: (last) => last.nextCursor,
  retry: false,
});

/** A link the API returns once; kept in page state only and gone after leaving or dismissing. */
export type OneTimeLink = {
  title: string;
  label: string;
  url: string;
  expiresAt: string;
  notes: string[];
};

const emailNote = (value: "queued" | "not_queued", who: string) =>
  value === "queued"
    ? `The invitation email to ${who} is queued. Pass this link on yourself only if it doesn't arrive.`
    : `The email could not be queued, so nothing was sent. Send this link to ${who} yourself over a trusted channel.`;

const noticeNote = (count: number, value: "queued" | "not_queued") =>
  value === "queued"
    ? `${count} active ${count === 1 ? "admin is" : "admins are"} being emailed about this recovery.`
    : "The recovery notice could not be queued. Tell the company's contact yourself.";

export function invitationLink(workspace: string, invitation: OperatorInvitation): OneTimeLink {
  return {
    title: `Invitation for ${invitation.email} (${workspace})`,
    label: "One-time invitation link",
    url: invitation.inviteUrl,
    expiresAt: invitation.expiresAt,
    notes: [emailNote(invitation.emailDelivery, invitation.email)],
  };
}

export function recoveryResetLink(
  workspace: string,
  result: z.infer<typeof passwordResetResult>,
): OneTimeLink {
  return {
    title: `Password reset for ${result.admin.email} (${workspace})`,
    label: "One-time reset link",
    url: result.resetUrl,
    expiresAt: result.expiresAt,
    notes: [
      "Give this link to the admin only, over the channel you confirmed. Their authenticator app and recovery codes were cleared; they set up a new app at their next sign-in.",
      noticeNote(result.adminsNotified, result.noticeDelivery),
    ],
  };
}

export function recoveryInvitationLink(
  workspace: string,
  result: z.infer<typeof adminInvitationResult>,
): OneTimeLink {
  return {
    ...invitationLink(workspace, result.invitation),
    title: `Replacement admin invitation for ${result.invitation.email} (${workspace})`,
    notes: [
      emailNote(result.invitation.emailDelivery, result.invitation.email),
      noticeNote(result.adminsNotified, result.noticeDelivery),
    ],
  };
}
