import { randomBytes, randomUUID } from 'node:crypto';
import { Database, SYSTEM_ACTOR } from '@sfdh/db';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { VaultError } from './errors.js';
import { LocalKeyProvider } from './providers/local.js';
import type { KeyProvider } from './providers/types.js';
import { redact, REDACTED } from './redact.js';
import { SecretReader } from './reveal.js';
import { TokenVault } from './vault.js';

const appUrl = process.env.DATABASE_URL;
const ownerUrl = process.env.MIGRATE_DATABASE_URL;
if (process.env.CI && (!appUrl || !ownerUrl)) {
  throw new Error('CI must run the database tests: set DATABASE_URL and MIGRATE_DATABASE_URL.');
}

const REFRESH_TOKEN = '5Aep861TSESvWeug_xvFHRBTTbf_YrTWgEyjBJo7Xi8WOVl1kQZbXxk3oYwN2dPp.Hq0z';

/** A LocalKeyProvider that records the data keys it hands out, to check they are zeroed. */
class SpyProvider extends LocalKeyProvider {
  readonly handedOut: Buffer[] = [];
  override async unwrapDataKey(keyRef: string, tenantId: string, wrapped: string): Promise<Buffer> {
    const key = await super.unwrapDataKey(keyRef, tenantId, wrapped);
    this.handedOut.push(key);
    return key;
  }
}

