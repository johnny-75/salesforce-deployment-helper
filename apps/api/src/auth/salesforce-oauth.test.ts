import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  authorizeUrl,
  exchangeCode,
  isSalesforceHost,
  loadSalesforceOAuthConfig,
  OrgConnectError,
  resolveLoginUrl,
  type SalesforceOAuthConfig,
} from './salesforce-oauth.js';

const ORG_ID = '00D5g000004XyZaEAK';
const USER_ID = '0055g00000AbCdEAAV';
const SECRET = 'consumer-secret';

function config(overrides: Partial<SalesforceOAuthConfig> = {}): SalesforceOAuthConfig {
  return {
    ...loadSalesforceOAuthConfig('https://api.test', {
      NODE_ENV: 'production',
      SALESFORCE_CLIENT_ID: 'consumer-key',
      SALESFORCE_CLIENT_SECRET: SECRET,
    }),
    ...overrides,
  };
}

function signed(body: Record<string, string>): Record<string, string> {
  const signature = createHmac('sha256', SECRET)
    .update((body.id ?? '') + (body.issued_at ?? ''))
    .digest('base64');
  return { ...body, signature };
}

function tokenBody(overrides: Record<string, string> = {}): Record<string, string> {
  return signed({
    access_token: '00D5g000004XyZa!AQ0AQ.access',
    refresh_token: '5Aep861refresh',
    instance_url: 'https://acme.my.salesforce.com',
    id: `https://login.salesforce.com/id/${ORG_ID}/${USER_ID}`,
    issued_at: '1765600000000',
    scope: 'refresh_token api',
    token_type: 'Bearer',
    ...overrides,
  });
}

function fakeFetch(status: number, body: unknown, seen?: { url?: string; form?: URLSearchParams }) {
  return (async (url: string | URL | Request, init?: RequestInit) => {
    if (seen) {
      seen.url = String(url);
      seen.form = new URLSearchParams(String(init?.body));
    }
    return new Response(JSON.stringify(body), {
      status,
      headers: { 'content-type': 'application/json' },
    });
  }) as typeof fetch;
}

