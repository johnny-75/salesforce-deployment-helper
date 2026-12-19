import { afterEach, describe, expect, it, vi } from "vitest";
import {
  canManageUsers,
  changeUserRole,
  invitationSchema,
  inviteUser,
  resetUserMfa,
  signOutUser,
  userLifecycleAction,
  deactivateUser,
  reactivateUser,
  cancelUserInvitation,
  projectAccessSummary,
  setUserProjectAccess,
} from "./users-api";

afterEach(() => vi.unstubAllGlobals());
const user = {
  id: "u1",
  email: "person@acme.test",
  name: null,
  role: "developer",
  status: "invited",
  hasPassword: false,
  mfaEnabled: false,
  projectAccess: "all",
  projects: [],
};
describe("SFDH-111 user management", () => {
  it("offers management only with users.manage", () => {
    expect(canManageUsers(["users.manage"])).toBe(true);
    expect(canManageUsers(["users.view"])).toBe(false);
    expect(canManageUsers([])).toBe(false);
  });
  it("accepts only the four workspace roles", () => {
    for (const role of ["admin", "release_manager", "developer", "viewer"])
      expect(invitationSchema.safeParse({ email: "person@acme.test", role }).success).toBe(true);
    expect(
      invitationSchema.safeParse({ email: "person@acme.test", role: "operator" }).success,
    ).toBe(false);
  });
  it("normalizes email and refuses invalid or overlong addresses", () => {
    expect(invitationSchema.parse({ email: " Jane@Acme.test ", role: "admin" }).email).toBe(
      "jane@acme.test",
    );
    expect(invitationSchema.safeParse({ email: "bad", role: "admin" }).success).toBe(false);
    expect(
      invitationSchema.safeParse({ email: `${"a".repeat(245)}@acme.test`, role: "admin" }).success,
    ).toBe(false);
  });
  it("posts invitation and validates its delivery state and one-time link", async () => {
    const fetcher = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          user,
          inviteUrl: "https://app.test/invite/one",
          expiresAt: "2026-12-20T00:00:00Z",
          email: "not_queued",
        }),
        { status: 201 },
      ),
    );
    vi.stubGlobal("fetch", fetcher);
    expect((await inviteUser({ email: user.email, role: "developer" })).email).toBe("not_queued");
    expect(fetcher.mock.calls[0]?.[0]).toBe("/api/v1/users/invitations");
  });
  it("updates roles with PATCH and preserves a last-admin refusal", async () => {
    const fetcher = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          error: {
            code: "conflict",
            cause: "This is the only active admin.",
            fix: "Make another user an admin first.",
          },
        }),
        { status: 409 },
      ),
    );
    vi.stubGlobal("fetch", fetcher);
    await expect(changeUserRole("u1", "viewer")).rejects.toMatchObject({
      reason: "This is the only active admin.",
      nextStep: "Make another user an admin first.",
    });
    expect(fetcher.mock.calls[0]?.[1]).toMatchObject({
      method: "PATCH",
      body: JSON.stringify({ role: "viewer" }),
    });
  });
  it("sends no JSON body or content type for sign-out and MFA reset", async () => {
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ revokedSessions: 2 })))
      .mockResolvedValueOnce(new Response(JSON.stringify(user)));
    vi.stubGlobal("fetch", fetcher);
    expect((await signOutUser("u1")).revokedSessions).toBe(2);
    await resetUserMfa("u1");
    for (const call of fetcher.mock.calls) {
      expect(call[1]?.body).toBeUndefined();
      expect(call[1]?.headers["content-type"]).toBeUndefined();
    }
  });
});

