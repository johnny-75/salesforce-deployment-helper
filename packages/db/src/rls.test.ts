import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Database } from './index.js';

const appUrl = process.env.DATABASE_URL;
const ownerUrl = process.env.MIGRATE_DATABASE_URL;
if (process.env.CI && (!appUrl || !ownerUrl)) {
  throw new Error('CI must run the database tests: set DATABASE_URL and MIGRATE_DATABASE_URL.');
}

// Needs a migrated database and the app role (pnpm db:setup). CI provides both.
describe.skipIf(!appUrl || !ownerUrl)('row-level security', () => {
  const tenantA = randomUUID();
  const tenantB = randomUUID();
  const userA = randomUUID();
  const userB = randomUUID();
  let owner: pg.Client;
  let db: Database;

  beforeAll(async () => {
    owner = new pg.Client({ connectionString: ownerUrl });
    await owner.connect();
    for (const [id, slug] of [
      [tenantA, `rls-a-${tenantA}`],
      [tenantB, `rls-b-${tenantB}`],
    ]) {
      await owner.query(
        `INSERT INTO tenants (id, slug, name, updated_at) VALUES ($1, $2, $2, now())`,
        [id, slug],
      );
    }
    await owner.query(
      `INSERT INTO users (id, tenant_id, email, role, status, updated_at) VALUES
       ($1, $2, 'a@rls.test', 'admin', 'active', now()), ($3, $4, 'b@rls.test', 'admin', 'active', now())`,
      [userA, tenantA, userB, tenantB],
    );
    db = new Database({ url: appUrl as string });
  });

  afterAll(async () => {
    await db?.close();
    await owner?.query('DELETE FROM users WHERE tenant_id IN ($1, $2)', [tenantA, tenantB]);
    await owner?.query('DELETE FROM tenants WHERE id IN ($1, $2)', [tenantA, tenantB]);
    await owner?.end();
  });

  it('connects as a role that is not the owner and cannot bypass RLS', async () => {
    const app = new pg.Client({ connectionString: appUrl });
    await app.connect();
    try {
      const { rows } = await app.query<{ rolsuper: boolean; rolbypassrls: boolean }>(
        'SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user',
      );
      expect(rows[0]).toEqual({ rolsuper: false, rolbypassrls: false });
    } finally {
      await app.end();
    }
  });

  it('shows only the scoped tenant’s rows', async () => {
    const users = await db.withTenant(tenantA, (tx) => tx.user.findMany());
    expect(users.map((u) => u.id)).toEqual([userA]);
    const tenants = await db.withTenant(tenantA, (tx) => tx.tenant.findMany());
    expect(tenants.map((t) => t.id)).toEqual([tenantA]);
  });

  it('cannot read another tenant’s row even by primary key', async () => {
    const found = await db.withTenant(tenantA, (tx) =>
      tx.user.findUnique({ where: { id: userB } }),
    );
    expect(found).toBeNull();
  });

  it('cannot update another tenant’s rows', async () => {
    const result = await db.withTenant(tenantA, (tx) =>
      tx.user.updateMany({ where: { id: userB }, data: { role: 'viewer' } }),
    );
    expect(result.count).toBe(0);
    const { rows } = await owner.query('SELECT role FROM users WHERE id = $1', [userB]);
    expect(rows[0].role).toBe('admin');
  });

  it('cannot insert a row into another tenant', async () => {
    await expect(
      db.withTenant(tenantA, (tx) =>
        tx.user.create({ data: { tenantId: tenantB, email: 'x@rls.test', role: 'admin' } }),
      ),
    ).rejects.toThrow(/row-level security/i);
  });

  it('cannot move a row to another tenant', async () => {
    await expect(
      db.withTenant(tenantA, (tx) =>
        tx.user.update({ where: { id: userA }, data: { tenantId: tenantB } }),
      ),
    ).rejects.toThrow();
  });

  it('can delete only invitations that were never accepted, and only in its own tenant', async () => {
    const invitedA = randomUUID();
    const invitedB = randomUUID();
    await owner.query(
      `INSERT INTO users (id, tenant_id, email, role, status, updated_at) VALUES
       ($1, $2, 'invited-a@rls.test', 'viewer', 'invited', now()),
       ($3, $4, 'invited-b@rls.test', 'viewer', 'invited', now())`,
      [invitedA, tenantA, invitedB, tenantB],
    );
    // Active (and disabled) users are never removed, even by a matching tenant.
    const active = await db.withTenant(tenantA, (tx) =>
      tx.user.deleteMany({ where: { id: userA } }),
    );
    expect(active.count).toBe(0);
    const otherTenant = await db.withTenant(tenantA, (tx) =>
      tx.user.deleteMany({ where: { id: invitedB } }),
    );
    expect(otherTenant.count).toBe(0);
    const invited = await db.withTenant(tenantA, (tx) =>
      tx.user.deleteMany({ where: { id: invitedA } }),
    );
    expect(invited.count).toBe(1);

    const { rows } = await owner.query('SELECT id FROM users WHERE id = ANY($1::uuid[])', [
      [userA, invitedA, invitedB],
    ]);
    expect(rows.map((r) => r.id).sort()).toEqual([userA, invitedB].sort());
  });

  it('sees nothing when no tenant is set', async () => {
    const app = new pg.Client({ connectionString: appUrl });
    await app.connect();
    try {
      const { rowCount } = await app.query('SELECT 1 FROM users');
      expect(rowCount).toBe(0);
    } finally {
      await app.end();
    }
  });

  it('rejects a tenant id that is not a UUID', async () => {
    await expect(db.withTenant("x' OR 1=1 --", async () => 1)).rejects.toThrow(/UUID/);
  });

  it('finds users across tenants only through the auth lookups', async () => {
    expect(await db.findAuthUserById(userB)).toMatchObject({ tenantId: tenantB, role: 'admin' });
    expect(await db.findAuthUsersByEmail('A@RLS.TEST')).toEqual([
      expect.objectContaining({ id: userA, tenantId: tenantA }),
    ]);
  });

  it('cannot create an operator or a tenant directly', async () => {
    const app = new pg.Client({ connectionString: appUrl });
    await app.connect();
    try {
      await expect(
        app.query(
          `INSERT INTO operators (id, email, updated_at) VALUES ($1, 'x@ops.test', now())`,
          [randomUUID()],
        ),
      ).rejects.toThrow(/permission denied/);
      await expect(
        app.query(
          `INSERT INTO tenants (id, name, slug, updated_at) VALUES ($1, 'x', 'x-rls', now())`,
          [randomUUID()],
        ),
      ).rejects.toThrow(/permission denied/);
    } finally {
      await app.end();
    }
  });

  it('creates a workspace only through operator_create_tenant, scoped to the new tenant', async () => {
    const app = new pg.Client({ connectionString: appUrl });
    await app.connect();
    const scoped = randomUUID();
    const other = randomUUID();
    try {
      // Not scoped to the ID it creates: refused.
      await app.query('BEGIN');
      await app.query(`SELECT set_config('app.tenant_id', $1, true)`, [scoped]);
      await expect(
        app.query('SELECT operator_create_tenant($1, $2, $3)', [
          other,
          'Other',
          `rls-o-${other}`.slice(0, 40),
        ]),
      ).rejects.toThrow(/scoped to the new tenant/);
      await app.query('ROLLBACK');

      await app.query('BEGIN');
      await app.query(`SELECT set_config('app.tenant_id', $1, true)`, [scoped]);
      await expect(
        app.query('SELECT operator_create_tenant($1, $2, $3)', [scoped, 'Bad', 'Bad Slug']),
      ).rejects.toThrow(/invalid slug/);
      await app.query('ROLLBACK');

      const created = await db.createTenant(
        { name: 'Made by an operator', slug: `rls-new-${scoped.slice(0, 8)}` },
        async (tx, tenantId) => {
          const tenants = await tx.tenant.findMany();
          return { tenantId, tenants };
        },
      );
      expect(created.tenants.map((t) => t.id)).toEqual([created.tenantId]);
      const listed = await db.listTenantsForOperators();
      expect(listed.find((t) => t.id === created.tenantId)).toMatchObject({
        userCount: 0,
        firstAdmin: null,
      });
      await owner.query('DELETE FROM tenants WHERE id = $1', [created.tenantId]);
    } finally {
      await app.end();
    }
  });

  it('has RLS enabled and a policy on every table with a tenant_id column', async () => {
    const { rows } = await owner.query<{ table: string; rls: boolean; policies: number }>(`
      SELECT c.relname AS table, c.relrowsecurity AS rls,
             (SELECT count(*)::int FROM pg_policy p WHERE p.polrelid = c.oid) AS policies
      FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace AND n.nspname = 'public'
      WHERE c.relkind = 'r'
        AND (c.relname = 'tenants' OR EXISTS (
          SELECT 1 FROM pg_attribute a WHERE a.attrelid = c.oid AND a.attname = 'tenant_id'))`);
    expect(rows.length).toBeGreaterThanOrEqual(2);
    const unprotected = rows.filter((r) => !r.rls || r.policies === 0).map((r) => r.table);
    expect(unprotected).toEqual([]);
  });
});
