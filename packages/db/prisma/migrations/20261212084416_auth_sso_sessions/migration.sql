-- CreateEnum
CREATE TYPE "sso_protocol" AS ENUM ('oidc', 'saml');

-- CreateEnum
CREATE TYPE "auth_method" AS ENUM ('password', 'oidc', 'saml');

-- AlterTable
ALTER TABLE "users" ADD COLUMN     "failed_logins" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "locked_until" TIMESTAMPTZ(3),
ADD COLUMN     "mfa_enabled_at" TIMESTAMPTZ(3),
ADD COLUMN     "mfa_last_step" BIGINT,
ADD COLUMN     "mfa_secret" TEXT,
ADD COLUMN     "password_hash" TEXT;

-- CreateTable
CREATE TABLE "sso_connections" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "protocol" "sso_protocol" NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "enforced" BOOLEAN NOT NULL DEFAULT false,
    "oidc_issuer" TEXT,
    "oidc_client_id" TEXT,
    "oidc_client_secret" TEXT,
    "saml_entry_point" TEXT,
    "saml_idp_issuer" TEXT,
    "saml_idp_cert" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "sso_connections_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sso_domains" (
    "domain" TEXT NOT NULL,
    "tenant_id" UUID NOT NULL,
    "connection_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "sso_domains_pkey" PRIMARY KEY ("domain")
);

-- CreateTable
CREATE TABLE "sessions" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "token_hash" TEXT NOT NULL,
    "method" "auth_method" NOT NULL,
    "mfa_pending" BOOLEAN NOT NULL DEFAULT false,
    "ip" TEXT,
    "user_agent" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "last_seen_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expires_at" TIMESTAMPTZ(3) NOT NULL,
    "revoked_at" TIMESTAMPTZ(3),

    CONSTRAINT "sessions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "auth_flows" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "connection_id" UUID NOT NULL,
    "binding_hash" TEXT NOT NULL,
    "oidc_nonce" TEXT,
    "oidc_code_verifier" TEXT,
    "saml_request_id" TEXT,
    "return_to" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expires_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "auth_flows_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "sso_connections_tenant_id_idx" ON "sso_connections"("tenant_id");

-- CreateIndex
CREATE INDEX "sso_domains_connection_id_idx" ON "sso_domains"("connection_id");

-- CreateIndex
CREATE UNIQUE INDEX "sessions_token_hash_key" ON "sessions"("token_hash");

-- CreateIndex
CREATE INDEX "sessions_user_id_idx" ON "sessions"("user_id");

-- CreateIndex
CREATE INDEX "auth_flows_tenant_id_idx" ON "auth_flows"("tenant_id");

-- AddForeignKey
ALTER TABLE "sso_connections" ADD CONSTRAINT "sso_connections_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sso_domains" ADD CONSTRAINT "sso_domains_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sso_domains" ADD CONSTRAINT "sso_domains_connection_id_fkey" FOREIGN KEY ("connection_id") REFERENCES "sso_connections"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sessions" ADD CONSTRAINT "sessions_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sessions" ADD CONSTRAINT "sessions_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "auth_flows" ADD CONSTRAINT "auth_flows_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "auth_flows" ADD CONSTRAINT "auth_flows_connection_id_fkey" FOREIGN KEY ("connection_id") REFERENCES "sso_connections"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- =====================================================================================
-- Row-level security and grants (SSO, MFA and sessions)
-- =====================================================================================

ALTER TABLE "sso_connections" ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "sso_connections"
  USING ("tenant_id" = app_current_tenant_id())
  WITH CHECK ("tenant_id" = app_current_tenant_id());
GRANT SELECT, INSERT, UPDATE, DELETE ON "sso_connections" TO sfdh_app;

ALTER TABLE "sso_domains" ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "sso_domains"
  USING ("tenant_id" = app_current_tenant_id())
  WITH CHECK ("tenant_id" = app_current_tenant_id());
