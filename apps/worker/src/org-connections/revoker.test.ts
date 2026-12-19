import { randomBytes, randomUUID } from 'node:crypto';
import { Database } from '@sfdh/db';
import type { FetchLike } from '@sfdh/sf-client';
import { LocalKeyProvider, TokenVault } from '@sfdh/token-vault';
import { SecretReader } from '@sfdh/token-vault/reveal';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { OrgTokenRevoker, RetryableRevokeError } from './revoker.js';
import { type JobAdder, OrgHealthSweep } from './sweep.js';

const appUrl = process.env.DATABASE_URL;
const ownerUrl = process.env.MIGRATE_DATABASE_URL;
if (process.env.CI && (!appUrl || !ownerUrl)) {
  throw new Error('CI must run the database tests: set DATABASE_URL and MIGRATE_DATABASE_URL.');
}

function sfId(prefix: string): string {
  return (prefix + randomBytes(12).toString('hex')).slice(0, 18);
}

/** A fake Salesforce revoke endpoint answering with `status` and `body`. */
function salesforce(status: number, body = '') {
  const calls: { url: string; token: string | null }[] = [];
  const impl: FetchLike = async (url, init) => {
    calls.push({ url, token: new URLSearchParams(String(init.body)).get('token') });
    return new Response(body, { status });
  };
  return { impl, calls };
}

