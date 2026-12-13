import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { describeSalesforceError } from './errors.js';
import { checkOrgAccess } from './org-check.js';
import { openOrgSession } from './session.js';

const ORG_ID = '00D5g000004XyZaEAK';
const USER_ID = '0055g00000AbCdEAAV';

/**
 * Fake Salesforce: a token endpoint (refresh_token grant) and the REST query endpoint. Only the
 * most recently issued access token is valid, so a test can expire it whenever it likes.
 */
function fakeSalesforce() {
  const state = {
    validAccessToken: '',
    issued: 0,
    refreshTokens: new Set(['5Aep861.original']),
    rotate: false,
    refreshCalls: [] as URLSearchParams[],
    queries: [] as string[],
    permissions: { PermissionsModifyMetadata: true, PermissionsViewSetup: true },
    permissionQueryError: null as null | { errorCode: string; message: string },
  };
  let base = '';
  const server: Server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', base);
    const json = (status: number, body: unknown) =>
      res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
    if (url.pathname === '/services/oauth2/token' && req.method === 'POST') {
      let raw = '';
      req.on('data', (c: Buffer) => (raw += c.toString()));
      req.on('end', () => {
        const form = new URLSearchParams(raw);
        state.refreshCalls.push(form);
        const token = form.get('refresh_token') ?? '';
        if (form.get('grant_type') !== 'refresh_token' || form.get('client_id') !== 'key') {
          return json(400, {
            error: 'invalid_client_id',
            error_description: 'client identifier invalid',
          });
        }
        if (!state.refreshTokens.has(token)) {
          return json(400, {
            error: 'invalid_grant',
            error_description: 'expired access/refresh token',
          });
        }
        state.issued += 1;
        state.validAccessToken = `${ORG_ID}!access-${state.issued}`;
        const body: Record<string, string> = {
          access_token: state.validAccessToken,
          instance_url: base,
          id: `${base}/id/${ORG_ID}/${USER_ID}`,
          token_type: 'Bearer',
          issued_at: String(Date.now()),
        };
        if (state.rotate) {
          state.refreshTokens.delete(token);
          const next = `5Aep861.rotated-${state.issued}`;
          state.refreshTokens.add(next);
          body.refresh_token = next;
        }
        json(200, body);
      });
      return;
    }
    if (url.pathname.endsWith('/query')) {
      if (req.headers.authorization !== `Bearer ${state.validAccessToken}`) {
        return json(401, [
          { message: 'Session expired or invalid', errorCode: 'INVALID_SESSION_ID' },
        ]);
      }
      const q = url.searchParams.get('q') ?? '';
      state.queries.push(q);
      const records = (rows: unknown[]) =>
        json(200, { totalSize: rows.length, done: true, records: rows });
      if (q.includes('FROM Organization')) {
        return records([
          { Id: ORG_ID, Name: 'Acme', IsSandbox: false, OrganizationType: 'Enterprise Edition' },
        ]);
      }
      if (q.includes('FROM User ')) {
        return records([{ Id: USER_ID, Username: 'deploy@acme.com', IsActive: true }]);
      }
      if (q.includes('FROM PermissionSetAssignment')) {
        if (state.permissionQueryError) return json(400, [state.permissionQueryError]);
        return records([
          {
            PermissionSet: {
              PermissionsModifyMetadata: false,
              PermissionsViewSetup: true,
              PermissionsModifyAllData: false,
            },
          },
          { PermissionSet: { ...state.permissions, PermissionsModifyAllData: false } },
        ]);
      }
      return json(400, [{ errorCode: 'MALFORMED_QUERY', message: 'unexpected query' }]);
    }
    json(404, [{ errorCode: 'NOT_FOUND', message: 'not found' }]);
  });
  return {
    state,
    server,
    start: async () => {
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
      base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      return base;
    },
  };
}

