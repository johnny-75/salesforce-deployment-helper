-- Releases and their manifests: a release branch compared with a base commit (the project's last
-- deployed commit, or one a person picked), and the metadata components the diff changes.

-- CreateEnum
CREATE TYPE "release_state" AS ENUM ('draft', 'checking', 'ready', 'approved', 'backing_up', 'deploying', 'deployed', 'failed');

-- CreateEnum
CREATE TYPE "manifest_status" AS ENUM ('building', 'ready', 'failed');

-- CreateEnum
CREATE TYPE "release_base_source" AS ENUM ('last_deployed', 'picked');

-- CreateEnum
CREATE TYPE "component_change" AS ENUM ('added', 'changed', 'deleted');

-- AlterTable
ALTER TABLE "projects"
    ADD COLUMN "last_deployed_at" TIMESTAMPTZ(3),
    ADD COLUMN "last_deployed_commit_sha" TEXT,
    ADD CONSTRAINT "projects_last_deployed_commit_sha_format"
        CHECK ("last_deployed_commit_sha" ~ '^[0-9a-f]{40}$');

-- CreateTable
CREATE TABLE "releases" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "branch" TEXT NOT NULL,
    "state" "release_state" NOT NULL DEFAULT 'draft',
    "head_sha" TEXT,
    "base_sha" TEXT NOT NULL,
    "base_source" "release_base_source" NOT NULL,
    "manifest_status" "manifest_status" NOT NULL DEFAULT 'building',
    "manifest_generation" INTEGER NOT NULL DEFAULT 1,
    "manifest_error" JSONB,
    "manifest_built_at" TIMESTAMPTZ(3),
    "component_count" INTEGER NOT NULL DEFAULT 0,
    "deleted_count" INTEGER NOT NULL DEFAULT 0,
    "unresolved_files" JSONB NOT NULL DEFAULT '[]',
    "unresolved_count" INTEGER NOT NULL DEFAULT 0,
    "source_api_version" TEXT,
    "created_by_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "releases_pkey" PRIMARY KEY ("id"),
    -- Lower-case hex: full SHAs once resolved; the base may be short until the first build.
    CONSTRAINT "releases_head_sha_format" CHECK ("head_sha" ~ '^[0-9a-f]{40}$'),
    CONSTRAINT "releases_base_sha_format" CHECK ("base_sha" ~ '^[0-9a-f]{7,40}$')
);

-- CreateTable
CREATE TABLE "release_components" (
    "tenant_id" UUID NOT NULL,
    "release_id" UUID NOT NULL,
    "type" TEXT NOT NULL,
    "full_name" TEXT NOT NULL,
    "change" "component_change" NOT NULL,
    "paths" TEXT[],

    CONSTRAINT "release_components_pkey" PRIMARY KEY ("release_id","type","full_name")
);

-- CreateIndex
CREATE INDEX "releases_tenant_id_id_idx" ON "releases"("tenant_id", "id" DESC);

-- CreateIndex
CREATE INDEX "releases_project_id_id_idx" ON "releases"("project_id", "id" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "releases_id_tenant_id_key" ON "releases"("id", "tenant_id");

-- CreateIndex
CREATE INDEX "release_components_release_id_change_idx" ON "release_components"("release_id", "change");

-- CreateIndex
CREATE INDEX "release_components_tenant_id_idx" ON "release_components"("tenant_id");

-- AddForeignKey
ALTER TABLE "releases" ADD CONSTRAINT "releases_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "releases" ADD CONSTRAINT "releases_project_id_tenant_id_fkey" FOREIGN KEY ("project_id", "tenant_id") REFERENCES "projects"("id", "tenant_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "releases" ADD CONSTRAINT "releases_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "release_components" ADD CONSTRAINT "release_components_release_id_tenant_id_fkey" FOREIGN KEY ("release_id", "tenant_id") REFERENCES "releases"("id", "tenant_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Row-level security and grants.
-- Deploys (the app's own, or reported by CI) move the project's last deployed commit.
GRANT UPDATE ("last_deployed_commit_sha", "last_deployed_at") ON "projects" TO sfdh_app;

ALTER TABLE "releases" ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "releases"
  USING ("tenant_id" = app_current_tenant_id())
  WITH CHECK ("tenant_id" = app_current_tenant_id());
-- Releases are kept for the audit trail: never deleted, and their project and branch never change.
GRANT SELECT, INSERT, UPDATE (
  "state", "head_sha", "base_sha", "base_source", "manifest_status", "manifest_generation",
  "manifest_error", "manifest_built_at", "component_count", "deleted_count", "unresolved_files",
  "unresolved_count", "source_api_version", "updated_at"
) ON "releases" TO sfdh_app;

ALTER TABLE "release_components" ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "release_components"
  USING ("tenant_id" = app_current_tenant_id())
  WITH CHECK ("tenant_id" = app_current_tenant_id());
-- A successful build replaces the release's components as a whole.
GRANT SELECT, INSERT, DELETE ON "release_components" TO sfdh_app;