describe.skipIf(!appUrl || !ownerUrl)('revoking disconnected orgs’ tokens', () => {
  const tenantId = randomUUID();
  const keys = new LocalKeyProvider(randomBytes(32));
  const vault = new TokenVault(keys);
  let owner: pg.Client;
  let db: Database;
  let reader: SecretReader;

  /** A token waiting to be revoked, as the API's disconnect leaves it. */
  async function pending(refreshToken = `5Aep861${randomUUID()}`) {
    return db.withTenant(tenantId, async (tx) => {
      const secretId = await vault.store(tx, tenantId, {
        purpose: 'salesforce.refresh_token',
        plaintext: refreshToken,
      });
      return tx.orgTokenRevocation.create({
        data: {
          tenantId,
          secretId,
          orgConnectionId: randomUUID(),
          sfOrgId: sfId('00D'),
          orgLabel: 'Acme (production)',
          loginUrl: 'https://acme.my.salesforce.com',
        },
      });
    });
  }

  async function exists(table: string, id: string): Promise<boolean> {
    const { rowCount } = await owner.query(`SELECT 1 FROM ${table} WHERE id = $1`, [id]);
    return (rowCount ?? 0) > 0;
  }

  async function events(targetLabel = 'Acme (production)') {
    const { rows } = await owner.query(
      `SELECT action, metadata FROM audit_events WHERE tenant_id = $1 AND target_label = $2
       ORDER BY occurred_at`,
      [tenantId, targetLabel],
    );
    return rows as { action: string; metadata: Record<string, unknown> }[];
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
      for (const table of [
        'org_token_revocations',
        'org_connections',
        'vault_secrets',
        'tenant_keys',
      ]) {
        await owner.query(`DELETE FROM ${table} WHERE tenant_id = $1`, [tenantId]);
      }
      await owner.end();
    }
  });

  it('revokes the token at the org’s login host, then deletes it and audits (acceptance)', async () => {
    const row = await pending('5Aep861.to-revoke');
    const sf = salesforce(200);
    const revoker = new OrgTokenRevoker(db, reader, vault, () => {}, sf.impl);
    expect(await revoker.revoke(tenantId, row.id)).toBe('revoked');
    expect(sf.calls).toEqual([
      { url: 'https://acme.my.salesforce.com/services/oauth2/revoke', token: '5Aep861.to-revoke' },
    ]);
    expect(await exists('org_token_revocations', row.id)).toBe(false);
    expect(await exists('vault_secrets', row.secretId)).toBe(false);
    const audit = (await events()).filter((e) => e.action === 'org_connection.access_revoked');
    expect(audit.at(-1)?.metadata).toMatchObject({ result: 'revoked', orgId: row.sfOrgId });
    expect(JSON.stringify(audit)).not.toContain('5Aep861');
    // A second job for the same revocation finds nothing to do.
    expect(await revoker.revoke(tenantId, row.id)).toBe('gone');
  });

  it('counts a token Salesforce no longer knows as revoked', async () => {
    const row = await pending();
    const sf = salesforce(400, '{"error":"invalid_token"}');
    const revoker = new OrgTokenRevoker(db, reader, vault, () => {}, sf.impl);
    expect(await revoker.revoke(tenantId, row.id)).toBe('revoked');
    expect(await exists('vault_secrets', row.secretId)).toBe(false);
  });

  it('retries while Salesforce is down, then keeps the token for the sweep and audits once', async () => {
    const label = `Down ${randomUUID()}`;
    const row = await pending();
    await owner.query('UPDATE org_token_revocations SET org_label = $1 WHERE id = $2', [
      label,
      row.id,
    ]);
    const revoker = new OrgTokenRevoker(db, reader, vault, () => {}, salesforce(503).impl);
    await expect(revoker.revoke(tenantId, row.id, { final: false })).rejects.toBeInstanceOf(
      RetryableRevokeError,
    );
    expect(await revoker.revoke(tenantId, row.id, { final: true })).toBe('pending');
    expect(await revoker.revoke(tenantId, row.id, { final: true })).toBe('pending');
    const { rows } = await owner.query(
      'SELECT attempts, last_error FROM org_token_revocations WHERE id = $1',
      [row.id],
    );
    expect(rows[0]).toMatchObject({ attempts: 2, last_error: { code: 'salesforce_unreachable' } });
    expect(await exists('vault_secrets', row.secretId)).toBe(true);
    expect((await events(label)).map((e) => e.action)).toEqual(['org_connection.revoke_failed']);

    // Salesforce is back: the next try finishes it.
    const ok = new OrgTokenRevoker(db, reader, vault, () => {}, salesforce(200).impl);
    expect(await ok.revoke(tenantId, row.id)).toBe('revoked');
    expect((await events(label)).map((e) => e.action)).toEqual([
      'org_connection.revoke_failed',
      'org_connection.access_revoked',
    ]);
  });

  it('deletes a token that can never be decrypted, saying how to revoke it in Salesforce', async () => {
    const label = `Unreadable ${randomUUID()}`;
    const row = await pending();
    await owner.query('UPDATE org_token_revocations SET org_label = $1 WHERE id = $2', [
      label,
      row.id,
    ]);
    // Another key: the stored ciphertext can't be opened.
    const otherReader = new SecretReader(db, new LocalKeyProvider(randomBytes(32)));
    const sf = salesforce(200);
    const revoker = new OrgTokenRevoker(db, otherReader, vault, () => {}, sf.impl);
    expect(await revoker.revoke(tenantId, row.id)).toBe('unrevokable');
    expect(sf.calls).toHaveLength(0);
    expect(await exists('vault_secrets', row.secretId)).toBe(false);
    const [event] = await events(label);
    expect(event).toMatchObject({ action: 'org_connection.revoke_failed' });
    expect(String(event?.metadata.fix)).toContain('Connected Apps OAuth Usage');
  });

  it('the sweep queues a check for every org with a token and every pending revocation', async () => {
    const row = await pending();
    const conn = await db.withTenant(tenantId, async (tx) => {
      const secretId = await vault.store(tx, tenantId, {
        purpose: 'salesforce.refresh_token',
        plaintext: 'x',
      });
      return tx.orgConnection.create({
        data: {
          tenantId,
          sfOrgId: sfId('00D'),
          sfUserId: sfId('005'),
          orgType: 'production',
          loginUrl: 'https://login.salesforce.com',
          instanceUrl: 'https://acme.my.salesforce.com',
          refreshTokenSecretId: secretId,
        },
      });
    });
    const disconnected = await db.withTenant(tenantId, (tx) =>
      tx.orgConnection.create({
        data: {
          tenantId,
          sfOrgId: sfId('00D'),
          sfUserId: sfId('005'),
          orgType: 'sandbox',
          loginUrl: 'https://test.salesforce.com',
          instanceUrl: 'https://acme--uat.sandbox.my.salesforce.com',
          status: 'disconnected',
        },
      }),
    );
    const added: { name: string; data: Record<string, unknown>; jobId: string | undefined }[] = [];
    const queue: JobAdder = {
      add: async (name, data, opts) => {
        added.push({ name, data: data as Record<string, unknown>, jobId: opts.jobId });
      },
    };
    await new OrgHealthSweep(db, queue).run();
    expect(added).toContainEqual({
      name: 'check',
      data: { tenantId, orgConnectionId: conn.id, requestedBy: null },
      jobId: `check-${conn.id}`,
    });
    expect(added).toContainEqual({
      name: 'revoke',
      data: { tenantId, revocationId: row.id },
      jobId: `revoke-${row.id}`,
    });
    expect(added.some((job) => job.data.orgConnectionId === disconnected.id)).toBe(false);
  });
});
