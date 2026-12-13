import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "./api-client";
import {
  generateRecoveryCodes,
  newCodesInputSchema,
  recoveryCodesAreLow,
  verifyInputSchema,
  verifyMfa,
} from "./mfa-api";

const codes = Array.from({ length: 10 }, (_, i) => `abcd${i}-efgh${i}`);
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

afterEach(() => vi.unstubAllGlobals());
describe("SFDH-107 MFA recovery codes", () => {
  it("accepts a recovery code with or without the dash, in any case", () => {
    for (const recoveryCode of ["m4kft-ndfz3", "M4KFTNDFZ3"]) {
      expect(verifyInputSchema.safeParse({ recoveryCode }).success).toBe(true);
    }
    expect(verifyInputSchema.safeParse({ recoveryCode: "m4kft-ndfz" }).success).toBe(false);
  });
  it("accepts either an authenticator code or a recovery code at the code step, never both", () => {
    expect(verifyInputSchema.safeParse({ code: "492 039" }).success).toBe(true);
    expect(
      verifyInputSchema.safeParse({ code: "492039", recoveryCode: "m4kft-ndfz3" }).success,
    ).toBe(false);
    expect(verifyInputSchema.safeParse({}).success).toBe(false);
  });
  it("returns the 10 recovery codes when the first code confirms MFA setup", async () => {
    const fetcher = vi.fn().mockResolvedValue(json({ status: "signed_in", recoveryCodes: codes }));
    vi.stubGlobal("fetch", fetcher);
    const result = await verifyMfa({ code: "492039" });
    expect(result.recoveryCodes).toHaveLength(10);
    expect(fetcher.mock.calls[0]?.[0]).toBe("/api/v1/auth/mfa/verify");
    expect(fetcher.mock.calls[0]?.[1]).toMatchObject({
      method: "POST",
      credentials: "include",
      body: JSON.stringify({ code: "492039" }),
    });
  });
  it("reports how many codes are left after signing in with a recovery code", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(json({ status: "signed_in", recoveryCodesRemaining: 9 })),
    );
    const result = await verifyMfa({ recoveryCode: "m4kft-ndfz3" });
    expect(result.recoveryCodesRemaining).toBe(9);
    expect(result.recoveryCodes).toBeUndefined();
  });
  it("shows the API's cause and fix for a used recovery code", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        json(
          {
            error: {
              code: "invalid_recovery_code",
              cause: "The recovery code is not correct or has already been used.",
              fix: "Check it against the codes you saved; each one works only once.",
            },
          },
          401,
        ),
      ),
    );
    const error = await verifyMfa({ recoveryCode: "m4kft-ndfz3" }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect((error as ApiError).reason).toBe(
      "The recovery code is not correct or has already been used.",
    );
  });
  it("needs the password and an authenticator code, not a recovery code, for a new set", async () => {
    expect(newCodesInputSchema.safeParse({ password: "pw", code: "492039" }).success).toBe(true);
    expect(newCodesInputSchema.safeParse({ password: "pw", code: "m4kft-ndfz3" }).success).toBe(
      false,
    );
    expect(newCodesInputSchema.safeParse({ code: "492039" }).success).toBe(false);
    const fetcher = vi.fn().mockResolvedValue(json({ recoveryCodes: codes }, 201));
    vi.stubGlobal("fetch", fetcher);
    const result = await generateRecoveryCodes({ password: "pw", code: "492039" });
    expect(result.recoveryCodes).toEqual(codes);
    expect(fetcher.mock.calls[0]?.[0]).toBe("/api/v1/auth/mfa/recovery-codes");
  });
  it("warns when 3 or fewer recovery codes are left", () => {
    expect(recoveryCodesAreLow(4)).toBe(false);
    expect(recoveryCodesAreLow(3)).toBe(true);
    expect(recoveryCodesAreLow(0)).toBe(true);
  });
});
