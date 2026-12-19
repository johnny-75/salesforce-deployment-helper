import { z } from "zod";
import { apiDelete, apiPatch, apiPost, apiPut } from "./api-client";
import { userSchema } from "./password-reset-api";

export const roles = ["admin", "release_manager", "developer", "viewer"] as const;
export type UserRole = (typeof roles)[number];
export type WorkspaceUser = z.infer<typeof userSchema>;
export const canManageUsers = (permissions: readonly string[]) =>
  permissions.includes("users.manage");
export const invitationSchema = z.object({
  email: z
    .string()
    .trim()
    .email()
    .max(254)
    .transform((email) => email.toLowerCase()),
  role: z.enum(roles),
});
export const inviteUser = (input: z.input<typeof invitationSchema>) =>
  apiPost(
    "/api/v1/users/invitations",
    z.object({
      user: userSchema,
      inviteUrl: z.string().url(),
      expiresAt: z.string(),
      email: z.enum(["queued", "not_queued"]),
    }),
    invitationSchema.parse(input),
  );
export const changeUserRole = (id: string, role: UserRole) =>
  apiPatch(`/api/v1/users/${encodeURIComponent(id)}`, userSchema, {
    role: z.enum(roles).parse(role),
  });
export const signOutUser = (id: string) =>
  apiPost(
    `/api/v1/users/${encodeURIComponent(id)}/sign-out`,
    z.object({ revokedSessions: z.number().int().min(0) }),
  );
export const resetUserMfa = (id: string) =>
  apiPost(`/api/v1/users/${encodeURIComponent(id)}/mfa/reset`, userSchema);

export type UserLifecycleAction = "deactivate" | "reactivate" | "cancel-invitation";
export function userLifecycleAction(
  permissions: readonly string[],
  status: WorkspaceUser["status"],
): UserLifecycleAction | undefined {
  if (!canManageUsers(permissions)) return undefined;
  if (status === "active") return "deactivate";
  if (status === "disabled") return "reactivate";
  return "cancel-invitation";
}
export const deactivateUser = (id: string) =>
  apiPost(`/api/v1/users/${encodeURIComponent(id)}/deactivate`, userSchema);
export const reactivateUser = (id: string) =>
  apiPost(`/api/v1/users/${encodeURIComponent(id)}/reactivate`, userSchema);
export const cancelUserInvitation = (id: string) =>
  apiDelete(`/api/v1/users/${encodeURIComponent(id)}/invitation`, z.void());

/** "All projects" (workspace role everywhere) or "Selected projects" with a role in each. */
export type ProjectAccessInput =
  | { access: "all" }
  | {
      access: "selected";
      projects: { projectId: string; role: "release_manager" | "developer" | "viewer" }[];
    };
export const setUserProjectAccess = (id: string, input: ProjectAccessInput) =>
  apiPut(`/api/v1/users/${encodeURIComponent(id)}/project-access`, userSchema, input);

/** The Projects column: "All projects", or each project with the user's role in it. */
export function projectAccessSummary(user: Pick<WorkspaceUser, "projectAccess" | "projects">): {
  all: boolean;
  text: string;
} {
  if (user.projectAccess === "all") return { all: true, text: "All projects" };
  if (user.projects.length === 0) return { all: false, text: "No projects" };
  return {
    all: false,
    text: user.projects
      .map((project) => `${project.name} (${project.role.replaceAll("_", " ")})`)
      .join(", "),
  };
}
