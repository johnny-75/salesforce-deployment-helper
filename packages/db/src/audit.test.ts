import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { auditDiff, recordAuditEvent, redactAuditValue } from './audit.js';
import { Database } from './index.js';

describe('redactAuditValue', () => {
  it('drops secret-looking keys at any depth and keeps the rest', () => {
    expect(
      redactAuditValue({
        name: 'Okta',
        clientSecret: 'x',
        oidc: { issuer: 'https://idp', client_secret: 'y' },
        passwordHash: 'z',
        list: [{ token: 't', ok: 1 }],
        when: new Date('2026-01-01T00:00:00Z'),
        skipped: undefined,
      }),
    ).toEqual({
      name: 'Okta',
      oidc: { issuer: 'https://idp' },
      list: [{ ok: 1 }],
      when: '2026-01-01T00:00:00.000Z',
    });
  });
});

describe('auditDiff', () => {
  it('returns only the fields that changed', () => {
    expect(auditDiff({ role: 'viewer', name: 'A' }, { role: 'admin', name: 'A' })).toEqual({
      before: { role: 'viewer' },
      after: { role: 'admin' },
    });
  });

  it('returns null when nothing changed', () => {
    expect(auditDiff({ domains: ['a.com'] }, { domains: ['a.com'] })).toBeNull();
  });
});

const appUrl = process.env.DATABASE_URL;
const ownerUrl = process.env.MIGRATE_DATABASE_URL;

// Needs a migrated database and the app role (pnpm db:setup). CI provides both.
describe.skipIf(!appUrl || !ownerUrl)('audit log storage', () => {
  const tenantA = randomUUID();
  const tenantB = randomUUID();
  let owner: pg.Client;
  let db: Database;

  beforeAll(async () => {
    owner = new pg.Client({ connectionString: ownerUrl });
    await owner.connect();
    for (const id of [tenantA, tenantB]) {
      await owner.query(
        `INSERT INTO tenants (id, slug, name, updated_at) VALUES ($1::uuid, $1::text, $1::text, now())`,
        [id],
      );
    }
    db = new Database({ url: appUrl as string });
  });

  afterAll(async () => {
    await db?.close();
    // Audit rows stay: nothing can delete them. They are invisible to every other tenant.
    await owner?.query('DELETE FROM tenants WHERE id IN ($1, $2)', [tenantA, tenantB]);
    await owner?.end();
  });

  const write = (tenantId: string, label = 'x') =>
    db.withTenant(tenantId, (tx) =>
      recordAuditEvent(tx, {
        tenantId,
        action: 'user.role.changed',
        actor: { type: 'user', id: randomUUID(), email: 'a@audit.test' },
        target: { type: 'user', id: randomUUID(), label },
        before: { role: 'viewer' },
        after: { role: 'admin', password: 'never stored' },
        request: { ip: '203.0.113.9', userAgent: 'vitest', requestId: 'req-test' },
      }),
    );

  it('writes an event with a database timestamp and without secrets', async () => {
    await write(tenantA, 'first');
    const [event] = await db.withTenant(tenantA, (tx) =>
      tx.auditEvent.findMany({ where: { targetLabel: 'first' } }),
    );
    expect(event).toMatchObject({
      tenantId: tenantA,
      action: 'user.role.changed',
      actorType: 'user',
      targetLabel: 'first',
      after: { role: 'admin' },
      ip: '203.0.113.9',
      requestId: 'req-test',
    });
    expect(Math.abs((event?.occurredAt.getTime() ?? 0) - Date.now())).toBeLessThan(60_000);
  });

  it('shows each tenant only its own events', async () => {
    await write(tenantB);
    const seen = await db.withTenant(tenantB, (tx) => tx.auditEvent.findMany());
    expect(seen.every((e) => e.tenantId === tenantB)).toBe(true);
    expect(seen).toHaveLength(1);
  });

  it('cannot write an event into another tenant', async () => {
    await expect(
      db.withTenant(tenantA, (tx) =>
        recordAuditEvent(tx, {
          tenantId: tenantB,
          action: 'auth.logout',
          actor: { type: 'system', id: null, email: null },
        }),
      ),
    ).rejects.toThrow(/row-level security/i);
  });

  it('gives the app role no UPDATE or DELETE rights on the audit tables', async () => {
    const { rows } = await owner.query<{ table: string; privilege: string }>(`
      SELECT table_name AS table, privilege_type AS privilege
      FROM information_schema.role_table_grants
      WHERE grantee = 'sfdh_app' AND table_name IN ('audit_events', 'audit_exports')
      ORDER BY 1, 2`);
    expect(rows).toEqual([
      { table: 'audit_events', privilege: 'INSERT' },
      { table: 'audit_events', privilege: 'SELECT' },
      { table: 'audit_exports', privilege: 'INSERT' },
      { table: 'audit_exports', privilege: 'SELECT' },
    ]);
  });

  it('refuses updates and deletes from the app role', async () => {
    await expect(
      db.withTenant(tenantA, (tx) => tx.auditEvent.updateMany({ data: { action: 'auth.logout' } })),
    ).rejects.toThrow(/permission denied/i);
    await expect(db.withTenant(tenantA, (tx) => tx.auditEvent.deleteMany())).rejects.toThrow(
      /permission denied/i,
    );
  });

  it('stamps the database time even when a caller tries to back-date an event', async () => {
    const event = await db.withTenant(tenantA, (tx) =>
      tx.auditEvent.create({
        data: {
          tenantId: tenantA,
          action: 'auth.logout',
          actorType: 'system',
          occurredAt: new Date('2020-01-01T00:00:00Z'),
        },
      }),
    );
    expect(event.occurredAt.getUTCFullYear()).toBeGreaterThanOrEqual(2026);
  });

  it('refuses updates, deletes and truncation even from the schema owner', async () => {
    await expect(
      owner.query(`UPDATE audit_events SET action = 'x' WHERE tenant_id = $1`, [tenantA]),
    ).rejects.toThrow(/append-only/);
    await expect(
      owner.query(`DELETE FROM audit_events WHERE tenant_id = $1`, [tenantA]),
    ).rejects.toThrow(/append-only/);
    await expect(owner.query('TRUNCATE audit_events')).rejects.toThrow(/append-only/);
    await expect(owner.query('TRUNCATE audit_exports')).rejects.toThrow(/append-only/);
  });

  it('lists tenants for scheduled jobs', async () => {
    const tenants = await db.listTenantsForJobs();
    expect(tenants.map((t) => t.tenantId)).toEqual(expect.arrayContaining([tenantA, tenantB]));
  });
});