describe('Salesforce session', () => {
  const sf = fakeSalesforce();
  let base = '';
  const app = { clientId: 'key', clientSecret: 'secret' };

  beforeAll(async () => {
    base = await sf.start();
  });
  afterAll(() => {
    sf.server.close();
  });
  beforeEach(() => {
    sf.state.refreshCalls.length = 0;
    sf.state.queries.length = 0;
    sf.state.rotate = false;
    sf.state.issued = 0;
    sf.state.refreshTokens = new Set(['5Aep861.original']);
    sf.state.permissions = { PermissionsModifyMetadata: true, PermissionsViewSetup: true };
    sf.state.permissionQueryError = null;
  });

  const open = (onRefreshTokenRotated?: (t: string) => Promise<void>) =>
    openOrgSession(app, {
      loginUrl: base,
      instanceUrl: base,
      refreshToken: '5Aep861.original',
      ...(onRefreshTokenRotated && { onRefreshTokenRotated }),
    });

  it('starts every job with a fresh access token from the refresh token', async () => {
    const { connection } = await open();
    expect(sf.state.refreshCalls).toHaveLength(1);
    expect(Object.fromEntries(sf.state.refreshCalls[0] ?? [])).toMatchObject({
      grant_type: 'refresh_token',
      refresh_token: '5Aep861.original',
      client_id: 'key',
      client_secret: 'secret',
    });
    expect(connection.accessToken).toBe(sf.state.validAccessToken);
  });

  it('refreshes an access token that expires mid-job and retries the call', async () => {
    const { connection } = await open();
    // Salesforce expires the session (timeout, logout, admin revoked sessions).
    sf.state.validAccessToken = 'something-else';
    const access = await checkOrgAccess(connection, USER_ID);
    expect(access.org.id).toBe(ORG_ID);
    expect(sf.state.refreshCalls).toHaveLength(2);
    expect(connection.accessToken).toBe(sf.state.validAccessToken);
  });

  it('hands a rotated refresh token to the caller, at the start and mid-job', async () => {
    sf.state.rotate = true;
    const stored: string[] = [];
    const session = await open(async (token) => {
      stored.push(token);
    });
    expect(stored).toEqual(['5Aep861.rotated-1']);
    sf.state.validAccessToken = 'expired';
    await checkOrgAccess(session.connection, USER_ID);
    await session.rotationsSettled();
    expect(stored).toEqual(['5Aep861.rotated-1', '5Aep861.rotated-2']);
    // The mid-job refresh used the rotated token, not the original one.
    expect(sf.state.refreshCalls[1]?.get('refresh_token')).toBe('5Aep861.rotated-1');
  });

  it('explains a revoked refresh token', async () => {
    sf.state.refreshTokens = new Set();
    const err = await open().catch((e: unknown) => e);
    expect(describeSalesforceError(err)).toMatchObject({
      code: 'refresh_token_invalid',
      retryable: false,
    });
  });

  it('reads the org, the user and missing permissions across profile and permission sets', async () => {
    const { connection } = await open();
    sf.state.permissions = { PermissionsModifyMetadata: false, PermissionsViewSetup: false };
    const access = await checkOrgAccess(connection, USER_ID);
    expect(access).toEqual({
      org: { id: ORG_ID, name: 'Acme', isSandbox: false, edition: 'Enterprise Edition' },
      user: { id: USER_ID, username: 'deploy@acme.com', isActive: true },
      // View Setup comes from the first assignment (say, the profile); Modify Metadata from none.
      missingPermissions: ['PermissionsModifyMetadata'],
    });
    expect(sf.state.queries.at(-1)).toContain(`WHERE AssigneeId = '${USER_ID}'`);
  });

  it('reports every required permission when the user cannot read their assignments', async () => {
    const { connection } = await open();
    sf.state.permissionQueryError = {
      errorCode: 'INSUFFICIENT_ACCESS',
      message: 'insufficient access rights on object id',
    };
    const access = await checkOrgAccess(connection, USER_ID);
    expect(access.missingPermissions).toEqual([
      'PermissionsModifyMetadata',
      'PermissionsViewSetup',
    ]);
  });

  it('refuses a user ID that is not a Salesforce ID (no SOQL injection)', async () => {
    const { connection } = await open();
    await expect(checkOrgAccess(connection, "005' OR Id != '")).rejects.toThrow(/Not a Salesforce/);
  });
});
