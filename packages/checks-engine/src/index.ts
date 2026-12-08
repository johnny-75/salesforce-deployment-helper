import type { CheckRunResult, Finding, Severity } from '@sfdh/types';

const SEVERITY_RANK: Record<Severity, number> = { pass: 0, warning: 1, blocker: 2 };

/** The most severe level among the findings; `pass` when there are none. */
export function highestSeverity(findings: readonly Finding[]): Severity {
  let highest: Severity = 'pass';
  for (const finding of findings) {
    if (SEVERITY_RANK[finding.severity] > SEVERITY_RANK[highest]) {
      highest = finding.severity;
    }
  }
  return highest;
}

/** A check run fails when any blocker is present. Warnings do not fail a run. */
export function checkRunResult(findings: readonly Finding[]): CheckRunResult {
  return highestSeverity(findings) === 'blocker' ? 'fail' : 'pass';
}
