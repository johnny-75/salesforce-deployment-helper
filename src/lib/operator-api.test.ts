import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "./api-client";
import {
  canResendInvitation,
  completeSetup,
  createWorkspace,
  isOperatorPath,
  isOperatorPublicPath,
  operatorSignedOutReason,
  operatorVerify,
  recoverAdminPassword,
  suggestSlug,
  workspaceInputSchema,
} from "./operator-api";
import { isPublicPath, safeReturnTo, signedOutReason } from "./session";

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const refused = (status: number, code?: string) => new ApiError("cause", "fix", status, code);

afterEach(() => vi.unstubAllGlobals());

describe("SFDH-110 operator console", () => {
  it("keeps the console apart from customer pages and sessions", () => {
    for (const path of ["/operator", "/operator/audit", "/operator/login", "/operator/setup/abc"])
      expect(isOperatorPath(path)).toBe(true);
    for (const path of ["/", "/operators", "/users", "/login"])
      expect(isOperatorPath(path)).toBe(false);
    expect(isOperatorPublicPath("/operator/login")).toBe(true);
    expect(isOperatorPublicPath("/operator/setup/abc")).toBe(true);
    expect(isOperatorPublicPath("/operator")).toBe(false);
    expect(isOperatorPublicPath("/operator/audit")).toBe(false);
    // The customer sign-in never opens the console, and never returns into it.
    expect(isPublicPath("/operator/login")).toBe(false);
    expect(safeReturnTo("/operator")).toBe("/");
    expect(safeReturnTo("/operator/audit")).toBe("/");
  });

  it("sends to operator sign-in only for a missing or unfinished operator session", () => {
    expect(operatorSignedOutReason(refused(401, "operator_unauthenticated"))).toBe(
      "operator_unauthenticated",
    );
    expect(operatorSignedOutReason(refused(401, "mfa_required"))).toBe("mfa_required");
    expect(operatorSignedOutReason(refused(401, "invalid_credentials"))).toBeNull();
    expect(operatorSignedOutReason(refused(401, "unauthenticated"))).toBeNull();
    expect(operatorSignedOutReason(refused(404, "not_found"))).toBeNull();
    // A customer page ignores the operator's refusal.
    expect(signedOutReason(refused(401, "operator_unauthenticated"))).toBeNull();
  });

  it("accepts slugs of 3–40 lowercase letters, digits and dashes only", () => {
    const ok = (slug: string) =>
      workspaceInputSchema.safeParse({ name: "Acme", slug, adminEmail: "a@acme.test" }).success;
    for (const slug of ["acme", "acme-corp", "a1b", "9lives", "a".repeat(40)])
      expect(ok(slug)).toBe(true);
    for (const slug of [
      "ab",
      "Northwind",
      "-acme",
      "acme-",
      "acme corp",
      "acme_corp",
      "a".repeat(41),
    ])
      expect(ok(slug)).toBe(false);
  });

  it("suggests a slug from the company name", () => {
    expect(suggestSlug("Northwind Traders")).toBe("northwind-traders");
    expect(suggestSlug("  Acme & Co.  ")).toBe("acme-co");
  });

  it("refuses a bad slug before calling the API, with a cause and a next step", () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    expect(() =>
      createWorkspace({ name: "Northwind", slug: "Northwind", adminEmail: "o@northwind.test" }),
    ).toThrowError(ApiError);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("stores the first admin's email lower-case when creating a workspace", async () => {
    const workspace = {
      id: "w1",
      name: "Northwind Traders",
      slug: "northwind",
      createdAt: "2026-12-13T10:27:15.619Z",
      userCount: 1,
      firstAdmin: {
        email: "olivia@northwind.test",
        status: "invited",
        accepted: false,
        inviteExpiresAt: "2026-12-20T10:27:15.617Z",
      },
    };
    const fetchMock = vi.fn().mockResolvedValue(
      json(
        {
          workspace,
          invitation: {
            email: "olivia@northwind.test",
            inviteUrl: "https://app.test/invite/t",
            expiresAt: "2026-12-20T10:27:15.617Z",
            emailDelivery: "queued",
          },
        },
        201,
      ),
    );
    vi.stubGlobal("fetch", fetchMock);
    const result = await createWorkspace({
      name: " Northwind Traders ",
      slug: "northwind",
      adminEmail: " Olivia@Northwind.test ",
    });
    expect(result.invitation.emailDelivery).toBe("queued");
    expect(fetchMock.mock.calls[0]?.[0]).toBe("/api/v1/operator/workspaces");
    expect(JSON.parse(fetchMock.mock.calls[0]?.[1]?.body as string)).toEqual({
      name: "Northwind Traders",
      slug: "northwind",
      adminEmail: "olivia@northwind.test",
    });
  });

  it("offers Send again only until the first admin accepts", () => {
    const admin = { email: "a@acme.test", inviteExpiresAt: null };
    expect(
      canResendInvitation({ firstAdmin: { ...admin, status: "invited", accepted: false } }),
    ).toBe(true);
    expect(
      canResendInvitation({ firstAdmin: { ...admin, status: "active", accepted: true } }),
    ).toBe(false);
    expect(canResendInvitation({ firstAdmin: null })).toBe(false);
  });

  it("requires an operator password of at least 16 characters", () => {
    vi.stubGlobal("fetch", vi.fn());
    expect(() => completeSetup({ token: "t", password: "fifteen-chars-1" })).toThrowError(ApiError);
  });

  it("requires a confirmation note of at least 10 characters for emergency recovery", () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    expect(() =>
      recoverAdminPassword("w1", { userId: "u1", confirmation: "SUP-1042 " }),
    ).toThrowError(ApiError);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("accepts only an authenticator code at the operator code step", () => {
    vi.stubGlobal("fetch", vi.fn());
    expect(() => operatorVerify({ recoveryCode: "abcde-fghij" })).toThrow();
  });
});
