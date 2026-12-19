import { describe, expect, it } from 'vitest';
import { describeSalesforceError } from './errors.js';
import { dailyApiRequests } from './org-check.js';
import { type FetchLike, revokeRefreshToken } from './revoke.js';

function fakeFetch(status: number, body = '') {
  const calls: { url: string; init: RequestInit }[] = [];
  const impl: FetchLike = async (url, init) => {
    calls.push({ url, init });
    return new Response(body, { status });
  };
  return { impl, calls };
}

describe('revokeRefreshToken', () => {
  it('posts the token as a form to the org’s login host', async () => {
    const { impl, calls } = fakeFetch(200);
    await expect(
      revokeRefreshToken('https://acme.my.salesforce.com/', 'tok/1+2', impl),
    ).resolves.toBe('revoked');
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe('https://acme.my.salesforce.com/services/oauth2/revoke');
    expect(calls[0]?.init.method).toBe('POST');
    expect(new URLSearchParams(String(calls[0]?.init.body)).get('token')).toBe('tok/1+2');
  });

  it('treats a token Salesforce no longer knows as nothing left to revoke', async () => {
    const { impl } = fakeFetch(
      400,
      '{"error":"invalid_token","error_description":"invalid token"}',
    );
    await expect(revokeRefreshToken('https://login.salesforce.com', 't', impl)).resolves.toBe(
      'already_invalid',
    );
  });

  it('throws a retryable problem when Salesforce is down, without the token', async () => {
    const { impl } = fakeFetch(503, 'down');
    const err = await revokeRefreshToken('https://login.salesforce.com', 'secret-tok', impl).catch(
      (e: unknown) => e,
    );
    const problem = describeSalesforceError(err);
    expect(problem).toMatchObject({ code: 'salesforce_unreachable', retryable: true });
    expect(JSON.stringify(problem)).not.toContain('secret-tok');
  });

  it('throws a final problem when Salesforce refuses for another reason', async () => {
    const { impl } = fakeFetch(403, 'nope');
    const err = await revokeRefreshToken('https://login.salesforce.com', 't', impl).catch(
      (e: unknown) => e,
    );
    expect(describeSalesforceError(err)).toMatchObject({
      code: 'revoke_refused',
      retryable: false,
    });
  });

  it('lets network failures through as retryable', async () => {
    const impl: FetchLike = async () => {
      throw new TypeError('fetch failed');
    };
    const err = await revokeRefreshToken('https://login.salesforce.com', 't', impl).catch(
      (e: unknown) => e,
    );
    expect(describeSalesforceError(err).retryable).toBe(true);
  });
});

describe('dailyApiRequests', () => {
  it('reads DailyApiRequests from /limits for the session’s API version', async () => {
    const paths: string[] = [];
    const client = {
      request: async (path: string) => {
        paths.push(path);
        return { DailyApiRequests: { Max: 100_000, Remaining: 98_765 }, DataStorageMB: {} };
      },
    };
    await expect(dailyApiRequests(client, '62.0')).resolves.toEqual({
      max: 100_000,
      remaining: 98_765,
    });
    expect(paths).toEqual(['/services/data/v62.0/limits/']);
  });

  it('is null when the limits cannot be read or look wrong', async () => {
    const failing = { request: async () => Promise.reject(new Error('INSUFFICIENT_ACCESS')) };
    await expect(dailyApiRequests(failing, '62.0')).resolves.toBeNull();
    const odd = { request: async () => ({ DailyApiRequests: { Max: '5', Remaining: 1 } }) };
    await expect(dailyApiRequests(odd, '62.0')).resolves.toBeNull();
  });
});
