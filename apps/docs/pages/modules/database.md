# Database and tenancy

Postgres stores every customer's data in shared tables. Each tenant-owned row carries `tenant_id`, and Postgres row-level security (RLS) hides every other tenant's rows. App code can only reach the database through a wrapper that sets the tenant for each request.

**Feature area:** Tenancy and access · **Code:** `packages/db`

## Prerequisites

- PostgreSQL 16. Locally it comes from `docker compose up -d`.
- Two connection strings (see [Environment variables](/reference/environment)):
  - `MIGRATE_DATABASE_URL`: the schema owner, used for migrations, role setup and seed data.
  - `DATABASE_URL`: the app's login role, which RLS applies to.

## How it works

### Two database roles

| Role       | Kind            | Used by                             | Can bypass RLS?       | Rights                                              |
| ---------- | --------------- | ----------------------------------- | --------------------- | --------------------------------------------------- |
| `sfdh`     | Owner           | Migrations, seed, `ensure-app-role` | Yes (owns the tables) | Everything                                          |
| `sfdh_app` | Group, no login | —                                   | No                    | The grants listed for each table below              |
| `sfdh_api` | Login           | API and worker                      | No                    | Member of `sfdh_app`; not superuser; no `BYPASSRLS` |

The login role name and password come from `DATABASE_URL`. `sfdh-db ensure-app-role` creates or updates the role on every deploy. It refuses to run if `DATABASE_URL` uses the owner, because the owner skips RLS.

### Tenant scoping per request

Every query runs inside `Database.withTenant(tenantId, fn)`:

1. It checks that `tenantId` is a UUID.
2. It opens a transaction and runs `SELECT set_config('app.tenant_id', <tenantId>, true)`. The `true` makes the setting last only for this transaction, so it never leaks to the next request on a pooled connection.
3. Every RLS policy compares the row's tenant with `app_current_tenant_id()`, which reads that setting. With no tenant set, the function returns NULL and no rows match.

```ts
const users = await db.withTenant(principal.tenantId, (tx) =>
  tx.user.findMany({ orderBy: { createdAt: 'asc' } }),
);
```

The raw Prisma client is a private field of `Database`, so app code can't skip the tenant scope. Transactions time out after 10 seconds.

### Cross-tenant lookups for sign-in

Sign-in has to find a user before it knows their tenant. Narrow `SECURITY DEFINER` functions are the only cross-tenant reads the app role can make. Most return only a tenant ID; everything else is then read inside `withTenant` under RLS:

| Function                                    | Returns                                                           | Used by                                                                 |
| ------------------------------------------- | ----------------------------------------------------------------- | ----------------------------------------------------------------------- |
| `auth_find_user_by_id(uuid)`                | `id, tenant_id, email, role, status`                              | `Database.findAuthUserById`                                             |
| `auth_find_users_by_email(text)`            | Same, one row per tenant the email is in                          | `Database.findAuthUsersByEmail` (for email sign-in)                     |
| `auth_find_session(text)`                   | The session with this token hash, with its user's status and role | `Database.findSessionByTokenHash` (every request with a session cookie) |
| `auth_find_tenant_by_slug(text)`            | Tenant ID for a workspace slug                                    | `Database.findTenantIdBySlug`                                           |
| `auth_find_sso_domain(text)`                | Tenant and connection IDs for a **verified** email domain         | `Database.findSsoDomain`                                                |
| `sso_domain_verified_elsewhere(text, uuid)` | Whether another tenant has verified the domain (true/false only)  | Adding SSO domains (the API calls it inside the tenant transaction)     |
| `jobs_list_sso_domains()`                   | `id, tenant_id, domain, status` of every domain claim             | `Database.listSsoDomainsForJobs` (hourly re-check, grandfathering)      |
| `jobs_list_sso_domain_claims(text)`         | `id, tenant_id, status` of every claim on one domain              | `Database.listSsoDomainClaims` (removing losing claims)                 |
| `auth_find_sso_connection_tenant(uuid)`     | Tenant ID of an SSO connection                                    | `Database.findSsoConnectionTenantId` (SAML metadata)                    |
| `auth_find_auth_flow_tenant(uuid)`          | Tenant ID of an SSO sign-in in progress                           | `Database.findAuthFlowTenantId` (SSO callbacks)                         |
| `auth_find_invitation_tenant(text)`         | Tenant ID for an invitation token hash                            | `Database.findInvitationTenantId`                                       |
| `auth_find_password_reset_tenant(text)`     | Tenant ID for a password reset token hash                         | `Database.findPasswordResetTenantId`                                    |

### Tables

#### `tenants`

One row per customer workspace.

