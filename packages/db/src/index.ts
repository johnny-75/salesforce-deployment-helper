import { PrismaPg } from '@prisma/adapter-pg';
import type { Role } from '@sfdh/types';
import { Prisma, PrismaClient } from './generated/prisma/client.js';

export { Prisma };
export { hashPassword, verifyPassword } from './password.js';
export { clearMfaEnrolment } from './mfa.js';
export {
  issuePasswordReset,
  type IssuePasswordResetResult,
  MAX_PASSWORD_RESET_FAILURES,
  PASSWORD_RESET_TTL_MS,
  passwordResetPath,
  passwordResetTokenHash,
} from './password-reset.js';
export { ENFORCING_SSO_CONNECTION, ssoEnforced } from './sso-policy.js';
export {
  auditDiff,
  type AuditActor,
  type AuditEventInput,
  type AuditRequest,
  type AuditTarget,
  recordAuditEvent,
  redactAuditValue,
  SYSTEM_ACTOR,
} from './audit.js';
export type {
  AuditEvent,
  AuditExport,
  AuthFlow,
  AuthMethod,
  MfaRecoveryCode,
  Session,
  SsoConnection,
  SsoDomain,
  SsoDomainCheckResult,
  SsoDomainStatus,
  SsoProtocol,
  Tenant,
  User,
  UserStatus,
} from './generated/prisma/client.js';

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

/** A session found by its token hash, with the user it belongs to. */
export interface SessionLookup {
  sessionId: string;
  mfaPending: boolean;
  createdAt: Date;
  lastSeenAt: Date;
  expiresAt: Date;
  revokedAt: Date | null;
  user: AuthUser;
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

  /** Cross-tenant lookup used only by authentication: the session behind a cookie token hash. */
  async findSessionByTokenHash(tokenHash: string): Promise<SessionLookup | null> {
    const rows = await this.#client.$queryRaw<SessionRow[]>`
      SELECT session_id, tenant_id, user_id, mfa_pending, created_at, last_seen_at, expires_at,
             revoked_at, email, role::text AS role, status::text AS status
      FROM auth_find_session(${tokenHash})`;
    const row = rows[0];
    if (!row) return null;
    return {
      sessionId: row.session_id,
      mfaPending: row.mfa_pending,
      createdAt: row.created_at,
      lastSeenAt: row.last_seen_at,
      expiresAt: row.expires_at,
      revokedAt: row.revoked_at,
      user: toAuthUser({ ...row, id: row.user_id }),
    };
  }

  /** Cross-tenant lookup used only by sign-in: the tenant with this workspace slug. */
  async findTenantIdBySlug(slug: string): Promise<string | null> {
    const rows = await this.#client.$queryRaw<TenantIdRow[]>`
      SELECT tenant_id FROM auth_find_tenant_by_slug(${slug})`;
    return rows[0]?.tenant_id ?? null;
  }

  /** Cross-tenant lookup used only by sign-in: the SSO connection that owns an email domain. */
  async findSsoDomain(domain: string): Promise<{ tenantId: string; connectionId: string } | null> {
    const rows = await this.#client.$queryRaw<{ tenant_id: string; connection_id: string }[]>`
      SELECT tenant_id, connection_id FROM auth_find_sso_domain(${domain})`;
    const row = rows[0];
    return row ? { tenantId: row.tenant_id, connectionId: row.connection_id } : null;
  }

  /** Cross-tenant list used only by the scheduled SSO domain re-check, oldest claim first. */
  async listSsoDomainsForJobs(): Promise<SsoDomainClaim[]> {
    const rows = await this.#client.$queryRaw<SsoDomainClaimRow[]>`
      SELECT id, tenant_id, domain, status::text AS status FROM jobs_list_sso_domains()`;
    return rows.map(toClaim);
  }

  /** Cross-tenant list used only by SSO domain verification: every workspace's claim on a domain. */
  async listSsoDomainClaims(domain: string): Promise<SsoDomainClaim[]> {
    const rows = await this.#client.$queryRaw<Omit<SsoDomainClaimRow, 'domain'>[]>`
      SELECT id, tenant_id, status::text AS status FROM jobs_list_sso_domain_claims(${domain})`;
    return rows.map((row) => toClaim({ ...row, domain: domain.toLowerCase() }));
  }

  /** Cross-tenant lookup used only by SSO callbacks and metadata. */
  async findSsoConnectionTenantId(connectionId: string): Promise<string | null> {
    if (!UUID.test(connectionId)) return null;
    const rows = await this.#client.$queryRaw<TenantIdRow[]>`
      SELECT tenant_id FROM auth_find_sso_connection_tenant(${connectionId}::uuid)`;
    return rows[0]?.tenant_id ?? null;
  }

  /** Cross-tenant lookup used only by SSO callbacks: the tenant of a sign-in in progress. */
  async findAuthFlowTenantId(flowId: string): Promise<string | null> {
    if (!UUID.test(flowId)) return null;
    const rows = await this.#client.$queryRaw<TenantIdRow[]>`
      SELECT tenant_id FROM auth_find_auth_flow_tenant(${flowId}::uuid)`;
    return rows[0]?.tenant_id ?? null;
  }

  /** Cross-tenant lookup used only by invitation acceptance. */
  async findInvitationTenantId(tokenHash: string): Promise<string | null> {
    const rows = await this.#client.$queryRaw<TenantIdRow[]>`
      SELECT tenant_id FROM auth_find_invitation_tenant(${tokenHash})`;
    return rows[0]?.tenant_id ?? null;
  }

  /** Cross-tenant lookup used only by password reset: the tenant of a reset link. */
  async findPasswordResetTenantId(tokenHash: string): Promise<string | null> {
    const rows = await this.#client.$queryRaw<TenantIdRow[]>`
      SELECT tenant_id FROM auth_find_password_reset_tenant(${tokenHash})`;
    return rows[0]?.tenant_id ?? null;
  }

  /** Cross-tenant list used only by scheduled jobs (the daily audit export), oldest first. */
  async listTenantsForJobs(): Promise<{ tenantId: string; createdAt: Date }[]> {
    const rows = await this.#client.$queryRaw<{ tenant_id: string; created_at: Date }[]>`
      SELECT tenant_id, created_at FROM jobs_list_tenants()`;
    return rows.map((row) => ({ tenantId: row.tenant_id, createdAt: row.created_at }));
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

interface TenantIdRow {
  tenant_id: string;
}

/** One workspace's claim on an email domain, as cross-tenant jobs see it. */
export interface SsoDomainClaim {
  id: string;
  tenantId: string;
  domain: string;
  status: 'pending' | 'verified';
}

interface SsoDomainClaimRow {
  id: string;
  tenant_id: string;
  domain: string;
  status: SsoDomainClaim['status'];
}

function toClaim(row: SsoDomainClaimRow): SsoDomainClaim {
  return { id: row.id, tenantId: row.tenant_id, domain: row.domain, status: row.status };
}

interface SessionRow {
  session_id: string;
  tenant_id: string;
  user_id: string;
  mfa_pending: boolean;
  created_at: Date;
  last_seen_at: Date;
  expires_at: Date;
  revoked_at: Date | null;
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
