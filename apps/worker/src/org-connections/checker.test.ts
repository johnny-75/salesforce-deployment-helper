import { randomBytes, randomUUID } from 'node:crypto';
import { Database } from '@sfdh/db';
import type { OrgSession, OrgSessionInput } from '@sfdh/sf-client';
import { LocalKeyProvider, TokenVault } from '@sfdh/token-vault';
import { SecretReader } from '@sfdh/token-vault/reveal';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { OrgConnectionChecker, RetryableOrgCheckError, type SessionOpener } from './checker.js';

const appUrl = process.env.DATABASE_URL;
const ownerUrl = process.env.MIGRATE_DATABASE_URL;
if (process.env.CI && (!appUrl || !ownerUrl)) {
  throw new Error('CI must run the database tests: set DATABASE_URL and MIGRATE_DATABASE_URL.');
}

function sfId(prefix: string): string {
  return (prefix + randomBytes(12).toString('hex')).slice(0, 18);
}

interface FakeOrg {
  orgId: string;
  userId: string;
  name?: string;
  isSandbox?: boolean;
  username?: string;
  isActive?: boolean;
  permissions?: Record<string, boolean>[];
  apiRequestsRemaining?: number;
}

/** A session whose connection answers the org check's three queries from `org`. */
function sessionFor(org: FakeOrg): OrgSession {
  const connection = {
    version: '62.0',
    request: async (path: string) => {
      if (path === '/services/data/v62.0/limits/') {
        return {
          DailyApiRequests: { Max: 100_000, Remaining: org.apiRequestsRemaining ?? 99_000 },
        };
      }
      if (path !== '/services/data/') throw new Error(`unexpected request ${path}`);
      return [{ version: '61.0' }, { version: '62.0' }];
    },
    query: async (soql: string) => {
      if (soql.includes('FROM Organization')) {
        return {
          records: [
            {
              Id: org.orgId,
              Name: org.name ?? 'Acme',
              IsSandbox: org.isSandbox ?? false,
              OrganizationType: 'Enterprise Edition',
            },
          ],
        };
      }
      if (soql.includes('FROM User ')) {
        return {
          records: [
            {
              Id: org.userId,
              Username: org.username ?? 'deploy@acme.com',
              IsActive: org.isActive ?? true,
            },
          ],
        };
      }
      return {
        records: (
          org.permissions ?? [{ PermissionsModifyMetadata: true, PermissionsViewSetup: true }]
        ).map((p) => ({ PermissionSet: p })),
      };
    },
  };
  return {
    connection: connection as unknown as OrgSession['connection'],
    rotationsSettled: async () => {},
  };
}