describe("SFDH-112 user lifecycle", () => {
  it("offers deactivation only for active users with users.manage", () => {
    expect(userLifecycleAction(["users.manage"], "active")).toBe("deactivate");
    expect(userLifecycleAction(["users.view"], "active")).toBeUndefined();
  });
  it("offers reactivation for disabled users, not deactivation", () => {
    expect(userLifecycleAction(["users.manage"], "disabled")).toBe("reactivate");
    expect(userLifecycleAction([], "disabled")).toBeUndefined();
  });
  it("offers invitation cancellation only for invited users", () => {
    expect(userLifecycleAction(["users.manage"], "invited")).toBe("cancel-invitation");
    expect(userLifecycleAction(["users.view"], "invited")).toBeUndefined();
  });
  it("deactivates with a bodyless POST and preserves the disabled user's history reference", async () => {
    const fetcher = vi
      .fn()
      .mockResolvedValue(new Response(JSON.stringify({ ...user, status: "disabled" })));
    vi.stubGlobal("fetch", fetcher);
    expect(await deactivateUser("u1")).toMatchObject({
      id: "u1",
      role: "developer",
      status: "disabled",
    });
    expect(fetcher.mock.calls[0]?.[0]).toBe("/api/v1/users/u1/deactivate");
    expect(fetcher.mock.calls[0]?.[1]).toMatchObject({ method: "POST", credentials: "include" });
    expect(fetcher.mock.calls[0]?.[1].body).toBeUndefined();
  });
  it("reactivates without changing the user's role or sign-in credentials", async () => {
    const fetcher = vi
      .fn()
      .mockResolvedValue(
        new Response(
          JSON.stringify({ ...user, status: "active", hasPassword: true, mfaEnabled: true }),
        ),
      );
    vi.stubGlobal("fetch", fetcher);
    expect(await reactivateUser("u1")).toMatchObject({
      id: "u1",
      role: "developer",
      status: "active",
      hasPassword: true,
      mfaEnabled: true,
    });
    expect(fetcher.mock.calls[0]?.[0]).toBe("/api/v1/users/u1/reactivate");
    expect(fetcher.mock.calls[0]?.[1].method).toBe("POST");
    expect(fetcher.mock.calls[0]?.[1].body).toBeUndefined();
  });
  it("cancels a pending invitation with DELETE and validates 204", async () => {
    const fetcher = vi.fn().mockResolvedValue(new Response(null, { status: 204 }));
    vi.stubGlobal("fetch", fetcher);
    expect(await cancelUserInvitation("u1")).toBeUndefined();
    expect(fetcher.mock.calls[0]?.[0]).toBe("/api/v1/users/u1/invitation");
    expect(fetcher.mock.calls[0]?.[1].method).toBe("DELETE");
    expect(fetcher.mock.calls[0]?.[1].body).toBeUndefined();
  });
  it("keeps the last active admin refusal and its next step", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            error: {
              code: "conflict",
              cause:
                "This is the only active admin in the workspace, so they cannot be deactivated.",
              fix: "Make another user an admin first, then deactivate them.",
            },
          }),
          { status: 409 },
        ),
      ),
    );
    await expect(deactivateUser("u1")).rejects.toMatchObject({
      status: 409,
      reason: "This is the only active admin in the workspace, so they cannot be deactivated.",
      nextStep: "Make another user an admin first, then deactivate them.",
    });
  });
  it("keeps the self-deactivation refusal", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            error: {
              code: "conflict",
              cause: "You cannot deactivate your own account.",
              fix: "Ask another admin to deactivate you.",
            },
          }),
          { status: 409 },
        ),
      ),
    );
    await expect(deactivateUser("u1")).rejects.toMatchObject({
      reason: "You cannot deactivate your own account.",
      nextStep: "Ask another admin to deactivate you.",
    });
  });
  it("refuses reinviting a disabled email with the API's reactivation advice", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            error: {
              code: "conflict",
              cause: "person@acme.test is disabled.",
              fix: "Reactivate the user instead.",
            },
          }),
          { status: 409 },
        ),
      ),
    );
    await expect(inviteUser({ email: user.email, role: "developer" })).rejects.toMatchObject({
      reason: "person@acme.test is disabled.",
      nextStep: "Reactivate the user instead.",
    });
  });
  it("does not disguise a cancellation conflict when the invitation was already accepted", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            error: {
              code: "conflict",
              cause:
                "person@acme.test has already accepted their invitation, so it cannot be cancelled.",
              fix: "Deactivate them instead.",
            },
          }),
          { status: 409 },
        ),
      ),
    );
    await expect(cancelUserInvitation("u1")).rejects.toMatchObject({
      status: 409,
      nextStep: "Deactivate them instead.",
    });
  });
});

describe("roles per project", () => {
  it("summarises a user's projects for the Projects column", () => {
    expect(projectAccessSummary({ projectAccess: "all", projects: [] })).toEqual({
      all: true,
      text: "All projects",
    });
    expect(projectAccessSummary({ projectAccess: "selected", projects: [] }).text).toBe(
      "No projects",
    );
    expect(
      projectAccessSummary({
        projectAccess: "selected",
        projects: [
          { id: "a", name: "Sales Cloud", role: "release_manager" },
          { id: "b", name: "Service Cloud", role: "developer" },
        ],
      }).text,
    ).toBe("Sales Cloud (release manager), Service Cloud (developer)");
  });
  it("replaces a user's project access with PUT", async () => {
    const saved = {
      ...user,
      projectAccess: "selected",
      projects: [{ id: "a", name: "Sales Cloud", role: "viewer" }],
    };
    const fetcher = vi.fn().mockResolvedValue(new Response(JSON.stringify(saved)));
    vi.stubGlobal("fetch", fetcher);
    const input = {
      access: "selected" as const,
      projects: [{ projectId: "a", role: "viewer" as const }],
    };
    expect((await setUserProjectAccess("u1", input)).projects).toHaveLength(1);
    expect(fetcher).toHaveBeenCalledWith(
      "/api/v1/users/u1/project-access",
      expect.objectContaining({ method: "PUT", body: JSON.stringify(input) }),
    );
  });
});
