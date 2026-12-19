import { describe, expect, it } from "vitest";
import {
  baseCommitProblem,
  branchMatchesPattern,
  canCreateReleases,
  canRunChecks,
  isReleaseBusy,
  isRetrievalActive,
  manifestStatus,
  prodRetrievalStatus,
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

  it("lets people who can run checks retrieve from production", () => {
    expect(canRunChecks(["checks.run"])).toBe(true);
    expect(canRunChecks(["reports.view"])).toBe(false);
  });

  it("follows a retrieval until it finishes, and labels each state", () => {
    expect(["queued", "retrieving", "paused"].every((s) => isRetrievalActive(s as never))).toBe(
      true,
    );
    expect(isRetrievalActive("ready")).toBe(false);
    expect(isRetrievalActive("failed")).toBe(false);
    const base = { stale: false, batchCount: 1, batchesStored: 0 };
    expect(prodRetrievalStatus({ ...base, status: "retrieving" }).label).toBe(
      "Retrieving from production…",
    );
    expect(
      prodRetrievalStatus({ ...base, status: "retrieving", batchCount: 3, batchesStored: 1 }).label,
    ).toBe("Retrieving from production… (batch 2 of 3)");
    expect(prodRetrievalStatus({ ...base, status: "paused" }).tone).toBe("warning");
    expect(prodRetrievalStatus({ ...base, status: "failed" }).tone).toBe("danger");
    expect(prodRetrievalStatus({ ...base, status: "ready" })).toEqual({
      tone: "success",
      label: "Retrieved from production",
    });
    expect(prodRetrievalStatus({ ...base, status: "ready", stale: true }).tone).toBe("neutral");
  });
});
