-- CreateEnum
CREATE TYPE "role" AS ENUM ('admin', 'release_manager', 'developer', 'viewer');

-- CreateEnum
CREATE TYPE "user_status" AS ENUM ('invited', 'active', 'disabled');

-- CreateTable
CREATE TABLE "tenants" (
    "id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "tenants_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "users" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "email" TEXT NOT NULL,
    "name" TEXT,
    "role" "role" NOT NULL,
    "status" "user_status" NOT NULL DEFAULT 'invited',
    "invited_by_id" UUID,
    "invite_token_hash" TEXT,
    "invite_expires_at" TIMESTAMPTZ(3),
    "last_login_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "users_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "tenants_slug_key" ON "tenants"("slug");

-- CreateIndex
CREATE UNIQUE INDEX "users_invite_token_hash_key" ON "users"("invite_token_hash");

-- CreateIndex
CREATE INDEX "users_email_idx" ON "users"("email");

-- CreateIndex
CREATE UNIQUE INDEX "users_tenant_id_email_key" ON "users"("tenant_id", "email");

-- AddForeignKey
ALTER TABLE "users" ADD CONSTRAINT "users_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "users" ADD CONSTRAINT "users_invited_by_id_fkey" FOREIGN KEY ("invited_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- =====================================================================================
-- Row-level security (SFDH-103)
--
-- The app connects as a login role that is a member of `sfdh_app` (see src/cli.ts
-- ensure-app-role). That role does not own the tables, so RLS applies to it. Each request
-- runs in a transaction that sets `app.tenant_id`; with no tenant set, no rows are visible.
-- =====================================================================================

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'sfdh_app') THEN
    CREATE ROLE sfdh_app NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE;
  END IF;
END
$$;

GRANT USAGE ON SCHEMA public TO sfdh_app;

-- The tenant the current transaction is scoped to, or NULL when none is set.
CREATE FUNCTION app_current_tenant_id() RETURNS uuid
  LANGUAGE sql STABLE
  AS $$ SELECT NULLIF(current_setting('app.tenant_id', true), '')::uuid $$;

GRANT EXECUTE ON FUNCTION app_current_tenant_id() TO sfdh_app;

-- tenants: the app can read and rename its own tenant. Creating tenants is a privileged path.
ALTER TABLE "tenants" ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "tenants"
  USING ("id" = app_current_tenant_id())
  WITH CHECK ("id" = app_current_tenant_id());
GRANT SELECT, UPDATE ("name", "updated_at") ON "tenants" TO sfdh_app;

-- users: no DELETE grant; users are disabled, never removed, so audit history stays intact.
ALTER TABLE "users" ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "users"
  USING ("tenant_id" = app_current_tenant_id())
  WITH CHECK ("tenant_id" = app_current_tenant_id());
GRANT SELECT, INSERT, UPDATE ON "users" TO sfdh_app;

-- Authentication must find a user before it knows their tenant. These narrow SECURITY DEFINER
-- functions are the only cross-tenant reads the app role can make.
CREATE FUNCTION auth_find_user_by_id(p_user_id uuid)
  RETURNS TABLE (id uuid, tenant_id uuid, email text, role "role", status "user_status")
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
  AS $$ SELECT u.id, u.tenant_id, u.email, u.role, u.status FROM users u WHERE u.id = p_user_id $$;

CREATE FUNCTION auth_find_users_by_email(p_email text)
  RETURNS TABLE (id uuid, tenant_id uuid, email text, role "role", status "user_status")
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
  AS $$ SELECT u.id, u.tenant_id, u.email, u.role, u.status FROM users u WHERE u.email = lower(p_email) $$;

REVOKE ALL ON FUNCTION auth_find_user_by_id(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION auth_find_users_by_email(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION auth_find_user_by_id(uuid) TO sfdh_app;
GRANT EXECUTE ON FUNCTION auth_find_users_by_email(text) TO sfdh_app;
