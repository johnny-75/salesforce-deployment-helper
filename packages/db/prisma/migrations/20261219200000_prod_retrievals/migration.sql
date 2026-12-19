-- Production retrievals: the production versions of a release's components, retrieved with the
-- Metadata API in batches of at most 10,000 components and stored encrypted in S3, plus who last
-- changed each component in production and when.

-- CreateEnum
CREATE TYPE "prod_retrieval_status" AS ENUM ('queued', 'retrieving', 'paused', 'ready', 'failed');

-- CreateEnum
CREATE TYPE "retrieve_batch_status" AS ENUM ('pending', 'retrieving', 'stored');

-- CreateTable
CREATE TABLE "prod_retrievals" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "release_id" UUID NOT NULL,
    "org_connection_id" UUID NOT NULL,
    "manifest_generation" INTEGER NOT NULL,
    "status" "prod_retrieval_status" NOT NULL DEFAULT 'queued',
    "api_version" TEXT NOT NULL,
    "component_count" INTEGER NOT NULL,
    "batch_count" INTEGER NOT NULL,
    "batches_stored" INTEGER NOT NULL DEFAULT 0,
    "in_prod_count" INTEGER NOT NULL DEFAULT 0,
    "not_in_prod_count" INTEGER NOT NULL DEFAULT 0,
    "unknown_count" INTEGER NOT NULL DEFAULT 0,
    "paused_reason" JSONB,
    "paused_at" TIMESTAMPTZ(3),
    "resume_at" TIMESTAMPTZ(3),
    "error" JSONB,
    "requested_by_id" UUID,
    "started_at" TIMESTAMPTZ(3),
    "finished_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "prod_retrievals_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "prod_retrieval_batches" (
    "tenant_id" UUID NOT NULL,
    "retrieval_id" UUID NOT NULL,
    "batch_index" INTEGER NOT NULL,
    "component_count" INTEGER NOT NULL,
    "status" "retrieve_batch_status" NOT NULL DEFAULT 'pending',
    "async_id" TEXT,
    "started_at" TIMESTAMPTZ(3),
    "stored_at" TIMESTAMPTZ(3),
    "object_key" TEXT,
    "sha256" TEXT,
    "size_bytes" INTEGER,

    CONSTRAINT "prod_retrieval_batches_pkey" PRIMARY KEY ("retrieval_id","batch_index")
);

-- CreateTable
CREATE TABLE "prod_retrieval_components" (
    "tenant_id" UUID NOT NULL,
    "retrieval_id" UUID NOT NULL,
    "type" TEXT NOT NULL,
    "full_name" TEXT NOT NULL,
    "in_prod" BOOLEAN,
    "last_modified_by_id" TEXT,
    "last_modified_by_name" TEXT,
    "last_modified_at" TIMESTAMPTZ(3),

    CONSTRAINT "prod_retrieval_components_pkey" PRIMARY KEY ("retrieval_id","type","full_name")
);

-- CreateIndex
CREATE INDEX "prod_retrievals_release_id_id_idx" ON "prod_retrievals"("release_id", "id" DESC);

-- CreateIndex
CREATE INDEX "prod_retrievals_tenant_id_idx" ON "prod_retrievals"("tenant_id");

-- CreateIndex
CREATE UNIQUE INDEX "prod_retrievals_id_tenant_id_key" ON "prod_retrievals"("id", "tenant_id");

-- CreateIndex
CREATE INDEX "prod_retrieval_batches_tenant_id_idx" ON "prod_retrieval_batches"("tenant_id");

-- CreateIndex
CREATE INDEX "prod_retrieval_components_tenant_id_idx" ON "prod_retrieval_components"("tenant_id");

-- AddForeignKey
ALTER TABLE "prod_retrievals" ADD CONSTRAINT "prod_retrievals_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "prod_retrievals" ADD CONSTRAINT "prod_retrievals_release_id_tenant_id_fkey" FOREIGN KEY ("release_id", "tenant_id") REFERENCES "releases"("id", "tenant_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "prod_retrievals" ADD CONSTRAINT "prod_retrievals_org_connection_id_tenant_id_fkey" FOREIGN KEY ("org_connection_id", "tenant_id") REFERENCES "org_connections"("id", "tenant_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "prod_retrievals" ADD CONSTRAINT "prod_retrievals_requested_by_id_fkey" FOREIGN KEY ("requested_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "prod_retrieval_batches" ADD CONSTRAINT "prod_retrieval_batches_retrieval_id_tenant_id_fkey" FOREIGN KEY ("retrieval_id", "tenant_id") REFERENCES "prod_retrievals"("id", "tenant_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "prod_retrieval_components" ADD CONSTRAINT "prod_retrieval_components_retrieval_id_tenant_id_fkey" FOREIGN KEY ("retrieval_id", "tenant_id") REFERENCES "prod_retrievals"("id", "tenant_id") ON DELETE CASCADE ON UPDATE CASCADE;


-- One active retrieval per release: two "Retrieve from production" clicks never start two.
CREATE UNIQUE INDEX "prod_retrievals_one_active_per_release"
  ON "prod_retrievals"("release_id") WHERE "status" IN ('queued', 'retrieving', 'paused');

ALTER TABLE "prod_retrieval_batches"
  ADD CONSTRAINT "prod_retrieval_batches_sha256_format" CHECK ("sha256" ~ '^[0-9a-f]{64}$');

-- Row-level security and grants.
ALTER TABLE "prod_retrievals" ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "prod_retrievals"
  USING ("tenant_id" = app_current_tenant_id())
  WITH CHECK ("tenant_id" = app_current_tenant_id());
-- Kept for the audit trail: never deleted, and the release, org and manifest never change.
GRANT SELECT, INSERT, UPDATE (
  "status", "batches_stored", "in_prod_count", "not_in_prod_count", "unknown_count",
  "paused_reason", "paused_at", "resume_at", "error", "started_at", "finished_at", "updated_at"
) ON "prod_retrievals" TO sfdh_app;

ALTER TABLE "prod_retrieval_batches" ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "prod_retrieval_batches"
  USING ("tenant_id" = app_current_tenant_id())
  WITH CHECK ("tenant_id" = app_current_tenant_id());
GRANT SELECT, INSERT, UPDATE (
  "status", "async_id", "started_at", "stored_at", "object_key", "sha256", "size_bytes"
) ON "prod_retrieval_batches" TO sfdh_app;

ALTER TABLE "prod_retrieval_components" ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "prod_retrieval_components"
  USING ("tenant_id" = app_current_tenant_id())
  WITH CHECK ("tenant_id" = app_current_tenant_id());
-- Written once per retrieval, when every batch is stored (a retried job writes them again).
GRANT SELECT, INSERT, DELETE ON "prod_retrieval_components" TO sfdh_app;