describe.skipIf(!appUrl || !ownerUrl)('org connection checks', () => {
  const tenantId = randomUUID();
  const keys = new LocalKeyProvider(randomBytes(32));
  const vault = new TokenVault(keys);
  const app = { clientId: 'key', clientSecret: 'secret' };
  let owner: pg.Client;
  let db: Database;
  let reader: SecretReader;

  /** Adds a connection with a stored refresh token, as the API's callback does. */
  async function connection(org: FakeOrg, refreshToken = `5Aep861${randomUUID()}`) {
    return db.withTenant(tenantId, async (tx) => {
      const secretId = await vault.store(tx, tenantId, {
        purpose: 'salesforce.refresh_token',
        plaintext: refreshToken,
      });
      return tx.orgConnection.create({
        data: {
          tenantId,
          sfOrgId: org.orgId,
          sfUserId: org.userId,
          orgType: 'production',
          loginUrl: 'https://login.salesforce.com',
          instanceUrl: 'https://acme.my.salesforce.com',
          refreshTokenSecretId: secretId,
        },
      });
    });
  }

  async function row(id: string) {
    const { rows } = await owner.query('SELECT * FROM org_connections WHERE id = $1', [id]);
    return rows[0] as Record<string, unknown>;
  }

  function checker(open: SessionOpener, withApp = true) {
    return new OrgConnectionChecker(db, reader, vault, withApp ? app : null, () => {}, open);
  }

  beforeAll(async () => {
    owner = new pg.Client({ connectionString: ownerUrl });
    await owner.connect();
    await owner.query(
      `INSERT INTO tenants (id, slug, name, updated_at) VALUES ($1::uuid, $1::text, $1::text, now())`,
      [tenantId],
    );
    db = new Database({ url: appUrl as string });
    reader = new SecretReader(db, keys);
  });

  afterAll(async () => {
    await db?.close();
    if (owner) {
      for (const table of ['org_connections', 'vault_secrets', 'tenant_keys']) {
        await owner.query(`DELETE FROM ${table} WHERE tenant_id = $1`, [tenantId]);
      }
      await owner.end();
    }
  });

  it('signs in with the stored refresh token and records the org, user and permissions', async () => {
    const org: FakeOrg = {
      orgId: sfId('00D'),
      userId: sfId('005'),
      name: 'Acme Prod',
      username: 'sfdh-integration@acme.com',
      permissions: [{ PermissionsViewSetup: true }],
    };
    const conn = await connection(org, '5Aep861.stored-token');
    const seen: OrgSessionInput[] = [];
    const outcome = await checker(async (_app, input) => {
      seen.push(input);
      return sessionFor(org);
    }).check(tenantId, conn.id);
    expect(outcome).toBe('connected');
    expect(seen[0]).toMatchObject({
      refreshToken: '5Aep861.stored-token',
      loginUrl: 'https://login.salesforce.com',
      instanceUrl: 'https://acme.my.salesforce.com',
    });
    expect(await row(conn.id)).toMatchObject({
      status: 'connected',
      org_name: 'Acme Prod',
      username: 'sfdh-integration@acme.com',
      org_type: 'production',
      missing_permissions: ['PermissionsModifyMetadata'],
      max_api_version: '62.0',
      api_requests_max: 100_000,
      api_requests_remaining: 99_000,
      last_error: null,
    });
    expect((await row(conn.id)).last_checked_at).toBeInstanceOf(Date);
  });

  it('takes the org type from Salesforce', async () => {
    const org = { orgId: sfId('00D'), userId: sfId('005'), isSandbox: true };
    const conn = await connection(org);
    await checker(async () => sessionFor(org)).check(tenantId, conn.id);
    expect((await row(conn.id)).org_type).toBe('sandbox');
  });

  it('stores a refresh token Salesforce rotated', async () => {
    const org = { orgId: sfId('00D'), userId: sfId('005') };
    const conn = await connection(org, '5Aep861.before');
    await checker(async (_app, input) => {
      await input.onRefreshTokenRotated?.('5Aep861.after');
      return sessionFor(org);
    }).check(tenantId, conn.id);
    const stored = await reader.withSecret(
      tenantId,
      conn.refreshTokenSecretId as string,
      async (t) => t,
    );
    expect(stored).toBe('5Aep861.after');
  });

  it('records a revoked token as an error with a cause and a next step', async () => {
    const org = { orgId: sfId('00D'), userId: sfId('005') };
    const conn = await connection(org);
    const outcome = await checker(async () => {
      throw Object.assign(new Error('expired access/refresh token'), { name: 'invalid_grant' });
    }).check(tenantId, conn.id);
    expect(outcome).toBe('error');
    const r = await row(conn.id);
    expect(r.status).toBe('error');
    expect(r.last_error).toMatchObject({ code: 'refresh_token_invalid' });
    expect(JSON.stringify(r.last_error)).toContain('Connect the org again');
  });

  it('retries temporary problems and records them only on the last attempt', async () => {
    const org = { orgId: sfId('00D'), userId: sfId('005') };
    const conn = await connection(org);
    const down: SessionOpener = async () => {
      throw new Error('connect ETIMEDOUT 1.2.3.4:443');
    };
    await expect(checker(down).check(tenantId, conn.id, { final: false })).rejects.toBeInstanceOf(
      RetryableOrgCheckError,
    );
    expect((await row(conn.id)).status).toBe('checking');
    expect(await checker(down).check(tenantId, conn.id, { final: true })).toBe('error');
    expect((await row(conn.id)).last_error).toMatchObject({ code: 'salesforce_unreachable' });
  });

  it('does not overwrite a connection that was reconnected while the check ran', async () => {
    const org = { orgId: sfId('00D'), userId: sfId('005') };
    const conn = await connection(org);
    const outcome = await checker(async () => {
      // A reconnect lands mid-check: new token, status back to checking.
      await db.withTenant(tenantId, async (tx) => {
        const secretId = await vault.store(tx, tenantId, {
          purpose: 'salesforce.refresh_token',
          plaintext: '5Aep861.newer',
        });
        await tx.orgConnection.update({
          where: { id: conn.id },
          data: { refreshTokenSecretId: secretId },
        });
        await vault.delete(tx, tenantId, conn.refreshTokenSecretId as string);
      });
      return sessionFor(org);
    }).check(tenantId, conn.id);
    expect(outcome).toBe('gone');
    expect(await row(conn.id)).toMatchObject({ status: 'checking', username: null });
  });

  it('flags a token that signs in to another org, and a deactivated user', async () => {
    const org = { orgId: sfId('00D'), userId: sfId('005') };
    const conn = await connection(org);
    await checker(async () => sessionFor({ ...org, orgId: sfId('00D') })).check(tenantId, conn.id);
    expect((await row(conn.id)).last_error).toMatchObject({ code: 'org_mismatch' });

    const other = { orgId: sfId('00D'), userId: sfId('005'), isActive: false };
    const conn2 = await connection(other);
    await checker(async () => sessionFor(other)).check(tenantId, conn2.id);
    expect((await row(conn2.id)).last_error).toMatchObject({ code: 'user_inactive' });
  });

  it('says what to set when the worker has no connected app credentials', async () => {
    const org = { orgId: sfId('00D'), userId: sfId('005') };
    const conn = await connection(org);
    expect(await checker(async () => sessionFor(org), false).check(tenantId, conn.id)).toBe(
      'error',
    );
    expect((await row(conn.id)).last_error).toMatchObject({ code: 'salesforce_not_configured' });
  });

  it('skips a disconnected org: it has no token to sign in with', async () => {
    const org = { orgId: sfId('00D'), userId: sfId('005') };
    const conn = await connection(org);
    await db.withTenant(tenantId, async (tx) => {
      await tx.orgConnection.update({
        where: { id: conn.id },
        data: { status: 'disconnected', refreshTokenSecretId: null },
      });
      await vault.delete(tx, tenantId, conn.refreshTokenSecretId as string);
    });
    let opened = false;
    const outcome = await checker(async () => {
      opened = true;
      return sessionFor(org);
    }).check(tenantId, conn.id);
    expect(outcome).toBe('gone');
    expect(opened).toBe(false);
    expect((await row(conn.id)).status).toBe('disconnected');
  });

  it('ignores a connection that no longer exists', async () => {
    expect(
      await checker(async () => sessionFor({ orgId: '', userId: '' })).check(
        tenantId,
        randomUUID(),
      ),
    ).toBe('gone');
  });
});
