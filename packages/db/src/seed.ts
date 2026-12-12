import pg from 'pg';
import { hashPassword } from './password.js';

/**
 * Demo data for local development and staging: two tenants with one user per role, so tenant
 * isolation and every role can be tried by hand. Fixed IDs keep it idempotent and easy to reference.
 */
export const SEED = {
  tenants: [
    { id: '01970000-0000-7000-8000-00000000a000', slug: 'acme', name: 'Acme Corp' },
    { id: '01970000-0000-7000-8000-00000000b000', slug: 'globex', name: 'Globex' },
  ],
  users: [
    ['01970000-0000-7000-8000-00000000a001', 'acme', 'admin@acme.test', 'Ada Admin', 'admin'],
    [
      '01970000-0000-7000-8000-00000000a002',
      'acme',
      'rm@acme.test',
      'Rita Release',
      'release_manager',
    ],
    ['01970000-0000-7000-8000-00000000a003', 'acme', 'dev@acme.test', 'Dev Developer', 'developer'],
    ['01970000-0000-7000-8000-00000000a004', 'acme', 'viewer@acme.test', 'Vic Viewer', 'viewer'],
    ['01970000-0000-7000-8000-00000000b001', 'globex', 'admin@globex.test', 'Gus Admin', 'admin'],
    [
      '01970000-0000-7000-8000-00000000b002',
      'globex',
      'rm@globex.test',
      'Gail Release',
      'release_manager',
    ],
    [
      '01970000-0000-7000-8000-00000000b003',
      'globex',
      'dev@globex.test',
      'Gil Developer',
      'developer',
    ],
    [
      '01970000-0000-7000-8000-00000000b004',
      'globex',
      'viewer@globex.test',
      'Gwen Viewer',
      'viewer',
    ],
  ],
} as const;

/**
 * Runs as the schema owner (tenants can only be created on a privileged path).
 * With `userPassword`, demo users who have no password yet get it, so email sign-in works
 * (each user enrols an authenticator app on first sign-in). Existing passwords are kept.
 */
export async function seed(ownerUrl: string, userPassword?: string): Promise<void> {
  const passwordHash = userPassword ? await hashPassword(userPassword) : null;
  const client = new pg.Client({ connectionString: ownerUrl });
  await client.connect();
  try {
    await client.query('BEGIN');
    for (const t of SEED.tenants) {
      await client.query(
        `INSERT INTO tenants (id, slug, name, updated_at) VALUES ($1, $2, $3, now())
         ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name, updated_at = now()`,
        [t.id, t.slug, t.name],
      );
    }
    for (const [id, slug, email, name, role] of SEED.users) {
      const tenant = SEED.tenants.find((t) => t.slug === slug);
      await client.query(
        `INSERT INTO users (id, tenant_id, email, name, role, status, password_hash, updated_at)
         VALUES ($1, $2, $3, $4, $5, 'active', $6, now())
         ON CONFLICT (id) DO UPDATE
           SET name = EXCLUDED.name, role = EXCLUDED.role, status = 'active',
               password_hash = COALESCE(users.password_hash, EXCLUDED.password_hash),
               updated_at = now()`,
        [id, tenant?.id, email, name, role, passwordHash],
      );
    }
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    await client.end();
  }
}
