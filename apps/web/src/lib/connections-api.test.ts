import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "./api-client";
import {
  apiRequestsLabel,
  callbackError,
  canManageConnections,
  disconnectedMessage,
  disconnectOrg,
  installationStatus,
  needsReconnect,
  orgConnectInput,
  orgStatus,
  reconnectInput,
  startGithubInstall,
  startOrgConnect,
} from "./connections-api";
import { stillWaiting } from "@/hooks/use-tracked-refresh";

afterEach(() => vi.unstubAllGlobals());
const answer = (body: unknown, status = 200) =>
  vi.fn().mockResolvedValue(new Response(JSON.stringify(body), { status }));
const sent = (fetcher: ReturnType<typeof vi.fn>) =>
  JSON.parse((fetcher.mock.calls[0]?.[1] as RequestInit).body as string);

describe("SFDH-202 connect a Salesforce org", () => {
  it("offers connecting only with connections.manage", () => {
    expect(canManageConnections(["connections.manage"])).toBe(true);
    expect(canManageConnections(["projects.manage", "users.manage"])).toBe(false);
  });
  it("asks for the chosen org type, so a sandbox signs in at test.salesforce.com", async () => {
    const fetcher = answer({
      authorizeUrl: "https://test.salesforce.com/services/oauth2/authorize?state=s",
      expiresAt: "2026-12-13T15:45:28.701Z",
    });
    vi.stubGlobal("fetch", fetcher);
    const result = await startOrgConnect({ orgType: "sandbox", myDomain: "  " });
    expect(fetcher.mock.calls[0]?.[0]).toBe("/api/v1/org-connections/oauth/start");
    expect(sent(fetcher)).toEqual({ orgType: "sandbox", returnTo: "/settings/orgs" });
    expect(new URL(result.authorizeUrl).host).toBe("test.salesforce.com");
  });
  it("sends only the wizard's ID from the wizard, never a return address or form data", () => {
    expect(orgConnectInput({ orgType: "production", projectDraftId: "d1" })).toEqual({
      orgType: "production",
      projectDraftId: "d1",
    });
  });
  it("cleans a My Domain address and refuses one that cannot be right, without a request", async () => {
    expect(
      orgConnectInput({
        orgType: "sandbox",
        myDomain: "https://Acme--uat.sandbox.my.salesforce.com/",
      }).myDomain,
    ).toBe("acme--uat.sandbox.my.salesforce.com");
    const fetcher = vi.fn();
    vi.stubGlobal("fetch", fetcher);
    expect(() => orgConnectInput({ orgType: "production", myDomain: "evil.example.com" })).toThrow(
      ApiError,
    );
    await expect(
      (async () =>
        startOrgConnect({
          orgType: "production",
          myDomain: "acme--uat.sandbox.my.salesforce.com",
        }))(),
    ).rejects.toMatchObject({ reason: expect.stringContaining("sandbox address") });
    expect(fetcher).not.toHaveBeenCalled();
  });
  it("shows missing permissions as a warning on a connected org, and a failed check as a fault", () => {
    const warning = { code: "permissions_missing", cause: "c", fix: "f" };
    expect(orgStatus({ status: "connected", warning: null }).tone).toBe("success");
    expect(orgStatus({ status: "connected", warning })).toEqual({
      tone: "warning",
      label: "Connected, permissions missing",
    });
    expect(orgStatus({ status: "error", warning: null }).tone).toBe("danger");
    expect(orgStatus({ status: "checking", warning: null }).tone).toBe("neutral");
  });
  it("turns a failed approval in the page address into a cause and a next step", () => {
    expect(callbackError({}, "Salesforce")).toBeNull();
    expect(
      callbackError(
        { error: "access_denied", cause: "Not approved in Salesforce.", fix: "Choose Allow." },
        "Salesforce",
      ),
    ).toMatchObject({
      reason: "Not approved in Salesforce.",
      nextStep: "Choose Allow.",
      code: "access_denied",
    });
    expect(callbackError({ error: "github_unreachable" }, "GitHub")?.reason).toContain("GitHub");
  });
});