// Needs a migrated database and the app role (pnpm db:setup). CI provides both.
describe.skipIf(!appUrl || !ownerUrl)('token vault', () => {
  const tenantA = randomUUID();
  const tenantB = randomUUID();
  const tenants = [tenantA, tenantB];
  const provider = new SpyProvider(randomBytes(32));
  const vault = new TokenVault(provider);
  let owner: pg.Client;
  let db: Database;
  let reader: SecretReader;

  const store = (
    tenantId: string,
    plaintext = REFRESH_TOKEN,
    purpose = 'salesforce.refresh_token',
  ) => db.withTenant(tenantId, (tx) => vault.store(tx, tenantId, { purpose, plaintext }));
  const reveal = (tenantId: string, secretId: string) =>
    reader.withSecret(tenantId, secretId, async (plaintext) => plaintext);

  beforeAll(async () => {
    owner = new pg.Client({ connectionString: ownerUrl });
    await owner.connect();
    for (const id of tenants) {
      await owner.query(
        `INSERT INTO tenants (id, slug, name, updated_at) VALUES ($1, $2, $2, now())`,
        [id, `vault-${id}`],
      );
    }
    db = new Database({ url: appUrl as string });
    reader = new SecretReader(db, provider);
  });

  afterAll(async () => {
    await db?.close();
    await owner?.query('DELETE FROM vault_secrets WHERE tenant_id = ANY($1::uuid[])', [tenants]);
    await owner?.query('DELETE FROM tenant_keys WHERE tenant_id = ANY($1::uuid[])', [tenants]);
    await owner?.query('DELETE FROM tenants WHERE id = ANY($1::uuid[])', [tenants]);
    await owner?.end();
  });

  it('stores only ciphertext: the database never holds the token', async () => {
    const id = await store(tenantA);
    const { rows } = await owner.query(
      `SELECT s.ciphertext, s.purpose, k.key_ref, k.provider FROM vault_secrets s
       JOIN tenant_keys k USING (tenant_id) WHERE s.id = $1`,
      [id],
    );
    const row = rows[0];
    expect(row.purpose).toBe('salesforce.refresh_token');
    expect(row.provider).toBe('local');
    expect(row.ciphertext).toMatch(/^vault1\.[\w-]+\.[\w-]+\.[\w-]+\.[\w-]+$/);
    const dump = JSON.stringify(rows);
    for (const encoding of ['utf8', 'base64', 'base64url', 'hex'] as const) {
      expect(dump).not.toContain(Buffer.from(REFRESH_TOKEN).toString(encoding));
    }
    expect(await reveal(tenantA, id)).toBe(REFRESH_TOKEN);
  });

  it('uses a fresh data key per secret, so equal tokens give different ciphertexts', async () => {
    const [a, b] = [await store(tenantA), await store(tenantA)];
    const { rows } = await owner.query(
      'SELECT ciphertext FROM vault_secrets WHERE id = ANY($1::uuid[])',
      [[a, b]],
    );
    expect(rows[0].ciphertext.split('.')[1]).not.toBe(rows[1].ciphertext.split('.')[1]);
    expect(rows[0].ciphertext).not.toBe(rows[1].ciphertext);
  });

  it('gives every tenant its own key', async () => {
    await store(tenantB);
    const { rows } = await owner.query(
      'SELECT key_ref FROM tenant_keys WHERE tenant_id = ANY($1::uuid[])',
      [tenants],
    );
    expect(rows).toHaveLength(2);
    expect(rows[0].key_ref).not.toBe(rows[1].key_ref);
  });

  it('decrypts in memory for one job only: no cache, data keys zeroed, redacted while in use', async () => {
    const id = await store(tenantA);
    const before = provider.handedOut.length;
    let redactedDuringJob = '';
    await reader.withSecret(tenantA, id, async (token) => {
      redactedDuringJob = redact(`calling Salesforce with ${token}`);
    });
    await reveal(tenantA, id);
    // Each job unwrapped its own data key, and both were wiped after use.
    expect(provider.handedOut.length - before).toBe(2);
    for (const key of provider.handedOut.slice(before))
      expect(key.every((b) => b === 0)).toBe(true);
    expect(redactedDuringJob).toBe(`calling Salesforce with ${REDACTED}`);
  });

  it('releases the redaction registration even when the job fails', async () => {
    const plain = 'some opaque credential value';
    const id = await store(tenantA, plain, 'git.access_token');
    await expect(
      reader.withSecret(tenantA, id, async () => {
        throw new Error('job failed');
      }),
    ).rejects.toThrow('job failed');
    expect(redact(plain)).toBe(plain);
  });

  it('cannot read another tenant’s secret', async () => {
    const id = await store(tenantA);
    await expect(reveal(tenantB, id)).rejects.toMatchObject({ code: 'secret_not_found' });
  });

  it('refuses a ciphertext moved to another row, tenant or purpose', async () => {
    const victim = await store(tenantA);
    const otherRow = await store(tenantA, 'another token value', 'git.access_token');
    const otherTenant = await store(tenantB, 'tenant b token value');
    const { rows } = await owner.query('SELECT ciphertext FROM vault_secrets WHERE id = $1', [
      victim,
    ]);
    await owner.query('UPDATE vault_secrets SET ciphertext = $1 WHERE id = ANY($2::uuid[])', [
      rows[0].ciphertext,
      [otherRow, otherTenant],
    ]);
    await expect(reveal(tenantA, otherRow)).rejects.toMatchObject({ code: 'secret_unreadable' });
    await expect(reveal(tenantB, otherTenant)).rejects.toMatchObject({ code: 'secret_unreadable' });
  });

  it('seals files with the tenant key, bound to their storage key and tenant', async () => {
    const zip = Buffer.from('PK\u0003\u0004 retrieved metadata <ApexClass/>');
    const key = `tenants/${tenantA}/retrievals/r1/batch-0.zip.enc`;
    const sealed = await db.withTenant(tenantA, (tx) => vault.sealObject(tx, tenantA, key, zip));
    expect(sealed.includes(Buffer.from('retrieved metadata'))).toBe(false);
    expect((await reader.openObject(tenantA, key, sealed)).equals(zip)).toBe(true);
    // Moved to another key or tenant, or tampered with: unreadable.
    await expect(reader.openObject(tenantA, `${key}x`, sealed)).rejects.toMatchObject({
      code: 'object_unreadable',
    });
    await db.withTenant(tenantB, (tx) => vault.sealObject(tx, tenantB, 'b', Buffer.from('b')));
    await expect(reader.openObject(tenantB, key, sealed)).rejects.toMatchObject({
      code: 'object_unreadable',
    });
    const tampered = Buffer.from(sealed);
    tampered[tampered.length - 1] = (tampered.at(-1) ?? 0) ^ 1;
    await expect(reader.openObject(tenantA, key, tampered)).rejects.toMatchObject({
      code: 'object_unreadable',
    });
    await expect(reader.openObject(tenantA, key, Buffer.from('junk'))).rejects.toMatchObject({
      code: 'object_unreadable',
    });
  });

  it('rotates a secret with a new data key', async () => {
    const id = await store(tenantA);
    const { rows: before } = await owner.query(
      'SELECT ciphertext FROM vault_secrets WHERE id = $1',
      [id],
    );
    await db.withTenant(tenantA, (tx) => vault.replace(tx, tenantA, id, 'rotated token value'));
    const { rows: after } = await owner.query(
      'SELECT ciphertext FROM vault_secrets WHERE id = $1',
      [id],
    );
    expect(after[0].ciphertext.split('.')[1]).not.toBe(before[0].ciphertext.split('.')[1]);
    expect(await reveal(tenantA, id)).toBe('rotated token value');
  });

  it('deletes a secret', async () => {
    const id = await store(tenantA);
    expect(await db.withTenant(tenantA, (tx) => vault.delete(tx, tenantA, id))).toBe(true);
    await expect(reveal(tenantA, id)).rejects.toBeInstanceOf(VaultError);
  });

  it('rejects a purpose that is not a dotted identifier', async () => {
    await expect(store(tenantA, 'x'.repeat(10), 'Bad Purpose')).rejects.toThrow(/purpose/);
  });

  it('creates one key when two first stores race', async () => {
    const tenant = randomUUID();
    tenants.push(tenant);
    await owner.query(
      `INSERT INTO tenants (id, slug, name, updated_at) VALUES ($1, $2, $2, now())`,
      [tenant, `vault-${tenant}`],
    );
    // Hold both first stores at key creation until each has seen "no key yet", so they truly race.
    let arrived = 0;
    let release: () => void = () => undefined;
    const bothArrived = new Promise<void>((resolve) => (release = resolve));
    const create = provider.createTenantKey.bind(provider);
    const gate = vi.spyOn(provider, 'createTenantKey').mockImplementation(async (id) => {
      if (++arrived === 2) release();
      await bothArrived;
      return create(id);
    });
    const destroy = vi.spyOn(provider, 'destroyTenantKey');
    const ids = await Promise.all([
      store(tenant, 'first token value'),
      store(tenant, 'second token value'),
    ]);
    gate.mockRestore();
    expect(arrived).toBe(2);
    const { rows } = await owner.query(
      'SELECT count(*)::int AS n FROM tenant_keys WHERE tenant_id = $1',
      [tenant],
    );
    expect(rows[0].n).toBe(1);
    expect(destroy).toHaveBeenCalledTimes(1);
    destroy.mockRestore();
    expect(await reveal(tenant, ids[0])).toBe('first token value');
    expect(await reveal(tenant, ids[1])).toBe('second token value');
  });

  it('refuses keys held by a different provider', async () => {
    const id = await store(tenantA);
    const other: KeyProvider = Object.assign(new LocalKeyProvider(randomBytes(32)), {
      name: 'aws_kms' as const,
    });
    await expect(
      new SecretReader(db, other).withSecret(tenantA, id, async () => 1),
    ).rejects.toMatchObject({
      code: 'key_provider_mismatch',
    });
  });

  it('makes every token of a tenant unreadable once its key is destroyed', async () => {
    const tenant = randomUUID();
    tenants.push(tenant);
    await owner.query(
      `INSERT INTO tenants (id, slug, name, updated_at) VALUES ($1, $2, $2, now())`,
      [tenant, `vault-${tenant}`],
    );
    const ids = [await store(tenant), await store(tenant, 'git token value', 'git.access_token')];
    const { rows: keyBefore } = await owner.query(
      'SELECT key_ref FROM tenant_keys WHERE tenant_id = $1',
      [tenant],
    );

    const destroyed = await db.withTenant(tenant, (tx) =>
      vault.destroyTenantKey(tx, tenant, SYSTEM_ACTOR),
    );
    expect(destroyed).toBe(true);

    for (const id of ids) {
      await expect(reveal(tenant, id)).rejects.toMatchObject({ code: 'tenant_key_destroyed' });
    }
    // No new secrets either: the tenant needs a new key first.
    await expect(store(tenant)).rejects.toMatchObject({ code: 'tenant_key_destroyed' });

    const { rows: key } = await owner.query(
      'SELECT key_ref, destroyed_at FROM tenant_keys WHERE tenant_id = $1',
      [tenant],
    );
    expect(key[0].key_ref).toBeNull();
    expect(key[0].destroyed_at).toBeInstanceOf(Date);

    // Even restoring the row from before (say, from a backup) would need the old wrapped key;
    // without it the ciphertexts are noise. With it, under a different master key, still nothing.
    const stranger = new SecretReader(db, new LocalKeyProvider(randomBytes(32)));
    await owner.query(
      'UPDATE tenant_keys SET key_ref = $1, destroyed_at = NULL WHERE tenant_id = $2',
      [keyBefore[0].key_ref, tenant],
    );
    await expect(
      stranger.withSecret(tenant, ids[0] as string, async () => 1),
    ).rejects.toMatchObject({
      code: 'secret_unreadable',
    });

    const { rows: audit } = await owner.query(
      `SELECT action, target_type, metadata FROM audit_events WHERE tenant_id = $1`,
      [tenant],
    );
    expect(audit).toEqual([
      {
        action: 'vault.tenant_key.destroyed',
        target_type: 'tenant_key',
        metadata: { provider: 'local', unreadableItems: 2 },
      },
    ]);
  });

  it('gives the app role no way to delete a tenant key or change a secret’s owner', async () => {
    const app = new pg.Client({ connectionString: appUrl });
    await app.connect();
    try {
      await app.query('BEGIN');
      await app.query(`SELECT set_config('app.tenant_id', $1, true)`, [tenantA]);
      await expect(app.query('DELETE FROM tenant_keys')).rejects.toThrow(/permission denied/);
      await app.query('ROLLBACK');
      await app.query('BEGIN');
      await app.query(`SELECT set_config('app.tenant_id', $1, true)`, [tenantA]);
      await expect(app.query(`UPDATE vault_secrets SET purpose = 'x'`)).rejects.toThrow(
        /permission denied/,
      );
      await app.query('ROLLBACK');
    } finally {
      await app.end();
    }
  });
});