| Column       | Type         | Description                      |
| ------------ | ------------ | -------------------------------- |
| `id`         | uuid (v7)    | Primary key                      |
| `name`       | text         | Display name, e.g. "Acme Corp"   |
| `slug`       | text, unique | Short URL-safe name, e.g. `acme` |
| `created_at` | timestamptz  | When the tenant was created      |
| `updated_at` | timestamptz  | Last change                      |

**RLS:** a tenant sees only its own row. **App role rights:** `SELECT`; `UPDATE` of `name` and `updated_at` only. No `INSERT`: the [operator console](/modules/operator-console#creating-a-workspace) creates tenants through `operator_create_tenant(id, name, slug)`, a `SECURITY DEFINER` function that only creates the tenant the calling transaction is scoped to, and checks the slug (3–40 lowercase letters, digits and dashes). `operator_list_tenants()` returns each tenant's summary (name, slug, user count, first admin) for the console and nothing else.

#### `users`

One row per person per tenant. The same email can exist in several tenants, for example a consultant who works for two customers.

| Column                      | Type                   | Description                                                                                  |
| --------------------------- | ---------------------- | -------------------------------------------------------------------------------------------- |
| `id`                        | uuid (v7)              | Primary key                                                                                  |
| `tenant_id`                 | uuid                   | The tenant this user belongs to                                                              |
| `email`                     | text                   | Stored lower-case. Unique within a tenant                                                    |
| `name`                      | text, nullable         | Display name; empty until the user finishes sign-up                                          |
| `role`                      | enum `role`            | `admin`, `release_manager`, `developer` or `viewer`                                          |
| `status`                    | enum `user_status`     | `invited` (not yet accepted), `active`, or `disabled`                                        |
| `project_scoped`            | boolean                | Limited to the projects in `project_memberships`. Never true for an admin (check constraint) |
| `invited_by_id`             | uuid, nullable         | The admin who sent the latest invitation                                                     |
| `invite_token_hash`         | text, unique, nullable | SHA-256 of the invitation token. The token itself is never stored                            |
| `invite_expires_at`         | timestamptz, nullable  | When the invitation link stops working (7 days after sending)                                |
| `last_login_at`             | timestamptz, nullable  | Last successful sign-in                                                                      |
| `password_hash`             | text, nullable         | scrypt hash for email sign-in; `null` for SSO-only users                                     |
| `mfa_secret`                | text, nullable         | TOTP secret, AES-256-GCM encrypted by the API                                                |
| `mfa_enabled_at`            | timestamptz, nullable  | When authenticator enrolment was confirmed                                                   |
| `mfa_last_step`             | bigint, nullable       | Last accepted TOTP time step (stops code reuse)                                              |
| `failed_logins`             | integer                | Failed password/code attempts since the last success                                         |
| `locked_until`              | timestamptz, nullable  | Sign-in refused until then (after 10 failures)                                               |
| `password_reset_token_hash` | text, unique, nullable | SHA-256 of the current password reset token. The token itself is never stored                |
| `password_reset_expires_at` | timestamptz, nullable  | When the reset link stops working (1 hour after issuing)                                     |
| `password_reset_failures`   | integer                | Wrong MFA codes on the current reset link; the link is cancelled at 5                        |
| `created_at`                | timestamptz            | When the row was created                                                                     |
| `updated_at`                | timestamptz            | Last change                                                                                  |

**RLS:** rows of the current tenant only, for both reading and writing. A row can't be inserted into, or moved to, another tenant. **App role rights:** `SELECT`, `INSERT`, `UPDATE`, and `DELETE` of `invited` rows only (a restrictive RLS policy), so an admin can cancel an invitation. Anyone who accepted is deactivated, never removed, so audit history stays intact.

#### Sign-in tables

`sso_connections`, `sso_domains`, `sessions` and `auth_flows` hold SSO settings, sessions and SSO sign-ins in progress. All have `tenant_id` and a `tenant_isolation` policy. The app role can't delete sessions (they are revoked) or update a session's token. `mfa_recovery_codes` holds the hashes of each user's MFA recovery codes; the app role can only set `used_at` on a row, or delete a user's set when it is replaced. `sso_domains` holds one row per workspace claim on a domain, unique per workspace; a partial unique index (`sso_domains_verified_domain_key`) allows only one `verified` claim per domain across all workspaces, and the app role can update only a claim's status and check columns. See [Sign-in, MFA and SSO](/modules/sign-in#data).

#### Audit tables

`audit_events` and `audit_exports` are append-only: the app role has `SELECT` and `INSERT` only, and triggers refuse `UPDATE`, `DELETE` and `TRUNCATE` for every role, including the owner. They have no foreign keys, so history outlives what it mentions. `jobs_list_tenants()` is a `SECURITY DEFINER` function the daily export uses to list workspaces; it returns IDs and creation times only. See [Audit log](/modules/audit-log#append-only).

#### Token vault tables

`tenant_keys` holds each workspace's key reference and `vault_secrets` its encrypted tokens (ciphertext only). Both have `tenant_id` and a `tenant_isolation` policy. The app role can't delete a key, only mark it destroyed, and can change only a secret's ciphertext, never its owner or purpose. See [Token vault](/modules/token-vault#what-the-database-holds).

#### Org connection tables

`org_connections` holds each connected Salesforce org (one row per org per workspace) and `org_oauth_flows` the OAuth approvals in progress. The refresh token stays in the token vault; `org_connections.refresh_token_secret_id` points at it. The app role can't delete a connection or change its workspace or org ID. `auth_find_org_oauth_flow_tenant(state)` is the callback's one cross-tenant lookup. See [Salesforce org connections](/modules/salesforce-orgs#data).

#### Git connection tables

`git_installations` holds each GitHub App installation (one workspace per installation, unique across workspaces), `repo_connections` the repositories each can read (disabled, never deleted), and `git_install_flows` the installations in progress. No GitHub token is stored anywhere. The app role can't delete an installation or repository or change their workspace or GitHub IDs; the repository's foreign key to its installation includes `tenant_id`. `auth_find_git_install_flow_tenant(state)` (the callback) and `webhook_find_git_installation(provider, id)` (verified webhooks) are the only cross-tenant lookups. See [GitHub repository connections](/modules/github-repositories#data).

#### Project tables

`projects` holds each project (name unique per workspace on `lower(name)`; `policy` is typed JSON with a schema version), `project_validation_orgs` its validation sandboxes in order, and `project_drafts` the New project wizard's progress (owned by one user, expires 24 hours after the last change). The foreign keys from a project to its repository and orgs include `tenant_id`, so a project can only point at its own workspace's connections. The app role can't delete projects or change their workspace. `project_memberships` holds the role (`project_role`: `release_manager`, `developer` or `viewer`) of each user limited to selected projects, keyed by user and project; its foreign keys include `tenant_id` and cascade when the project or user is deleted. The app role may select, insert and delete them (saving replaces a user's list). `org_oauth_flows` and `git_install_flows` carry the wizard's `project_draft_id`; `org_connections.max_api_version` is written by the worker's org check. See [Projects](/modules/projects#data).

#### Release tables

`releases` and `release_components` hold each release and the components its manifest lists (see [Releases](/modules/releases#data)). `prod_retrievals`, `prod_retrieval_batches` and `prod_retrieval_components` hold each retrieval of those components from production: its batches with Salesforce's retrieve ID and the encrypted zip's S3 key and SHA-256, and who last changed each component in production (see [Retrieving production metadata](/modules/production-retrieval#data)). All have `tenant_id` and a `tenant_isolation` policy. The app role can't delete releases, retrievals or batches; a partial unique index allows one running retrieval per release.

#### Operator tables

`operators`, `operator_sessions` and `operator_audit_events` belong to the [operator console](/modules/operator-console#data). They have no `tenant_id`: operators are our staff, outside every workspace. The app role can't insert into `operators` (only `sfdh-db create-operator`, as the owner, can), and `operator_audit_events` is append-only like `audit_events`.

### Package API

| Export                                                                          | Description                                                                                                                                            |
| ------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `new Database({ url, transactionTimeoutMs? })`                                  | Connects with the app role. Timeout defaults to 10,000 ms.                                                                                             |
| `db.withTenant(tenantId, fn)`                                                   | Runs `fn(tx)` in a tenant-scoped transaction; returns its result.                                                                                      |
| `db.findAuthUserById(id)`                                                       | Cross-tenant lookup for sign-in. Returns `AuthUser` or `null`.                                                                                         |
| `db.findAuthUsersByEmail(email)`                                                | Cross-tenant lookup for sign-in. Returns `AuthUser[]`.                                                                                                 |
| `db.findSessionByTokenHash(hash)` and the other `find…` lookups                 | Cross-tenant lookups for sessions and SSO (table above).                                                                                               |
| `db.listSsoDomainsForJobs()` / `db.listSsoDomainClaims(domain)`                 | Cross-tenant lists for SSO domain verification jobs. Each claim is then read and changed inside `withTenant`.                                          |
| `ssoEnforced(tx)` / `ENFORCING_SSO_CONNECTION`                                  | Whether the workspace requires SSO for non-admins: an enabled, enforced connection with a verified domain.                                             |
| `hashPassword(pw)` / `verifyPassword(pw, hash)`                                 | scrypt password hashing, shared by the API and the seed script.                                                                                        |
| `issuePasswordReset(tx, { tenantId, where, actor, via, resetMfa?, metadata? })` | Issues a reset link and writes its audit event. Shared by the API, emergency admin recovery and `sfdh-db reset-password`, so all apply the same rules. |
| `db.createTenant({ name, slug }, fn)`                                           | Operator console only: creates a tenant and runs `fn(tx, tenantId)` in the same tenant-scoped transaction.                                             |
| `db.listTenantsForOperators()` / `db.withOperators(fn)`                         | Operator console only: workspace summaries, and a transaction on the operator tables (no tenant set).                                                  |
| `recordOperatorAuditEvent(tx, …)` / `createOperator` / `disableOperator`        | Operator audit log writes, and the `create-operator` / `disable-operator` commands.                                                                    |
| `db.ping()` / `db.close()`                                                      | Health check / disconnect.                                                                                                                             |
| `TenantTx`, `User`, `Tenant`, `Session`, `SsoConnection`, `Prisma`, …           | Types re-exported from the generated client.                                                                                                           |

### `sfdh-db` command

The api image includes this command, so staging runs it with the same code it deploys.

| Command                                                          | Needs                                  | What it does                                                                                                                                                                                                                                                                                                                       |
| ---------------------------------------------------------------- | -------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `sfdh-db migrate`                                                | `MIGRATE_DATABASE_URL`                 | `prisma migrate deploy`: applies pending migrations                                                                                                                                                                                                                                                                                |
| `sfdh-db ensure-app-role`                                        | `MIGRATE_DATABASE_URL`, `DATABASE_URL` | Creates or updates the login role and adds it to `sfdh_app`                                                                                                                                                                                                                                                                        |
| `sfdh-db seed`                                                   | `MIGRATE_DATABASE_URL`                 | Demo tenants Acme and Globex, one user per role                                                                                                                                                                                                                                                                                    |
| `sfdh-db setup [--seed]`                                         | Both                                   | `migrate`, then `ensure-app-role`, then `seed` if asked                                                                                                                                                                                                                                                                            |
| `sfdh-db reset-password <workspace> <email> [--reset-mfa]`       | `DATABASE_URL`, `APP_URL`              | Prints a one-time password reset link for a user, for when the only admin is locked out; `--reset-mfa` also clears their authenticator app ([runbook](/operations/deployment-runbook#when-the-only-admin-forgets-their-password)). Locally: `pnpm db:reset-password acme admin@acme.test`                                          |
| `sfdh-db create-operator <email> [--name "Full Name"] [--reset]` | `MIGRATE_DATABASE_URL`, `APP_URL`      | Creates a platform operator and prints a one-time setup link (24 hours). Run again for a new link until it's used; `--reset` clears an operator's password and authenticator and ends their sessions ([runbook](/operations/deployment-runbook#one-time-step-first-operator)). Locally: `pnpm db:create-operator you@example.test` |
| `sfdh-db disable-operator <email>`                               | `MIGRATE_DATABASE_URL`                 | Stops an operator signing in and ends their sessions. Locally: `pnpm db:disable-operator you@example.test`                                                                                                                                                                                                                         |

## Setup

### Local

```bash
docker compose up -d
pnpm build
pnpm db:setup        # migrate + app role + demo data
```

### Staging

`deploy.sh` runs `sfdh-db setup` (the `migrate` service) on every deploy. The only one-time step is to set `APP_DB_PASSWORD` in `/opt/sfdh/.env`; see the [runbook](/operations/deployment-runbook#one-time-steps-for-the-sfdh-103-release).

## Adding a tenant-owned table

1. Add the model to `packages/db/prisma/schema.prisma` with `tenantId String @map("tenant_id") @db.Uuid` and a relation to `Tenant`.
2. Create the migration without applying it:
   ```bash
   pnpm db:migrate:dev --create-only --name <short_name>
   ```
3. Append RLS and grants to the generated `migration.sql`:
   ```sql
   ALTER TABLE "things" ENABLE ROW LEVEL SECURITY;
   CREATE POLICY tenant_isolation ON "things"
     USING ("tenant_id" = app_current_tenant_id())
     WITH CHECK ("tenant_id" = app_current_tenant_id());
   GRANT SELECT, INSERT, UPDATE ON "things" TO sfdh_app;
   ```
4. Apply it with `pnpm db:migrate:dev`, then run `pnpm test`. A test fails if any table with a `tenant_id` column lacks RLS or a policy.

Never edit a migration that has already run on staging; add a new one.

## Testing

`packages/db/src/rls.test.ts` runs against a real database as the app role. It proves that:

- the app role isn't a superuser and can't bypass RLS;
- a tenant sees only its own rows, even when it queries another tenant's row by ID;
- updates to other tenants' rows change nothing;
- inserting into, or moving a row to, another tenant fails;
- the app role can't delete users;
- with no tenant set, no rows are visible;
- a non-UUID tenant ID is rejected before reaching SQL;
- every table with `tenant_id` has RLS enabled and a policy.

The tests skip when no database is configured, except in CI, where they fail instead.
