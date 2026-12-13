import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "./api-client";
import {
  canIssuePasswordReset,
  checkResetLink,
  completeReset,
  issueResetLink,
  resetInputSchema,
} from "./password-reset-api";

afterEach(() => vi.unstubAllGlobals());
describe("SFDH-106 password reset", () => {
  it("requires users.manage and an active user to offer issuance", () => {
    expect(canIssuePasswordReset(["users.manage"], "active")).toBe(true);
    expect(canIssuePasswordReset(["users.view"], "active")).toBe(false);
    expect(canIssuePasswordReset(["users.manage"], "invited")).toBe(false);
    expect(canIssuePasswordReset(["users.manage"], "disabled")).toBe(false);
  });
  it("accepts only passwords from 12 to 1024 characters", () => {
    for (const [length, accepted] of [
      [11, false],
      [12, true],
      [1024, true],
      [1025, false],
    ] as const) {
      expect(
        resetInputSchema.safeParse({ token: "test", password: "a".repeat(length) }).success,
      ).toBe(accepted);
    }
  });
  it("accepts an authenticator code or a recovery code, never both", () => {
    const base = { token: "test", password: "long-passphrase" };
    expect(resetInputSchema.safeParse({ ...base, code: "123 456" }).success).toBe(true);
    expect(resetInputSchema.safeParse({ ...base, recoveryCode: "abcde-12345" }).success).toBe(true);
    expect(
      resetInputSchema.safeParse({ ...base, code: "123456", recoveryCode: "abcde12345" }).success,
    ).toBe(false);
  });
  it("posts the token in the body and includes session cookies", async () => {
    const fetcher = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          email: "person@example.test",
          workspace: { name: "Team", slug: "team" },
          mfaRequired: true,
          recoveryCodesAvailable: true,
          expiresAt: "2026-12-13T12:00:00Z",
        }),
      ),
    );
    vi.stubGlobal("fetch", fetcher);
    await checkResetLink("test-token");
    expect(fetcher).toHaveBeenCalledWith(
      "/api/v1/auth/password-reset/check",
      expect.objectContaining({
        method: "POST",
        credentials: "include",
        body: JSON.stringify({ token: "test-token" }),
      }),
    );
  });
  it("uses the documented completion response without signing in", async () => {
    const fetcher = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          status: "password_changed",
          email: "person@example.test",
          workspace: "team",
        }),
      ),
    );
    vi.stubGlobal("fetch", fetcher);
    expect(
      await completeReset({ token: "test", password: "long-passphrase", code: "123456" }),
    ).toEqual({ status: "password_changed", email: "person@example.test", workspace: "team" });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
  it.each([404, 410])(
    "preserves the API cause and next step for refused links (%s)",
    async (status) => {
      vi.stubGlobal(
        "fetch",
        vi.fn().mockResolvedValue(
          new Response(
            JSON.stringify({
              error: {
                cause: "This reset link no longer works.",
                fix: "Ask your admin for a new link.",
              },
            }),
            { status },
          ),
        ),
      );
      await expect(checkResetLink("test")).rejects.toMatchObject({
        reason: "This reset link no longer works.",
        nextStep: "Ask your admin for a new link.",
        status,
      });
    },
  );
  it("preserves the API SSO restriction when issuing a link", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            error: {
              cause: "Your workspace requires single sign-on.",
              fix: "Sign in through your identity provider.",
            },
          }),
          { status: 403 },
        ),
      ),
    );
    await expect(issueResetLink("user-id")).rejects.toBeInstanceOf(ApiError);
  });
});
