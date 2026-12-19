import { describe, expect, it } from 'vitest';
import { branchMatchesPattern } from './projects.js';
import { COMMIT_SHA_PATTERN } from './releases.js';

describe('branchMatchesPattern', () => {
  it('matches `*` within one path segment only', () => {
    expect(branchMatchesPattern('release/*', 'release/1.4')).toBe(true);
    expect(branchMatchesPattern('release/*', 'release/1/hotfix')).toBe(false);
    expect(branchMatchesPattern('release/*', 'feature/x')).toBe(false);
    expect(branchMatchesPattern('main', 'main')).toBe(true);
    expect(branchMatchesPattern('rel-*-rc', 'rel-2.0-rc')).toBe(true);
  });

  it('treats regex characters in the pattern literally', () => {
    expect(branchMatchesPattern('release/1.0', 'release/1x0')).toBe(false);
    expect(branchMatchesPattern('release/1.0', 'release/1.0')).toBe(true);
  });
});

describe('COMMIT_SHA_PATTERN', () => {
  it('accepts short and full SHAs only', () => {
    expect(COMMIT_SHA_PATTERN.test('abc1234')).toBe(true);
    expect(COMMIT_SHA_PATTERN.test('a'.repeat(40))).toBe(true);
    expect(COMMIT_SHA_PATTERN.test('abc123')).toBe(false);
    expect(COMMIT_SHA_PATTERN.test('main')).toBe(false);
    expect(COMMIT_SHA_PATTERN.test('a'.repeat(41))).toBe(false);
  });
});
