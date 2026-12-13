-- Salesforce org connections (OAuth 2.0 web server flow with PKCE).
-- The refresh token is never stored here: org_connections keeps the ID of its vault secret.

-- CreateEnum
CREATE TYPE "org_type" AS ENUM ('production', 'sandbox');

-- CreateEnum
CREATE TYPE "org_connection_status" AS ENUM ('checking', 'connected', 'error');

-- CreateTable
CREATE TABLE "org_connections" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "sf_org_id" TEXT NOT NULL,
    "org_type" "org_type" NOT NULL,
    "login_url" TEXT NOT NULL,
    "instance_url" TEXT NOT NULL,
    "org_name" TEXT,
    "sf_user_id" TEXT NOT NULL,
    "username" TEXT,
    "refresh_token_secret_id" UUID NOT NULL,
    "status" "org_connection_status" NOT NULL DEFAULT 'checking',
    "missing_permissions" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "last_error" JSONB,
    "last_checked_at" TIMESTAMPTZ(3),
    "connected_by_id" UUID,
    "connected_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "org_connections_pkey" PRIMARY KEY ("id"),
    -- Salesforce IDs are stored in their 18-character form, so one org is always one row.
    CONSTRAINT "org_connections_sf_org_id_format" CHECK ("sf_org_id" ~ '^00D[0-9A-Za-z]{15}$'),
    CONSTRAINT "org_connections_sf_user_id_format" CHECK ("sf_user_id" ~ '^005[0-9A-Za-z]{15}$')
);

-- CreateTable
CREATE TABLE "org_oauth_flows" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "binding_hash" TEXT NOT NULL,
    "code_verifier" TEXT NOT NULL,
    "org_type" "org_type" NOT NULL,
    "login_url" TEXT NOT NULL,
    "return_to" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expires_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "org_oauth_flows_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "org_connections_tenant_id_sf_org_id_key" ON "org_connections"("tenant_id", "sf_org_id");

-- CreateIndex
CREATE UNIQUE INDEX "org_connections_refresh_token_secret_id_key" ON "org_connections"("refresh_token_secret_id");

-- CreateIndex
CREATE INDEX "org_oauth_flows_tenant_id_idx" ON "org_oauth_flows"("tenant_id");

-- AddForeignKey
ALTER TABLE "org_connections" ADD CONSTRAINT "org_connections_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "org_connections" ADD CONSTRAINT "org_connections_refresh_token_secret_id_fkey" FOREIGN KEY ("refresh_token_secret_id") REFERENCES "vault_secrets"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "org_oauth_flows" ADD CONSTRAINT "org_oauth_flows_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "org_oauth_flows" ADD CONSTRAINT "org_oauth_flows_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Row-level security and grants.
ALTER TABLE "org_connections" ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "org_connections"
  USING ("tenant_id" = app_current_tenant_id())
  WITH CHECK ("tenant_id" = app_current_tenant_id());
-- An org's identity (workspace, org ID) never changes; disconnecting comes with connection health.
GRANT SELECT, INSERT, UPDATE (
  "org_type", "login_url", "instance_url", "org_name", "sf_user_id", "username",
  "refresh_token_secret_id", "status", "missing_permissions", "last_error", "last_checked_at",
  "connected_by_id", "connected_at", "updated_at"
) ON "org_connections" TO sfdh_app;

ALTER TABLE "org_oauth_flows" ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "org_oauth_flows"
  USING ("tenant_id" = app_current_tenant_id())
  WITH CHECK ("tenant_id" = app_current_tenant_id());
GRANT SELECT, INSERT, DELETE ON "org_oauth_flows" TO sfdh_app;

-- The Salesforce callback arrives before the workspace is known: the OAuth state (the flow ID)
-- is all it has. Returns only the tenant; the flow itself is then read under RLS.
CREATE FUNCTION auth_find_org_oauth_flow_tenant(p_flow_id uuid)
  RETURNS TABLE (tenant_id uuid)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
  AS $$ SELECT f.tenant_id FROM org_oauth_flows f WHERE f.id = p_flow_id $$;

REVOKE ALL ON FUNCTION auth_find_org_oauth_flow_tenant(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION auth_find_org_oauth_flow_tenant(uuid) TO sfdh_app;
