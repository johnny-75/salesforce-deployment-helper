import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "./api-client";
import {
  apiVersionProblem,
  branchPatternProblem,
  canManageProjects,
  changedSettings,
  checkSettings,
  draftIsWaiting,
  finishDraft,
  makeDefaultValidationOrg,
  orgUnsuitable,
  problemsToShow,
  saveDraft,
  stepOfProblem,
  toggleValidationOrg,
  type ProjectSettings,
} from "./projects-api";

afterEach(() => vi.unstubAllGlobals());
const settings: ProjectSettings = {
  name: "Sales Cloud",
  repoConnectionId: "r1",
  releaseBranchPattern: "release/*",
  prodOrgConnectionId: "p1",
  validationOrgConnectionIds: ["s1", "s2"],
  apiVersion: null,
  mode: "both",
  policy: { defaultTestLevel: "RunLocalTests", overrideRoles: ["admin", "release_manager"] },
};

describe("SFDH-204 projects", () => {
  it("lets admins and release managers create and change projects, others only read", () => {
    expect(canManageProjects(["projects.manage"])).toBe(true);
    expect(canManageProjects(["releases.create", "reports.view"])).toBe(false);
  });
  it("refuses a sandbox as the production org and a production org as a validation sandbox", () => {
    expect(orgUnsuitable({ orgType: "production" }, "production")).toBeNull();
    expect(orgUnsuitable({ orgType: "sandbox" }, "sandbox")).toBeNull();
    expect(orgUnsuitable({ orgType: "sandbox" }, "production")).toContain(
      "must be a production org",
    );
    expect(orgUnsuitable({ orgType: "production" }, "sandbox")).toContain("sandboxes only");
  });
  it("keeps validation sandboxes in the order picked, first is the default, ten at most", () => {
    expect(toggleValidationOrg(["s1"], "s2")).toEqual(["s1", "s2"]);
    expect(toggleValidationOrg(["s1", "s2"], "s1")).toEqual(["s2"]);
    expect(makeDefaultValidationOrg(["s1", "s2", "s3"], "s3")).toEqual(["s3", "s1", "s2"]);
    const ten = Array.from({ length: 10 }, (_, index) => `s${index}`);
    expect(() => toggleValidationOrg(ten, "s10")).toThrow(ApiError);
  });
  it("refuses an API version above what the production org supports", () => {
    expect(apiVersionProblem(null, "64.0")).toBeNull();
    expect(apiVersionProblem("64.0", "64.0")).toBeNull();
    expect(apiVersionProblem("62.0", "64.0")).toBeNull();
    expect(apiVersionProblem("65.0", "64.0")).toContain(
      "above what the production org supports (64.0)",
    );
    expect(apiVersionProblem("65", "64.0")).toContain("62.0");
    expect(() => checkSettings({ ...settings, apiVersion: "65.0" }, "64.0")).toThrow(ApiError);
  });
  it("accepts release/* and refuses patterns Git cannot use", () => {
    for (const pattern of ["release/*", "release/v*", "main"])
      expect(branchPatternProblem(pattern)).toBeNull();
    for (const pattern of [
      "",
      "/release",
      "release/",
      "release//x",
      "a..b",
      "x.lock/y",
      "my branch",
    ])
      expect(branchPatternProblem(pattern)).not.toBeNull();
  });
  it("needs at least one role that may override blockers", () => {
    expect(() =>
      checkSettings({ ...settings, policy: { ...settings.policy, overrideRoles: [] } }, "64.0"),
    ).toThrow(/at least one role/);
    expect(() => checkSettings(settings, "64.0")).not.toThrow();
  });
  it("sends only the settings that changed", () => {
    expect(changedSettings(settings, settings)).toEqual({});
    expect(
      changedSettings(settings, {
        ...settings,
        releaseBranchPattern: "release/v*",
        validationOrgConnectionIds: ["s2", "s1"],
      }),
    ).toEqual({ releaseBranchPattern: "release/v*", validationOrgConnectionIds: ["s2", "s1"] });
  });
  it("places each problem on the step that fixes it and hides 'not chosen yet' for steps ahead", () => {
    expect(stepOfProblem("prodOrgConnectionId")).toBe("production_org");
    expect(stepOfProblem("apiVersion")).toBe("settings");
    const problem = (field: string, code: string) => ({ field, code, cause: "c", fix: "f" });
    const problems = [
      problem("repoConnectionId", "repository_required"),
      problem("validationOrgConnectionIds", "validation_org_required"),
      problem("prodOrgConnectionId", "org_checking"),
    ];
    expect(problemsToShow({ step: "production_org", problems }).map((shown) => shown.code)).toEqual(
      ["repository_required", "org_checking"],
    );
  });
  it("re-reads the wizard only while GitHub's repositories are still being listed", () => {
    expect(draftIsWaiting({ awaitingInstallation: null })).toBe(false);
    expect(
      draftIsWaiting({ awaitingInstallation: { id: "i", accountLogin: "acme", synced: false } }),
    ).toBe(true);
    expect(
      draftIsWaiting({ awaitingInstallation: { id: "i", accountLogin: "acme", synced: true } }),
    ).toBe(false);
  });
  it("keeps the API's cause and next step when a save or finish is refused", async () => {
    const refuse = (code: string, cause: string, fix: string, status = 400) =>
      vi.stubGlobal(
        "fetch",
        vi
          .fn()
          .mockResolvedValue(
            new Response(JSON.stringify({ error: { code, cause, fix } }), { status }),
          ),
      );
    refuse("org_not_production", "Acme UAT is a sandbox.", "Pick a production org.");
    await expect(
      saveDraft({ id: "d1", changes: { prodOrgConnectionId: "s1" } }),
    ).rejects.toMatchObject({
      code: "org_not_production",
      reason: "Acme UAT is a sandbox.",
      nextStep: "Pick a production org.",
    });
    refuse("validation_org_required", "No validation sandbox is chosen.", "Pick at least one.");
    await expect(finishDraft("d1")).rejects.toMatchObject({ code: "validation_org_required" });
  });
});
