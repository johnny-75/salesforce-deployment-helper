-- Git repository connections: GitHub App installations and the repositories they can read.
-- No credentials here: installation tokens are minted per job by the worker and never stored.

-- CreateEnum
CREATE TYPE "git_provider" AS ENUM ('github');

-- CreateEnum
CREATE TYPE "git_installation_status" AS ENUM ('active', 'suspended', 'removed');

-- CreateEnum
CREATE TYPE "repo_connection_status" AS ENUM ('active', 'disabled');

-- CreateTable
CREATE TABLE "git_installations" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "provider" "git_provider" NOT NULL DEFAULT 'github',
    "external_id" TEXT NOT NULL,
    "account_login" TEXT NOT NULL,
    "account_type" TEXT NOT NULL,
    "repository_selection" TEXT NOT NULL,
    "status" "git_installation_status" NOT NULL DEFAULT 'active',
    "missing_permissions" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "last_error" JSONB,
    "last_synced_at" TIMESTAMPTZ(3),
    "installed_by_id" UUID,
    "installed_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "git_installations_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "git_installations_external_id_format" CHECK ("external_id" ~ '^[0-9]{1,20}$'),
    CONSTRAINT "git_installations_account_type" CHECK ("account_type" IN ('Organization', 'User')),
    CONSTRAINT "git_installations_repository_selection" CHECK ("repository_selection" IN ('all', 'selected'))
);

-- CreateTable
CREATE TABLE "repo_connections" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "installation_id" UUID NOT NULL,
    "provider" "git_provider" NOT NULL DEFAULT 'github',
    "external_id" TEXT NOT NULL,
    "full_name" TEXT NOT NULL,
    "default_branch" TEXT,
    "private" BOOLEAN NOT NULL DEFAULT true,
    "status" "repo_connection_status" NOT NULL DEFAULT 'active',
    "disabled_reason" TEXT,
    "disabled_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "repo_connections_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "repo_connections_external_id_format" CHECK ("external_id" ~ '^[0-9]{1,20}$'),
    -- A disabled repository always says why; an active one never carries a stale reason.
    CONSTRAINT "repo_connections_disabled_reason" CHECK (
      ("status" = 'active' AND "disabled_reason" IS NULL AND "disabled_at" IS NULL) OR
      ("status" = 'disabled' AND "disabled_reason" IN ('removed_from_installation', 'installation_removed') AND "disabled_at" IS NOT NULL)
    )
);

-- CreateTable
CREATE TABLE "git_install_flows" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "binding_hash" TEXT NOT NULL,
    "return_to" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expires_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "git_install_flows_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "git_installations_tenant_id_idx" ON "git_installations"("tenant_id");

-- CreateIndex
CREATE UNIQUE INDEX "git_installations_provider_external_id_key" ON "git_installations"("provider", "external_id");

-- CreateIndex
CREATE UNIQUE INDEX "git_installations_id_tenant_id_key" ON "git_installations"("id", "tenant_id");

-- CreateIndex
CREATE INDEX "repo_connections_tenant_id_idx" ON "repo_connections"("tenant_id");

-- CreateIndex
CREATE UNIQUE INDEX "repo_connections_installation_id_external_id_key" ON "repo_connections"("installation_id", "external_id");

-- CreateIndex
CREATE INDEX "git_install_flows_tenant_id_idx" ON "git_install_flows"("tenant_id");

-- AddForeignKey
ALTER TABLE "git_installations" ADD CONSTRAINT "git_installations_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "repo_connections" ADD CONSTRAINT "repo_connections_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "repo_connections" ADD CONSTRAINT "repo_connections_installation_id_tenant_id_fkey" FOREIGN KEY ("installation_id", "tenant_id") REFERENCES "git_installations"("id", "tenant_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "git_install_flows" ADD CONSTRAINT "git_install_flows_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "git_install_flows" ADD CONSTRAINT "git_install_flows_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Row-level security and grants.
ALTER TABLE "git_installations" ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "git_installations"
  USING ("tenant_id" = app_current_tenant_id())
  WITH CHECK ("tenant_id" = app_current_tenant_id());
-- An installation's identity (workspace, provider, installation ID) never changes.
GRANT SELECT, INSERT, UPDATE (
  "account_login", "account_type", "repository_selection", "status", "missing_permissions",
  "last_error", "last_synced_at", "installed_by_id", "installed_at", "updated_at"
) ON "git_installations" TO sfdh_app;

ALTER TABLE "repo_connections" ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "repo_connections"
  USING ("tenant_id" = app_current_tenant_id())
  WITH CHECK ("tenant_id" = app_current_tenant_id());
-- Disabled, never deleted: projects keep pointing at the repository they used.
GRANT SELECT, INSERT, UPDATE (
  "full_name", "default_branch", "private", "status", "disabled_reason", "disabled_at", "updated_at"
) ON "repo_connections" TO sfdh_app;

ALTER TABLE "git_install_flows" ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "git_install_flows"
  USING ("tenant_id" = app_current_tenant_id())
  WITH CHECK ("tenant_id" = app_current_tenant_id());
GRANT SELECT, INSERT, DELETE ON "git_install_flows" TO sfdh_app;

-- The GitHub callback arrives before the workspace is known: the state (the flow ID) is all it
-- has. Returns only the tenant; the flow itself is then read under RLS.
CREATE FUNCTION auth_find_git_install_flow_tenant(p_flow_id uuid)
  RETURNS TABLE (tenant_id uuid)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
  AS $$ SELECT f.tenant_id FROM git_install_flows f WHERE f.id = p_flow_id $$;

REVOKE ALL ON FUNCTION auth_find_git_install_flow_tenant(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION auth_find_git_install_flow_tenant(uuid) TO sfdh_app;

-- Webhooks name an installation, not a workspace. Called only after the webhook signature is
-- verified; returns the owning workspace and the installation's row ID, nothing else.
CREATE FUNCTION webhook_find_git_installation(p_provider git_provider, p_external_id text)
  RETURNS TABLE (tenant_id uuid, id uuid)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
  AS $$ SELECT i.tenant_id, i.id FROM git_installations i
        WHERE i.provider = p_provider AND i.external_id = p_external_id $$;

REVOKE ALL ON FUNCTION webhook_find_git_installation(git_provider, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION webhook_find_git_installation(git_provider, text) TO sfdh_app;
