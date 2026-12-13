-- Projects: a repository tied to a production org, the sandboxes releases are validated in, and
-- the project's settings. The New project wizard keeps its progress in project_drafts, so the
-- Salesforce and GitHub round trips carry only the draft's ID.

-- CreateEnum
CREATE TYPE "deploy_mode" AS ENUM ('self_deploy', 'ci_gate', 'both');

-- AlterTable
ALTER TABLE "git_install_flows" ADD COLUMN     "project_draft_id" UUID;

-- AlterTable
ALTER TABLE "org_connections" ADD COLUMN     "max_api_version" TEXT;

-- AlterTable
ALTER TABLE "org_oauth_flows" ADD COLUMN     "project_draft_id" UUID;

-- CreateTable
CREATE TABLE "projects" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "repo_connection_id" UUID NOT NULL,
    "release_branch_pattern" TEXT NOT NULL,
    "prod_org_connection_id" UUID NOT NULL,
    "api_version" TEXT,
    "mode" "deploy_mode" NOT NULL,
    "policy" JSONB NOT NULL,
    "created_by_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "projects_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "project_validation_orgs" (
    "tenant_id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "org_connection_id" UUID NOT NULL,
    "position" INTEGER NOT NULL,

    CONSTRAINT "project_validation_orgs_pkey" PRIMARY KEY ("project_id","org_connection_id")
);

-- CreateTable
CREATE TABLE "project_drafts" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "step" TEXT NOT NULL,
    "data" JSONB NOT NULL DEFAULT '{}',
    "awaiting_installation_id" UUID,
    "last_error" JSONB,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,
    "expires_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "project_drafts_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "projects_tenant_id_idx" ON "projects"("tenant_id");

-- CreateIndex
CREATE INDEX "projects_prod_org_connection_id_idx" ON "projects"("prod_org_connection_id");

-- CreateIndex
CREATE UNIQUE INDEX "projects_id_tenant_id_key" ON "projects"("id", "tenant_id");

-- CreateIndex
CREATE INDEX "project_validation_orgs_org_connection_id_idx" ON "project_validation_orgs"("org_connection_id");

-- CreateIndex
CREATE INDEX "project_validation_orgs_tenant_id_idx" ON "project_validation_orgs"("tenant_id");

-- CreateIndex
CREATE UNIQUE INDEX "project_validation_orgs_project_id_position_key" ON "project_validation_orgs"("project_id", "position");

-- CreateIndex
CREATE INDEX "project_drafts_tenant_id_idx" ON "project_drafts"("tenant_id");

-- CreateIndex
CREATE INDEX "project_drafts_user_id_idx" ON "project_drafts"("user_id");

-- CreateIndex
CREATE UNIQUE INDEX "org_connections_id_tenant_id_key" ON "org_connections"("id", "tenant_id");

-- CreateIndex
CREATE UNIQUE INDEX "repo_connections_id_tenant_id_key" ON "repo_connections"("id", "tenant_id");

-- AddForeignKey
ALTER TABLE "org_oauth_flows" ADD CONSTRAINT "org_oauth_flows_project_draft_id_fkey" FOREIGN KEY ("project_draft_id") REFERENCES "project_drafts"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "git_install_flows" ADD CONSTRAINT "git_install_flows_project_draft_id_fkey" FOREIGN KEY ("project_draft_id") REFERENCES "project_drafts"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "projects" ADD CONSTRAINT "projects_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "projects" ADD CONSTRAINT "projects_repo_connection_id_tenant_id_fkey" FOREIGN KEY ("repo_connection_id", "tenant_id") REFERENCES "repo_connections"("id", "tenant_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "projects" ADD CONSTRAINT "projects_prod_org_connection_id_tenant_id_fkey" FOREIGN KEY ("prod_org_connection_id", "tenant_id") REFERENCES "org_connections"("id", "tenant_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "project_validation_orgs" ADD CONSTRAINT "project_validation_orgs_project_id_tenant_id_fkey" FOREIGN KEY ("project_id", "tenant_id") REFERENCES "projects"("id", "tenant_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "project_validation_orgs" ADD CONSTRAINT "project_validation_orgs_org_connection_id_tenant_id_fkey" FOREIGN KEY ("org_connection_id", "tenant_id") REFERENCES "org_connections"("id", "tenant_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "project_drafts" ADD CONSTRAINT "project_drafts_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "project_drafts" ADD CONSTRAINT "project_drafts_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "project_drafts" ADD CONSTRAINT "project_drafts_awaiting_installation_id_fkey" FOREIGN KEY ("awaiting_installation_id") REFERENCES "git_installations"("id") ON DELETE SET NULL ON UPDATE CASCADE;


-- Checks the schema cannot express.
ALTER TABLE "projects"
  ADD CONSTRAINT "projects_name_length" CHECK (char_length(btrim("name")) BETWEEN 1 AND 100),
  ADD CONSTRAINT "projects_release_branch_pattern_length" CHECK (char_length("release_branch_pattern") BETWEEN 1 AND 200),
  ADD CONSTRAINT "projects_api_version_format" CHECK ("api_version" IS NULL OR "api_version" ~ '^[0-9]{2,3}\.0$'),
  ADD CONSTRAINT "projects_policy_object" CHECK (jsonb_typeof("policy") = 'object');

-- Project names are unique within a workspace, whatever the case.
CREATE UNIQUE INDEX "projects_tenant_id_name_key" ON "projects"("tenant_id", lower("name"));

ALTER TABLE "project_validation_orgs"
  ADD CONSTRAINT "project_validation_orgs_position" CHECK ("position" >= 0);

ALTER TABLE "project_drafts"
  ADD CONSTRAINT "project_drafts_step" CHECK ("step" IN ('name', 'repository', 'production_org', 'validation_orgs', 'settings')),
  ADD CONSTRAINT "project_drafts_data_object" CHECK (jsonb_typeof("data") = 'object');

ALTER TABLE "org_connections"
  ADD CONSTRAINT "org_connections_max_api_version_format" CHECK ("max_api_version" IS NULL OR "max_api_version" ~ '^[0-9]{2,3}\.0$');

-- Row-level security and grants.
ALTER TABLE "projects" ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "projects"
  USING ("tenant_id" = app_current_tenant_id())
  WITH CHECK ("tenant_id" = app_current_tenant_id());
-- Deleting projects is not offered yet; when it is, it will be its own audited action.
GRANT SELECT, INSERT, UPDATE (
  "name", "repo_connection_id", "release_branch_pattern", "prod_org_connection_id", "api_version",
  "mode", "policy", "updated_at"
) ON "projects" TO sfdh_app;

ALTER TABLE "project_validation_orgs" ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "project_validation_orgs"
  USING ("tenant_id" = app_current_tenant_id())
  WITH CHECK ("tenant_id" = app_current_tenant_id());
-- Saving settings replaces the list.
GRANT SELECT, INSERT, DELETE ON "project_validation_orgs" TO sfdh_app;

ALTER TABLE "project_drafts" ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "project_drafts"
  USING ("tenant_id" = app_current_tenant_id())
  WITH CHECK ("tenant_id" = app_current_tenant_id());
GRANT SELECT, INSERT, DELETE, UPDATE (
  "step", "data", "awaiting_installation_id", "last_error", "updated_at", "expires_at"
) ON "project_drafts" TO sfdh_app;

-- The worker's org check records the newest API version the org supports.
GRANT UPDATE ("max_api_version") ON "org_connections" TO sfdh_app;
