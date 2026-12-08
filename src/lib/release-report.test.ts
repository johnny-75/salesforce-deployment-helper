import { describe, expect, it } from "vitest";
import {
  countBySeverity,
  groupByCheck,
  isInProgress,
  releaseSteps,
  reportResult,
  unresolvedBlockers,
} from "./release-report";
import type { Finding } from "./types";

const finding = (over: Partial<Finding>): Finding => ({
  id: "f1",
  check: "drift",
  severity: "pass",
  cause: "cause",
  fix: "fix",
  ...over,
});

describe("check report", () => {
  it("fails while any blocker is not overridden", () => {
    const findings = [finding({ severity: "warning" }), finding({ id: "f2", severity: "blocker" })];
    expect(reportResult(findings)).toBe("fail");
    expect(unresolvedBlockers(findings).map((f) => f.id)).toEqual(["f2"]);
  });

  it("passes when every blocker is overridden with a reason", () => {
    const findings = [finding({ severity: "blocker", overrideReason: "Hotfix already merged" })];
    expect(reportResult(findings)).toBe("pass");
  });

  it("does not accept an empty override reason", () => {
    expect(reportResult([finding({ severity: "blocker", overrideReason: "   " })])).toBe("fail");
    expect(reportResult([finding({ severity: "blocker", overrideReason: null })])).toBe("fail");
  });

  it("never fails on warnings alone", () => {
    expect(reportResult([finding({ severity: "warning" })])).toBe("pass");
  });

  it("counts findings by severity", () => {
    const findings = [
      finding({}),
      finding({ severity: "blocker" }),
      finding({ severity: "blocker" }),
    ];
    expect(countBySeverity(findings)).toEqual({ pass: 1, warning: 0, blocker: 2 });
  });

  it("groups by check in fixed order with the most severe first", () => {
    const groups = groupByCheck([
      finding({ id: "a", check: "validation", severity: "warning" }),
      finding({ id: "b", check: "validation", severity: "blocker" }),
      finding({ id: "c", check: "drift" }),
    ]);
    expect(groups.map((g) => g.check)).toEqual(["drift", "validation", "preflight", "backup"]);
    expect(groups[1]?.findings.map((f) => f.id)).toEqual(["b", "a"]);
    expect(groups[2]?.findings).toEqual([]);
  });
});

describe("release steps", () => {
  it("marks earlier steps done and the current one current", () => {
    const steps = releaseSteps("approved");
    expect(steps.map((s) => s.status)).toEqual([
      "done",
      "done",
      "done",
      "current",
      "upcoming",
      "upcoming",
      "upcoming",
    ]);
  });

  it("marks every step done once deployed", () => {
    expect(releaseSteps("deployed").every((s) => s.status === "done")).toBe(true);
  });

  it("shows a failed release as failed at the deploy step", () => {
    const steps = releaseSteps("failed");
    expect(steps.find((s) => s.state === "deploying")?.status).toBe("failed");
    expect(steps.find((s) => s.state === "deployed")?.status).toBe("upcoming");
  });

  it("treats checking, backing up and deploying as in progress", () => {
    expect(["checking", "backing_up", "deploying"].every((s) => isInProgress(s as never))).toBe(
      true,
    );
    expect(isInProgress("ready")).toBe(false);
  });
});