GRANT SELECT, INSERT, DELETE ON "sso_domains" TO sfdh_app;

-- Sessions are revoked, never deleted, so sign-in history stays available to the audit log.
ALTER TABLE "sessions" ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "sessions"
  USING ("tenant_id" = app_current_tenant_id())
  WITH CHECK ("tenant_id" = app_current_tenant_id());
GRANT SELECT, INSERT, UPDATE ("last_seen_at", "mfa_pending", "revoked_at") ON "sessions" TO sfdh_app;

ALTER TABLE "auth_flows" ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "auth_flows"
  USING ("tenant_id" = app_current_tenant_id())
  WITH CHECK ("tenant_id" = app_current_tenant_id());
GRANT SELECT, INSERT, DELETE ON "auth_flows" TO sfdh_app;

-- Sign-in starts before the tenant is known. Each lookup below returns only what is needed to
-- pick the tenant (and, for sessions, to authenticate); everything else is then read inside
-- Database.withTenant under RLS.

CREATE FUNCTION auth_find_session(p_token_hash text)
  RETURNS TABLE (
    session_id uuid, tenant_id uuid, user_id uuid, mfa_pending boolean,
    created_at timestamptz, last_seen_at timestamptz, expires_at timestamptz, revoked_at timestamptz,
    email text, role "role", status "user_status"
  )
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
  AS $$
    SELECT s.id, s.tenant_id, s.user_id, s.mfa_pending,
           s.created_at, s.last_seen_at, s.expires_at, s.revoked_at,
           u.email, u.role, u.status
    FROM sessions s JOIN users u ON u.id = s.user_id AND u.tenant_id = s.tenant_id
    WHERE s.token_hash = p_token_hash
  $$;

CREATE FUNCTION auth_find_tenant_by_slug(p_slug text)
  RETURNS TABLE (tenant_id uuid)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
  AS $$ SELECT t.id FROM tenants t WHERE t.slug = lower(p_slug) $$;

CREATE FUNCTION auth_find_sso_domain(p_domain text)
  RETURNS TABLE (tenant_id uuid, connection_id uuid)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
  AS $$ SELECT d.tenant_id, d.connection_id FROM sso_domains d WHERE d.domain = lower(p_domain) $$;

CREATE FUNCTION auth_find_sso_connection_tenant(p_connection_id uuid)
  RETURNS TABLE (tenant_id uuid)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
  AS $$ SELECT c.tenant_id FROM sso_connections c WHERE c.id = p_connection_id $$;

CREATE FUNCTION auth_find_auth_flow_tenant(p_flow_id uuid)
  RETURNS TABLE (tenant_id uuid)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
  AS $$ SELECT f.tenant_id FROM auth_flows f WHERE f.id = p_flow_id $$;

CREATE FUNCTION auth_find_invitation_tenant(p_token_hash text)
  RETURNS TABLE (tenant_id uuid)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
  AS $$ SELECT u.tenant_id FROM users u WHERE u.invite_token_hash = p_token_hash $$;

REVOKE ALL ON FUNCTION auth_find_session(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION auth_find_tenant_by_slug(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION auth_find_sso_domain(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION auth_find_sso_connection_tenant(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION auth_find_auth_flow_tenant(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION auth_find_invitation_tenant(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION auth_find_session(text) TO sfdh_app;
GRANT EXECUTE ON FUNCTION auth_find_tenant_by_slug(text) TO sfdh_app;
GRANT EXECUTE ON FUNCTION auth_find_sso_domain(text) TO sfdh_app;
GRANT EXECUTE ON FUNCTION auth_find_sso_connection_tenant(uuid) TO sfdh_app;
GRANT EXECUTE ON FUNCTION auth_find_auth_flow_tenant(uuid) TO sfdh_app;
GRANT EXECUTE ON FUNCTION auth_find_invitation_tenant(text) TO sfdh_app;