describe('Salesforce OAuth', () => {
  it('uses login.salesforce.com for production and test.salesforce.com for sandboxes', () => {
    const c = config();
    expect(resolveLoginUrl(c, 'production', undefined)).toBe('https://login.salesforce.com');
    expect(resolveLoginUrl(c, 'sandbox', undefined)).toBe('https://test.salesforce.com');
    expect(c.callbackUrl).toBe('https://api.test/v1/org-connections/oauth/callback');
  });

  it('accepts a My Domain that matches the org type and refuses anything else', () => {
    const c = config();
    expect(resolveLoginUrl(c, 'production', 'https://Acme.my.salesforce.com/')).toBe(
      'https://acme.my.salesforce.com',
    );
    expect(resolveLoginUrl(c, 'sandbox', 'acme--uat.sandbox.my.salesforce.com')).toBe(
      'https://acme--uat.sandbox.my.salesforce.com',
    );
    for (const bad of ['evil.com', 'acme.my.salesforce.com.evil.com', 'https://a.b/c']) {
      expect(() => resolveLoginUrl(c, 'production', bad)).toThrow(OrgConnectError);
    }
    expect(() => resolveLoginUrl(c, 'production', 'acme--uat.sandbox.my.salesforce.com')).toThrow(
      /sandbox address/,
    );
    expect(() => resolveLoginUrl(c, 'sandbox', 'acme.my.salesforce.com')).toThrow(
      /not a sandbox address/,
    );
  });

  it('trims trailing slashes in linear time, whatever the input', async () => {
    expect(resolveLoginUrl(config(), 'production', 'acme.my.salesforce.com///')).toBe(
      'https://acme.my.salesforce.com',
    );
    // Many slashes not at the end: a /\/+$/ regex would take quadratic time here.
    const slashes = `https://acme.my.salesforce.com${'/'.repeat(100_000)}x`;
    const started = Date.now();
    await expect(
      exchangeCode(
        config(),
        'https://login.salesforce.com',
        'c',
        'v',
        fakeFetch(200, tokenBody({ instance_url: slashes })),
      ),
    ).rejects.toMatchObject({ code: 'salesforce_response_invalid' });
    expect(Date.now() - started).toBeLessThan(1_000);
  });

  it('only treats https Salesforce hosts as Salesforce', () => {
    expect(isSalesforceHost('https://login.salesforce.com')).toBe(true);
    expect(isSalesforceHost('https://acme.my.salesforce.com')).toBe(true);
    expect(isSalesforceHost('https://acme.lightning.force.com')).toBe(true);
    expect(isSalesforceHost('http://login.salesforce.com')).toBe(false);
    expect(isSalesforceHost('https://login.salesforce.com.evil.com')).toBe(false);
    expect(isSalesforceHost('https://evilsalesforce.com')).toBe(false);
    expect(isSalesforceHost('https://user:pw@login.salesforce.com')).toBe(false);
    expect(isSalesforceHost('https://login.salesforce.com:8443')).toBe(false);
    expect(isSalesforceHost('http://127.0.0.1:1234')).toBe(false);
    expect(isSalesforceHost('http://127.0.0.1:1234', true)).toBe(true);
  });

  it('refuses a login URL override that is not a Salesforce host', () => {
    expect(() =>
      loadSalesforceOAuthConfig('https://api.test', {
        NODE_ENV: 'test',
        SALESFORCE_LOGIN_URL: 'https://evil.com',
      }),
    ).toThrow(/not an https Salesforce host/);
  });

  it('asks for api and refresh_token only, with PKCE (S256)', () => {
    const url = new URL(authorizeUrl(config(), 'https://test.salesforce.com', 'state-1', 'chal'));
    expect(url.origin + url.pathname).toBe('https://test.salesforce.com/services/oauth2/authorize');
    expect(Object.fromEntries(url.searchParams)).toMatchObject({
      response_type: 'code',
      client_id: 'consumer-key',
      redirect_uri: 'https://api.test/v1/org-connections/oauth/callback',
      scope: 'api refresh_token',
      state: 'state-1',
      code_challenge: 'chal',
      code_challenge_method: 'S256',
    });
  });

  it('exchanges the code with the PKCE verifier and reads org and user IDs', async () => {
    const seen: { url?: string; form?: URLSearchParams } = {};
    const grant = await exchangeCode(
      config(),
      'https://login.salesforce.com',
      'code-1',
      'verifier-1',
      fakeFetch(200, tokenBody(), seen),
    );
    expect(grant).toEqual({
      refreshToken: '5Aep861refresh',
      instanceUrl: 'https://acme.my.salesforce.com',
      orgId: ORG_ID,
      userId: USER_ID,
      scopes: ['refresh_token', 'api'],
    });
    expect(seen.url).toBe('https://login.salesforce.com/services/oauth2/token');
    expect(Object.fromEntries(seen.form ?? [])).toEqual({
      grant_type: 'authorization_code',
      code: 'code-1',
      client_id: 'consumer-key',
      client_secret: SECRET,
      redirect_uri: 'https://api.test/v1/org-connections/oauth/callback',
      code_verifier: 'verifier-1',
    });
  });

  it('refuses a response with a bad signature, a foreign instance URL or no refresh token', async () => {
    const run = (body: unknown) =>
      exchangeCode(config(), 'https://login.salesforce.com', 'c', 'v', fakeFetch(200, body));
    await expect(run({ ...tokenBody(), signature: 'bm9wZQ==' })).rejects.toMatchObject({
      code: 'salesforce_response_invalid',
    });
    await expect(
      run(tokenBody({ instance_url: 'https://attacker.example.com' })),
    ).rejects.toMatchObject({ code: 'salesforce_response_invalid' });
    await expect(
      run(tokenBody({ id: 'https://login.salesforce.com/id/x/y' })),
    ).rejects.toMatchObject({ code: 'salesforce_response_invalid' });
    const noRefresh: Record<string, string | undefined> = {
      ...tokenBody(),
      refresh_token: undefined,
    };
    await expect(run(noRefresh)).rejects.toMatchObject({ code: 'refresh_token_missing' });
    await expect(run(tokenBody({ scope: 'refresh_token' }))).rejects.toMatchObject({
      code: 'api_scope_missing',
    });
  });

  it('skips the signature check when no client secret is configured (PKCE-only app)', async () => {
    const unsigned: Record<string, string | undefined> = { ...tokenBody(), signature: undefined };
    const grant = await exchangeCode(
      config({ clientSecret: null }),
      'https://login.salesforce.com',
      'c',
      'v',
      fakeFetch(200, unsigned),
    );
    expect(grant.orgId).toBe(ORG_ID);
  });

  it('explains Salesforce token errors with a cause and a next step', async () => {
    const err = await exchangeCode(
      config(),
      'https://login.salesforce.com',
      'c',
      'v',
      fakeFetch(400, { error: 'invalid_grant', error_description: 'expired authorization code' }),
    ).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(OrgConnectError);
    expect(err).toMatchObject({
      code: 'authorization_code_invalid',
      fix: 'Click Connect org and approve again.',
    });
    expect((err as OrgConnectError).cause).toContain('expired authorization code');

    const down = await exchangeCode(
      config(),
      'https://login.salesforce.com',
      'c',
      'v',
      (async () => {
        throw new Error('ECONNRESET');
      }) as typeof fetch,
    ).catch((e: unknown) => e);
    expect(down).toMatchObject({ code: 'salesforce_unreachable' });
  });

  it('refuses to send a code anywhere but a Salesforce host', async () => {
    await expect(
      exchangeCode(config(), 'https://evil.com', 'c', 'v', fakeFetch(200, tokenBody())),
    ).rejects.toMatchObject({ code: 'salesforce_response_invalid' });
  });
});
