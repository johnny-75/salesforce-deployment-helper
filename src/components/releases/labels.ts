import type { CheckId, ReleaseState, Severity } from "@/lib/types";

export const STATE_LABELS: Record<ReleaseState, string> = {
  draft: "Draft",
  checking: "Checking",
  ready: "Ready",
  approved: "Approved",
  backing_up: "Backing up",
  deploying: "Deploying",
  deployed: "Deployed",
  failed: "Failed",
};

export const CHECK_LABELS: Record<CheckId, string> = {
  drift: "Drift detection",
  validation: "Validation",
  preflight: "Pre-flight org checks",
  backup: "Pre-deploy backup",
};

export const SEVERITY_LABELS: Record<Severity, string> = {
  pass: "Pass",
  warning: "Warning",
  blocker: "Blocker",
};

export function shortSha(sha: string): string {
  return sha.slice(0, 7);
}

export function formatDateTime(value: string | null | undefined): string | null {
  if (!value) return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" }).format(
    date,
  );
}
