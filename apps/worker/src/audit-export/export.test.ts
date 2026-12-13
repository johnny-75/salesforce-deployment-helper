import { randomUUID } from 'node:crypto';
import { DeleteObjectCommand, ListObjectVersionsCommand, S3Client } from '@aws-sdk/client-s3';
import { Database, recordAuditEvent } from '@sfdh/db';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { GENESIS_HASH, sha256Hex } from './chain.js';
import { AuditExporter, exportKeys, utcDay } from './export.js';
import { type AuditStore, S3AuditStore } from './store.js';

/** In-memory stand-in for the locked bucket: refuses to overwrite with different bytes. */
class MemoryStore implements AuditStore {
  readonly objects = new Map<string, Buffer>();
  ready = true;

  async assertReady(): Promise<void> {
    if (!this.ready) throw new Error('bucket has no Object Lock');
  }

  async putLocked(key: string, body: Buffer, _type: string, sha256: string): Promise<void> {
    expect(sha256Hex(body)).toBe(sha256);
    this.objects.set(key, body);
  }

  async get(key: string): Promise<Buffer> {
    const body = this.objects.get(key);
    if (!body) throw new Error(`no object ${key}`);
    return body;
  }
}

const appUrl = process.env.DATABASE_URL;
const ownerUrl = process.env.MIGRATE_DATABASE_URL;
if (process.env.CI && (!appUrl || !ownerUrl)) {
  throw new Error('CI must run the database tests: set DATABASE_URL and MIGRATE_DATABASE_URL.');
}

const DAY_MS = 86_400_000;

// Needs a migrated database and the app role (pnpm db:setup). CI provides both.
describe.skipIf(!appUrl || !ownerUrl)('daily audit export', () => {
  const tenantId = randomUUID();
  const today = utcDay(new Date());
  let owner: pg.Client;
  let db: Database;
  const store = new MemoryStore();
  let exporter: AuditExporter;
  const only = { tenantIds: [tenantId] };
  const at = (days: number) => new Date(Date.now() + days * DAY_MS);

  beforeAll(async () => {
    owner = new pg.Client({ connectionString: ownerUrl });
    await owner.connect();
    await owner.query(
      `INSERT INTO tenants (id, slug, name, updated_at) VALUES ($1::uuid, $1::text, $1::text, now())`,
      [tenantId],
    );
    db = new Database({ url: appUrl as string });
    exporter = new AuditExporter(db, store);
    for (const label of ['a@x.test', 'b@x.test', 'c@x.test']) {
      await db.withTenant(tenantId, (tx) =>
        recordAuditEvent(tx, {
          tenantId,
          action: 'user.invited',
          actor: { type: 'user', id: randomUUID(), email: 'admin@x.test' },
          target: { type: 'user', id: randomUUID(), label },
          after: { role: 'viewer' },
        }),
      );
    }
  });

  afterAll(async () => {
    await db?.close();
    // Export records and events are append-only and stay; the tenant row can go.
    await owner?.query('DELETE FROM tenants WHERE id = $1', [tenantId]);
    await owner?.end();
  });

  it('does not export a day that has not finished', async () => {
    expect(await exporter.run(new Date(), only)).toEqual([]);
  });

  it('exports a finished day as NDJSON, starting the chain', async () => {
    const [day] = await exporter.run(at(1), only);
    expect(day).toMatchObject({ tenantId, day: today, eventCount: 3 });

    const { objectKey, manifestKey } = exportKeys(tenantId, today);
    const file = await store.get(objectKey);
    const lines = file
      .toString('utf8')
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l) as object);
    expect(lines.map((l) => (l as { targetLabel: string }).targetLabel)).toEqual([
      'a@x.test',
      'b@x.test',
      'c@x.test',
    ]);
    expect(sha256Hex(file)).toBe(day?.sha256);

    const manifest = JSON.parse((await store.get(manifestKey)).toString('utf8')) as Record<
      string,
      unknown
    >;
    expect(manifest).toMatchObject({
      version: 1,
      tenantId,
      day: today,
      eventCount: 3,
      sha256: day?.sha256,
      prevChainHash: GENESIS_HASH,
      chainHash: day?.chainHash,
    });

    const rows = await db.withTenant(tenantId, (tx) => tx.auditExport.findMany());
    expect(rows).toEqual([
      expect.objectContaining({
        eventCount: 3,
        prevChainHash: GENESIS_HASH,
        chainHash: day?.chainHash,
      }),
    ]);
  });

  it('skips days already exported, and links each new day to the one before', async () => {
    expect(await exporter.run(at(1), only)).toEqual([]);
    const next = await exporter.run(at(3), only);
    expect(next.map((d) => d.eventCount)).toEqual([0, 0]);
    const rows = await db.withTenant(tenantId, (tx) =>
      tx.auditExport.findMany({ orderBy: { day: 'asc' } }),
    );
    expect(rows).toHaveLength(3);
    expect(rows[1]?.prevChainHash).toBe(rows[0]?.chainHash);
    expect(rows[2]?.prevChainHash).toBe(rows[1]?.chainHash);
  });

  it('verifies the stored files against the chain, and spots a changed file', async () => {
    expect(await exporter.verify(tenantId)).toEqual({ days: 3, problems: [] });
    const { objectKey } = exportKeys(tenantId, today);
    const original = await store.get(objectKey);
    store.objects.set(objectKey, Buffer.from('{"forged":true}\n'));
    const { problems } = await exporter.verify(tenantId);
    expect(problems).toEqual([expect.objectContaining({ day: today, problem: 'file_changed' })]);
    store.objects.set(objectKey, original);
  });

  it('refuses to run when the bucket has no Object Lock', async () => {
    store.ready = false;
    await expect(exporter.run(at(10), only)).rejects.toThrow(/Object Lock/);
    store.ready = true;
    const rows = await db.withTenant(tenantId, (tx) => tx.auditExport.count());
    expect(rows).toBe(3);
  });
});

