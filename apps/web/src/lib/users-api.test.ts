import { afterEach, describe, expect, it, vi } from "vitest";
import {
  canManageUsers,
  changeUserRole,
  invitationSchema,
  inviteUser,
  resetUserMfa,
  signOutUser,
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
