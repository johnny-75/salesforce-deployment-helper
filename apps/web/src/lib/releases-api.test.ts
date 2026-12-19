import { describe, expect, it } from "vitest";
import {
  baseCommitProblem,
  branchMatchesPattern,
  canCreateReleases,
  isReleaseBusy,
  manifestStatus,
} from "./releases-api";

describe("releases-api helpers", () => {
  it("lets people with releases.create create releases", () => {
    expect(canCreateReleases(["releases.create", "reports.view"])).toBe(true);
    expect(canCreateReleases(["reports.view"])).toBe(false);
  });

  it("checks a base commit, required only for a first release", () => {
    expect(baseCommitProblem("", true)).toBeNull();
    expect(baseCommitProblem("  ", false)).toMatch(/Enter the commit/);
    expect(baseCommitProblem("abc1234", false)).toBeNull();
    expect(baseCommitProblem("main", true)).toMatch(/7 to 40/);
  });

  it("matches release branches like the API", () => {
    expect(branchMatchesPattern("release/*", "release/1.4")).toBe(true);
    expect(branchMatchesPattern("release/*", "release/1/x")).toBe(false);
    expect(branchMatchesPattern("release/1.0", "release/1x0")).toBe(false);
  });

  it("counts a release as busy while its manifest builds or a job runs", () => {
    const manifest = { status: "ready", componentCount: 1, deletedCount: 0 } as const;
    expect(isReleaseBusy({ state: "draft", manifest })).toBe(false);
    expect(isReleaseBusy({ state: "draft", manifest: { ...manifest, status: "building" } })).toBe(
      true,
    );
    expect(isReleaseBusy({ state: "deploying", manifest })).toBe(true);
  });

  it("maps manifest statuses to tones", () => {
    expect(manifestStatus("building").tone).toBe("warning");
    expect(manifestStatus("failed").tone).toBe("danger");
    expect(manifestStatus("ready").tone).toBe("success");
  });
});