describe("SFDH-203 GitHub App and repositories", () => {
  it("starts an installation with a return page, or only the wizard's ID", async () => {
    const reply = {
      installUrl: "https://github.com/apps/x/installations/new?state=s",
      expiresAt: "t",
    };
    let fetcher = answer(reply);
    vi.stubGlobal("fetch", fetcher);
    await startGithubInstall();
    expect(sent(fetcher)).toEqual({ returnTo: "/settings/repositories" });
    fetcher = answer(reply);
    vi.stubGlobal("fetch", fetcher);
    await startGithubInstall({ projectDraftId: "d1" });
    expect(sent(fetcher)).toEqual({ projectDraftId: "d1" });
  });
  it("marks suspended and uninstalled installations as faults", () => {
    const base = { warning: null, lastError: null };
    expect(installationStatus({ ...base, status: "active" }).tone).toBe("success");
    expect(installationStatus({ ...base, status: "suspended" }).tone).toBe("danger");
    expect(installationStatus({ ...base, status: "removed" }).label).toBe("Uninstalled on GitHub");
    expect(
      installationStatus({
        ...base,
        status: "active",
        warning: { code: "all_repositories", cause: "c", fix: "f" },
      }).tone,
    ).toBe("warning");
  });
  it("waits for a check or sync until its time changes, for a minute at most", () => {
    const pending = { id: "i1", previous: "t1", until: 1000 };
    expect(stillWaiting(pending, "t1", 500)).toBe(true);
    expect(stillWaiting(pending, "t2", 500)).toBe(false);
    expect(stillWaiting(pending, "t1", 1000)).toBe(false);
    expect(stillWaiting(pending, undefined, 500)).toBe(false);
  });
});

describe("connection health and disconnect", () => {
  it("shows a failed health check as Broken and a disconnected org as Disconnected, both with Reconnect", () => {
    expect(orgStatus({ status: "error", warning: null })).toEqual({
      tone: "danger",
      label: "Broken",
    });
    expect(orgStatus({ status: "disconnected", warning: null })).toEqual({
      tone: "neutral",
      label: "Disconnected",
    });
    expect(needsReconnect({ status: "error" })).toBe(true);
    expect(needsReconnect({ status: "disconnected" })).toBe(true);
    expect(needsReconnect({ status: "connected" })).toBe(false);
  });
  it("names a low API request warning", () => {
    const warning = { code: "api_requests_low", cause: "c", fix: "f" };
    expect(orgStatus({ status: "connected", warning }).label).toBe(
      "Connected, few API requests left",
    );
    expect(apiRequestsLabel({ apiRequests: { max: 100000, remaining: 64000 } })).toBe(
      "64,000 of 100,000 left today",
    );
    expect(apiRequestsLabel({ apiRequests: null })).toBeNull();
  });
  it("reconnects through the same login address: My Domain kept, standard hosts left to the API", () => {
    expect(
      reconnectInput({ orgType: "production", loginUrl: "https://acme.my.salesforce.com" }),
    ).toEqual({ orgType: "production", myDomain: "acme.my.salesforce.com" });
    expect(reconnectInput({ orgType: "sandbox", loginUrl: "https://test.salesforce.com" })).toEqual(
      { orgType: "sandbox" },
    );
    expect(reconnectInput({ orgType: "production", loginUrl: "not a url" })).toEqual({
      orgType: "production",
    });
  });
  it("disconnects with DELETE and says what happens next", async () => {
    const result = { connection: null, removed: true, projects: [], revocation: "queued" };
    const fetcher = answer(result, 202);
    vi.stubGlobal("fetch", fetcher);
    await expect(disconnectOrg("o 1")).resolves.toEqual(result);
    expect(fetcher.mock.calls[0]?.[0]).toBe("/api/v1/org-connections/o%201");
    expect((fetcher.mock.calls[0]?.[1] as RequestInit).method).toBe("DELETE");
    expect(disconnectedMessage("Acme", { ...result, revocation: "queued" })).toBe(
      "Acme is disconnected and removed. The app is revoking its access at Salesforce now.",
    );
    expect(
      disconnectedMessage("Acme", {
        connection: null,
        removed: false,
        projects: [{ id: "p", name: "Sales Cloud" }],
        revocation: "retrying",
      }),
    ).toBe(
      "Acme is disconnected. The app will revoke its access at Salesforce within 6 hours. Sales Cloud can't check or deploy until you reconnect it.",
    );
  });
});