const s3Ready = !!process.env.S3_ENDPOINT && !!process.env.S3_ACCESS_KEY_ID;

// Runs against local SeaweedFS (docker compose up). Skipped where no S3 endpoint is configured.
describe.skipIf(!s3Ready)('S3 audit store with Object Lock', () => {
  // One fixed bucket: in SeaweedFS every bucket takes its own volumes, and locked test objects
  // cannot be cleaned up, so a new bucket per run would use up the server's volumes.
  const bucket = 'sfdh-audit-test';
  const key = `audit-log/${randomUUID()}/2026/12/2026-12-12.ndjson`;
  const options = {
    bucket,
    retentionDays: 1,
    lockMode: 'GOVERNANCE' as const,
    endpoint: process.env.S3_ENDPOINT,
    accessKeyId: process.env.S3_ACCESS_KEY_ID,
    secretAccessKey: process.env.S3_SECRET_ACCESS_KEY,
  };
  const store = new S3AuditStore(options);

  it('creates a bucket with Object Lock and writes a locked object', async () => {
    expect(['created', 'exists']).toContain(await store.createBucket());
    await store.assertReady();
    const body = Buffer.from('{"id":"1"}\n');
    await store.putLocked(key, body, 'application/x-ndjson', sha256Hex(body));
    expect((await store.get(key)).equals(body)).toBe(true);
  });

  it('refuses to delete a locked version', async () => {
    const s3 = new S3Client({
      region: 'us-east-1',
      endpoint: options.endpoint as string,
      forcePathStyle: true,
      credentials: {
        accessKeyId: options.accessKeyId as string,
        secretAccessKey: options.secretAccessKey as string,
      },
    });
    const versions = await s3.send(new ListObjectVersionsCommand({ Bucket: bucket, Prefix: key }));
    const version = versions.Versions?.[0];
    expect(version?.VersionId).toBeTruthy();
    await expect(
      s3.send(
        new DeleteObjectCommand({
          Bucket: bucket,
          Key: version?.Key,
          VersionId: version?.VersionId,
        }),
      ),
    ).rejects.toThrow();
    s3.destroy();
  });

  it('refuses an upload whose bytes do not match the checksum', async () => {
    await expect(
      store.putLocked('audit-log/t/bad.ndjson', Buffer.from('a'), 'text/plain', sha256Hex('b')),
    ).rejects.toThrow();
  });
});
