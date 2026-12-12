import { PrismaPg } from '@prisma/adapter-pg';
import type { Role } from '@sfdh/types';
import { Prisma, PrismaClient } from './generated/prisma/client.js';

export { Prisma };
export type { Tenant, User, UserStatus } from './generated/prisma/client.js';

/** A Prisma client bound to one transaction in which `app.tenant_id` is set. */
export type TenantTx = Prisma.TransactionClient;

/** What authentication needs to know about a user before their tenant is known. */
export interface AuthUser {
  id: string;
  tenantId: string;
  email: string;
  role: Role;
  status: 'invited' | 'active' | 'disabled';
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface DatabaseOptions {
  /** Connection string for the app's non-owner role, so row-level security applies. */
  url: string;
  /** Default 10 s: a request that holds a tenant transaction longer than this is a bug. */
  transactionTimeoutMs?: number;
}

/**
 * The only way app code reaches tenant data. The raw Prisma client stays private, so every
 * query goes through {@link Database.withTenant} and is filtered by Postgres row-level security.
 */
export class Database {
  readonly #client: PrismaClient;
  readonly #timeout: number;

  constructor(options: DatabaseOptions) {
    this.#client = new PrismaClient({ adapter: new PrismaPg({ connectionString: options.url }) });
    this.#timeout = options.transactionTimeoutMs ?? 10_000;
  }

  /** Run `fn` in a transaction scoped to `tenantId`. Rows of other tenants are invisible inside it. */
  async withTenant<T>(tenantId: string, fn: (tx: TenantTx) => Promise<T>): Promise<T> {
    if (!UUID.test(tenantId)) {
      throw new Error('withTenant requires a tenant UUID');
    }
    return this.#client.$transaction(
      async (tx) => {
        // `true` = local to this transaction, so the setting never leaks to a pooled connection.
        await tx.$executeRaw`SELECT set_config('app.tenant_id', ${tenantId}, true)`;
        return fn(tx);
      },
      { timeout: this.#timeout },
    );
  }

  /** Cross-tenant lookup used only by authentication. */
  async findAuthUserById(userId: string): Promise<AuthUser | null> {
    if (!UUID.test(userId)) return null;
    const rows = await this.#client.$queryRaw<AuthUserRow[]>`
      SELECT id, tenant_id, email, role::text AS role, status::text AS status
      FROM auth_find_user_by_id(${userId}::uuid)`;
    return rows[0] ? toAuthUser(rows[0]) : null;
  }

  /** Cross-tenant lookup used only by authentication. One person can belong to several tenants. */
  async findAuthUsersByEmail(email: string): Promise<AuthUser[]> {
    const rows = await this.#client.$queryRaw<AuthUserRow[]>`
      SELECT id, tenant_id, email, role::text AS role, status::text AS status
      FROM auth_find_users_by_email(${email})`;
    return rows.map(toAuthUser);
  }

  async ping(): Promise<void> {
    await this.#client.$queryRaw`SELECT 1`;
  }

  async close(): Promise<void> {
    await this.#client.$disconnect();
  }
}

interface AuthUserRow {
  id: string;
  tenant_id: string;
  email: string;
  role: Role;
  status: AuthUser['status'];
}

function toAuthUser(row: AuthUserRow): AuthUser {
  return {
    id: row.id,
    tenantId: row.tenant_id,
    email: row.email,
    role: row.role,
    status: row.status,
  };
}
