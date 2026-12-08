import type { Finding } from './types';
import { describe, expect, it } from 'vitest';
import { checkRunResult, highestSeverity } from './checks-engine';

const finding = (severity: Finding['severity']): Finding => ({
  check: 'preflight',
  severity,
  cause: 'test cause',
  fix: 'test fix',
});

describe('highestSeverity', () => {
  it('returns pass when there are no findings', () => {
    expect(highestSeverity([])).toBe('pass');
  });

  it('returns the most severe level', () => {
    expect(highestSeverity([finding('pass'), finding('warning')])).toBe('warning');
    expect(highestSeverity([finding('warning'), finding('blocker'), finding('pass')])).toBe(
      'blocker',
    );
  });
});

describe('checkRunResult', () => {
  it('fails when any blocker is present', () => {
    expect(checkRunResult([finding('warning'), finding('blocker')])).toBe('fail');
  });

  it('passes with only warnings', () => {
    expect(checkRunResult([finding('warning'), finding('pass')])).toBe('pass');
  });
});
