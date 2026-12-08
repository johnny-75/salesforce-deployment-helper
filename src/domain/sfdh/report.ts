import { CHECK_IDS, type CheckId, type CheckRunResult, type ReleaseState, type Severity } from './types';

/** A finding as shown in a check report. A blocker with an override reason no longer stops the release. */
export interface ReportFinding {
  id: string;
  check: CheckId;
  severity: Severity;
  component?: string | null | undefined;
  cause: string;
  fix: string;
  overrideReason?: string | null | undefined;
}

const SEVERITY_RANK: Record<Severity, number> = { pass: 0, warning: 1, blocker: 2 };

/** True when a release manager has overridden this blocker with a reason. */
export function isOverridden(finding: ReportFinding): boolean {
  return finding.severity === 'blocker' && (finding.overrideReason ?? '').trim().length > 0;
}

/** Blockers that still stop the release: not overridden with a reason. */
export function unresolvedBlockers(findings: readonly ReportFinding[]): ReportFinding[] {
  return findings.filter((finding) => finding.severity === 'blocker' && !isOverridden(finding));
}

/** A report fails while any blocker is unresolved. Warnings never fail it. */
export function reportResult(findings: readonly ReportFinding[]): CheckRunResult {
  return unresolvedBlockers(findings).length > 0 ? 'fail' : 'pass';
}

export function countBySeverity(findings: readonly ReportFinding[]): Record<Severity, number> {
  const counts: Record<Severity, number> = { pass: 0, warning: 0, blocker: 0 };
  for (const finding of findings) counts[finding.severity] += 1;
  return counts;
}

export interface CheckGroup {
  check: CheckId;
  /** Most severe first. */
  findings: ReportFinding[];
}

/** One group per check, in the fixed check order, including checks with no findings. */
export function groupByCheck(findings: readonly ReportFinding[]): CheckGroup[] {
  return CHECK_IDS.map((check) => ({
    check,
    findings: findings
      .filter((finding) => finding.check === check)
      .sort((a, b) => SEVERITY_RANK[b.severity] - SEVERITY_RANK[a.severity]),
  }));
}

/** The Mode A path a release walks when nothing fails. */
export const RELEASE_PATH = [
  'draft',
  'checking',
  'ready',
  'approved',
  'backing_up',
  'deploying',
  'deployed',
] as const satisfies readonly ReleaseState[];

export type StepStatus = 'done' | 'current' | 'upcoming' | 'failed';

/** Where each step of the path stands for a release in `state`. A failed release failed at the deploy step. */
export function releaseSteps(state: ReleaseState): { state: ReleaseState; status: StepStatus }[] {
  const failed = state === 'failed';
  const currentIndex = failed ? RELEASE_PATH.indexOf('deploying') : RELEASE_PATH.indexOf(state);
  return RELEASE_PATH.map((step, index) => {
    let status: StepStatus = 'upcoming';
    if (index < currentIndex) status = 'done';
    else if (index === currentIndex) status = failed ? 'failed' : state === 'deployed' ? 'done' : 'current';
    return { state: step, status };
  });
}

/** States in which background jobs are still changing the release. */
export function isInProgress(state: ReleaseState): boolean {
  return state === 'checking' || state === 'backing_up' || state === 'deploying';
}
