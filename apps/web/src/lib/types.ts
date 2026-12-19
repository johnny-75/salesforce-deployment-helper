/** Shapes the team's API uses for check findings (see docs/web-api-contract.md). */

export const SEVERITIES = ["pass", "warning", "blocker"] as const;
export type Severity = (typeof SEVERITIES)[number];

export const CHECK_IDS = ["drift", "validation", "preflight", "backup"] as const;
export type CheckId = (typeof CHECK_IDS)[number];

/** Mode A release lifecycle. Any blocker returns the release to `draft`. */
export const RELEASE_STATES = [
  "draft",
  "checking",
  "ready",
  "approved",
  "backing_up",
  "deploying",
  "deployed",
  "failed",
] as const;
export type ReleaseState = (typeof RELEASE_STATES)[number];

export type CheckRunResult = "pass" | "fail";

/** One result of a check, as shown in a report. A blocker with an override reason no longer stops the release. */
export interface Finding {
  id: string;
  check: CheckId;
  severity: Severity;
  /** Metadata component, e.g. `ApexClass:AccountService`. Absent for org-level findings. */
  component?: string | null | undefined;
  cause: string;
  fix: string;
  overrideReason?: string | null | undefined;
}

export interface CheckRun {
  id: string;
  trigger?: "ui" | "api" | null | undefined;
  status: string;
  result?: CheckRunResult | null | undefined;
  startedAt?: string | null | undefined;
  finishedAt?: string | null | undefined;
  findings: Finding[];
}

// Releases themselves are typed from their schemas in src/lib/releases-api.ts.
