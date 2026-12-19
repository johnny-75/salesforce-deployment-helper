-- Connection health and disconnect: daily API requests left, a `disconnected` state for orgs that
-- projects still use, and an outbox of refresh tokens to revoke at Salesforce.

-- AlterEnum (the new value is only used after this migration commits)
ALTER TYPE "org_connection_status" ADD VALUE 'disconnected';

-- AlterTable
ALTER TABLE "org_connections"
    ALTER COLUMN "refresh_token_secret_id" DROP NOT NULL,
    ADD COLUMN "api_requests_max" INTEGER,
    ADD COLUMN "api_requests_remaining" INTEGER,
    ADD COLUMN "disconnected_at" TIMESTAMPTZ(3),
    ADD COLUMN "disconnected_by_id" UUID,
    -- Only a disconnected org has no token, and a disconnected org never keeps one.
    ADD CONSTRAINT "org_connections_token_unless_disconnected"
        CHECK (("status"::text = 'disconnected') = ("refresh_token_secret_id" IS NULL));

-- CreateTable
CREATE TABLE "org_token_revocations" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "secret_id" UUID NOT NULL,
    "org_connection_id" UUID NOT NULL,
    "sf_org_id" TEXT NOT NULL,
    "org_label" TEXT NOT NULL,
    "login_url" TEXT NOT NULL,
    "requested_by_id" UUID,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "last_error" JSONB,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "org_token_revocations_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "org_token_revocations_secret_id_key" ON "org_token_revocations"("secret_id");

-- CreateIndex
CREATE INDEX "org_token_revocations_tenant_id_idx" ON "org_token_revocations"("tenant_id");

-- AddForeignKey
ALTER TABLE "org_token_revocations" ADD CONSTRAINT "org_token_revocations_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "org_token_revocations" ADD CONSTRAINT "org_token_revocations_secret_id_fkey" FOREIGN KEY ("secret_id") REFERENCES "vault_secrets"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Row-level security and grants.
-- Disconnecting an org no project uses deletes its row.
GRANT DELETE ON "org_connections" TO sfdh_app;
GRANT UPDATE (
  "api_requests_max", "api_requests_remaining", "disconnected_at", "disconnected_by_id"
) ON "org_connections" TO sfdh_app;

ALTER TABLE "org_token_revocations" ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "org_token_revocations"
  USING ("tenant_id" = app_current_tenant_id())
  WITH CHECK ("tenant_id" = app_current_tenant_id());
GRANT SELECT, INSERT, DELETE, UPDATE ("attempts", "last_error", "updated_at")
  ON "org_token_revocations" TO sfdh_app;

-- The 6-hourly sweep runs for every workspace, so it lists the work before it knows any one
-- tenant. Each check or revocation then reads and updates its row inside withTenant under RLS.
CREATE FUNCTION jobs_list_org_connections()
  RETURNS TABLE (id uuid, tenant_id uuid)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
  AS $$ SELECT c.id, c.tenant_id FROM org_connections c
        WHERE c.refresh_token_secret_id IS NOT NULL ORDER BY c.last_checked_at NULLS FIRST $$;

CREATE FUNCTION jobs_list_org_token_revocations()
  RETURNS TABLE (id uuid, tenant_id uuid)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
  AS $$ SELECT r.id, r.tenant_id FROM org_token_revocations r ORDER BY r.created_at $$;

REVOKE ALL ON FUNCTION jobs_list_org_connections() FROM PUBLIC;
REVOKE ALL ON FUNCTION jobs_list_org_token_revocations() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION jobs_list_org_connections() TO sfdh_app;
GRANT EXECUTE ON FUNCTION jobs_list_org_token_revocations() TO sfdh_app;
