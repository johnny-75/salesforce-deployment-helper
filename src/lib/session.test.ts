import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "./api-client";
import { acceptInvitation, invitationInputSchema, logout } from "./mfa-api";
import { isPublicPath, safeReturnTo, signedOutReason, ssoUrlWithReturn } from "./session";

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

afterEach(() => vi.unstubAllGlobals());
describe("SFDH-104 sign-in flows", () => {
  it("lets signed-out people open only sign-in, invitation and password reset pages", () => {
    for (const path of ["/login", "/invite/abc", "/reset-password/abc"]) {
      expect(isPublicPath(path)).toBe(true);
    }
    for (const path of ["/", "/releases", "/users", "/security", "/audit", "/login-help"]) {
      expect(isPublicPath(path)).toBe(false);
    }
  });
  it("sends to sign-in only when the API says the session is missing or unfinished", () => {
    const refused = (status: number, code?: string) => new ApiError("cause", "fix", status, code);
    expect(signedOutReason(refused(401, "unauthenticated"))).toBe("unauthenticated");
    expect(signedOutReason(refused(401, "mfa_required"))).toBe("mfa_required");
    expect(signedOutReason(refused(401, "invalid_mfa_code"))).toBeNull();
    expect(signedOutReason(refused(403, "forbidden"))).toBeNull();
    expect(signedOutReason(refused(502))).toBeNull();
    expect(signedOutReason(new Error("unauthenticated"))).toBeNull();
  });
  it("returns after sign-in only to a plain path inside this app", () => {
    expect(safeReturnTo("/releases/42?tab=report")).toBe("/releases/42?tab=report");
    for (const value of [
      "https://evil.example/",
      "//evil.example",
      "/\\evil.example",
      "javascript:alert(1)",
      "/login?returnTo=/users",
      undefined,
    ]) {
      expect(safeReturnTo(value)).toBe("/");
    }
  });
  it("adds the page to come back to when starting SSO", () => {
    const start = "https://staging.felizen.com/api/v1/auth/sso/start?email=jane%40acme.com";
    expect(ssoUrlWithReturn(start, "/releases", "https://staging.felizen.com")).toBe(
      `${start}&returnTo=%2Freleases`,
    );
    expect(ssoUrlWithReturn(start, "/", "https://staging.felizen.com")).toBe(start);
  });
  it("accepts an invitation with a 12 to 1024 character password, or none for SSO", () => {
    const base = { token: "t" };
    expect(invitationInputSchema.safeParse(base).success).toBe(true);
    expect(invitationInputSchema.safeParse({ ...base, password: "a".repeat(11) }).success).toBe(
      false,
    );
    expect(invitationInputSchema.safeParse({ ...base, password: "a".repeat(12) }).success).toBe(
      true,
    );
    expect(invitationInputSchema.safeParse({ ...base, password: "a".repeat(1025) }).success).toBe(
      false,
    );
    expect(invitationInputSchema.safeParse({ ...base, name: "a".repeat(201) }).success).toBe(false);
  });
  it("posts the invitation token in the body and reads the SSO answer", async () => {
    const fetcher = vi.fn().mockResolvedValue(
      json({
        status: "accepted",
        workspace: "acme",
        ssoStartUrl: "https://staging.felizen.com/api/v1/auth/sso/start?workspace=acme",
      }),
    );
    vi.stubGlobal("fetch", fetcher);
    const result = await acceptInvitation({ token: "tok", name: "Jane Doe" });
    expect(result.status).toBe("accepted");
    expect(fetcher.mock.calls[0]?.[0]).toBe("/api/v1/auth/invitations/accept");
    expect(fetcher.mock.calls[0]?.[1]).toMatchObject({
      body: JSON.stringify({ token: "tok", name: "Jane Doe" }),
    });
  });
  it("signs out with a POST that expects no content", async () => {
    const fetcher = vi.fn().mockResolvedValue(new Response(null, { status: 204 }));
    vi.stubGlobal("fetch", fetcher);
    await expect(logout()).resolves.toBeUndefined();
    expect(fetcher.mock.calls[0]?.[0]).toBe("/api/v1/auth/logout");
    expect(fetcher.mock.calls[0]?.[1]).toMatchObject({ method: "POST", credentials: "include" });
  });
});
