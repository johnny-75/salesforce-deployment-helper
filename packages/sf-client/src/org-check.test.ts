import { describe, expect, it } from 'vitest';
import { describeSalesforceError } from './errors.js';
import { missingPermissions } from './org-check.js';

describe('missingPermissions', () => {
  it('needs both permissions from at least one of the user’s permission sets', () => {
    expect(missingPermissions([])).toEqual(['PermissionsModifyMetadata', 'PermissionsViewSetup']);
    expect(
      missingPermissions([
        { PermissionSet: { PermissionsViewSetup: true } },
        { PermissionSet: { PermissionsModifyMetadata: true } },
      ]),
    ).toEqual([]);
    expect(missingPermissions([{ PermissionSet: { PermissionsViewSetup: true } }])).toEqual([
      'PermissionsModifyMetadata',
    ]);
  });

  it('counts Modify All Data as Modify Metadata', () => {
    expect(
      missingPermissions([
        { PermissionSet: { PermissionsModifyAllData: true, PermissionsViewSetup: true } },
      ]),
    ).toEqual([]);
  });

  it('ignores rows without a permission set and non-boolean values', () => {
    expect(
      missingPermissions([
        { PermissionSet: null },
        { PermissionSet: { PermissionsViewSetup: 'true' } },
      ]),
    ).toEqual(['PermissionsModifyMetadata', 'PermissionsViewSetup']);
  });
});

describe('describeSalesforceError', () => {
  const named = (name: string, message = 'x') => Object.assign(new Error(message), { name });

  it('gives every problem a cause and a next step', () => {
    for (const err of [
      named('invalid_grant', 'expired access/refresh token'),
      new Error('Unable to refresh session due to: expired access/refresh token'),
      named('invalid_client_id'),
      named('inactive_user'),
      named('API_DISABLED_FOR_ORG'),
      named('API_CURRENTLY_DISABLED'),
      named('REQUEST_LIMIT_EXCEEDED'),
      new Error('connect ECONNREFUSED 1.2.3.4:443'),
      named('WEIRD_THING', 'odd'),
    ]) {
      const problem = describeSalesforceError(err);
      expect(problem.cause.length).toBeGreaterThan(10);
      expect(problem.fix.length).toBeGreaterThan(10);
    }
  });

  it('tells temporary problems from permanent ones', () => {
    expect(describeSalesforceError(new Error('socket hang up')).retryable).toBe(true);
    expect(describeSalesforceError(named('ERROR_HTTP_503')).retryable).toBe(true);
    expect(describeSalesforceError(named('REQUEST_LIMIT_EXCEEDED')).retryable).toBe(true);
    expect(describeSalesforceError(named('invalid_grant')).retryable).toBe(false);
    expect(describeSalesforceError(named('API_CURRENTLY_DISABLED'))).toMatchObject({
      code: 'api_disabled_for_user',
      retryable: false,
    });
  });
});
