import { afterEach, describe, expect, it, vi } from "vitest";
import {
  canRemoveConnection,
  createConnectionSchema,
  hasVerifiedDomain,
  omitBlankCredentials,
  removeConnection,
  saveConnection,
  verifyDomain,
  workspaceSsoPath,
} from "./sso-api";

afterEach(() => vi.unstubAllGlobals());
const oidc = {
  protocol: "oidc",
  name: "Acme",
  domains: [],
  enabled: true,
  enforced: false,
  issuer: "https://idp.test",
  clientId: "client",
  clientSecret: "secret",
};
describe("SFDH-111 SSO", () => {
  it("requires HTTPS provider URLs", () => {
    expect(createConnectionSchema.safeParse(oidc).success).toBe(true);
    expect(createConnectionSchema.safeParse({ ...oidc, issuer: "http://idp.test" }).success).toBe(
      false,
    );
  });
  it("accepts at most 50 domains and normalizes duplicates", () => {
    expect(
      createConnectionSchema.parse({ ...oidc, domains: ["ACME.test", "acme.test"] }).domains,
    ).toEqual(["acme.test"]);
    expect(
      createConnectionSchema.safeParse({
        ...oidc,
        domains: Array.from({ length: 51 }, (_, index) => `d${index}.test`),
      }).success,
    ).toBe(false);
  });
  it("requires a client secret on creation", () => {
    expect(createConnectionSchema.safeParse({ ...oidc, clientSecret: "" }).success).toBe(false);
  });
  it("keeps stored credentials on blank edits", async () => {
    const input = omitBlankCredentials({ name: "New", clientSecret: "", idpCert: "" });
    expect(input).toEqual({ name: "New" });
    const fetcher = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ error: { cause: "Not found", fix: "Refresh" } }), {
        status: 404,
      }),
    );
    vi.stubGlobal("fetch", fetcher);
    await expect(saveConnection({ id: "c1", input })).rejects.toMatchObject({ status: 404 });
    expect(fetcher.mock.calls[0]?.[1]).toMatchObject({
      method: "PATCH",
      body: JSON.stringify({ name: "New" }),
    });
  });
  it("requires the exact connection name to remove", () => {
    expect(canRemoveConnection("Okta", "Okta")).toBe(true);
    expect(canRemoveConnection("Okta", "okta")).toBe(false);
    expect(canRemoveConnection("Okta", "")).toBe(false);
  });
  it("needs a verified domain, not a pending claim, for enforcement", () => {
    const domain = {
      domain: "acme.test",
      status: "pending" as const,
      txtRecord: { name: "n", value: "v" },
      lastCheckedAt: null,
      warning: null,
    };
    expect(hasVerifiedDomain({ domains: [domain] })).toBe(false);
    expect(hasVerifiedDomain({ domains: [{ ...domain, status: "verified" }] })).toBe(true);
  });
  it("builds workspace sign-in using only a safe return path", () => {
    expect(workspaceSsoPath("acme", "/users")).toBe(
      "/api/v1/auth/sso/start?workspace=acme&returnTo=%2Fusers",
    );
    expect(workspaceSsoPath("acme", "https://evil.test")).toBe(
      "/api/v1/auth/sso/start?workspace=acme",
    );
  });
  it("verifies domains and deletes without a JSON body", async () => {
    const domain = {
      domain: "acme.test",
      status: "pending",
      txtRecord: { name: "n", value: "v" },
      lastCheckedAt: null,
      warning: null,
    };
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ domain, check: "queued" }), { status: 202 }),
      )
      .mockResolvedValueOnce(new Response(null, { status: 204 }));
    vi.stubGlobal("fetch", fetcher);
    expect((await verifyDomain({ id: "c1", domain: "acme.test" })).check).toBe("queued");
    await removeConnection("c1");
    expect(fetcher.mock.calls[1]?.[1]?.method).toBe("DELETE");
    for (const call of fetcher.mock.calls) {
      expect(call[1]?.body).toBeUndefined();
      expect(call[1]?.headers["content-type"]).toBeUndefined();
    }
  });
});
