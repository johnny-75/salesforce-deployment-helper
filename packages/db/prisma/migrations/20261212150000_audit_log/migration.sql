-- CreateEnum
CREATE TYPE "audit_actor_type" AS ENUM ('user', 'system', 'api_token');

-- CreateTable
CREATE TABLE "audit_events" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "action" TEXT NOT NULL,
    "actor_type" "audit_actor_type" NOT NULL,
    "actor_id" UUID,
    "actor_email" TEXT,
    "target_type" TEXT,
    "target_id" TEXT,
    "target_label" TEXT,
    "before" JSONB,
    "after" JSONB,
    "metadata" JSONB,
    "ip" TEXT,
    "user_agent" TEXT,
    "request_id" TEXT,
    "occurred_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "audit_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "audit_exports" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "day" DATE NOT NULL,
    "object_key" TEXT NOT NULL,
    "manifest_key" TEXT NOT NULL,
    "event_count" INTEGER NOT NULL,
    "sha256" TEXT NOT NULL,
    "prev_chain_hash" TEXT NOT NULL,
    "chain_hash" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "audit_exports_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "audit_events_tenant_id_occurred_at_id_idx" ON "audit_events"("tenant_id", "occurred_at" DESC, "id" DESC);

-- CreateIndex
CREATE INDEX "audit_events_tenant_id_action_idx" ON "audit_events"("tenant_id", "action");

-- CreateIndex
CREATE INDEX "audit_events_tenant_id_actor_id_idx" ON "audit_events"("tenant_id", "actor_id");

-- CreateIndex
CREATE INDEX "audit_events_tenant_id_target_type_target_id_idx" ON "audit_events"("tenant_id", "target_type", "target_id");

-- CreateIndex
CREATE UNIQUE INDEX "audit_exports_tenant_id_day_key" ON "audit_exports"("tenant_id", "day");


-- =====================================================================================
-- Audit log: append-only
--
-- The app role may read and add events, never change or remove them. A trigger sets occurred_at
-- from the database clock, so no caller can back-date an event. The triggers below also stop the
-- schema owner, so history can only be removed by dropping a trigger on purpose.
-- =====================================================================================

CREATE FUNCTION audit_refuse_change() RETURNS trigger
  LANGUAGE plpgsql
  AS $$
BEGIN
  RAISE EXCEPTION '% is append-only: % is not allowed', TG_TABLE_NAME, TG_OP
    USING ERRCODE = 'insufficient_privilege';
END
$$;

ALTER TABLE "audit_events" ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "audit_events"
  USING ("tenant_id" = app_current_tenant_id())
  WITH CHECK ("tenant_id" = app_current_tenant_id());
GRANT SELECT, INSERT ON "audit_events" TO sfdh_app;

CREATE FUNCTION audit_stamp_time() RETURNS trigger
  LANGUAGE plpgsql
  AS $$
BEGIN
  NEW.occurred_at := now();
  RETURN NEW;
END
$$;

CREATE TRIGGER audit_events_stamp_time
  BEFORE INSERT ON "audit_events"
  FOR EACH ROW EXECUTE FUNCTION audit_stamp_time();

CREATE TRIGGER audit_events_append_only
  BEFORE UPDATE OR DELETE ON "audit_events"
  FOR EACH ROW EXECUTE FUNCTION audit_refuse_change();
CREATE TRIGGER audit_events_no_truncate
  BEFORE TRUNCATE ON "audit_events"
  FOR EACH STATEMENT EXECUTE FUNCTION audit_refuse_change();

-- The record of each daily export is append-only too: it holds the hash chain.
ALTER TABLE "audit_exports" ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "audit_exports"
  USING ("tenant_id" = app_current_tenant_id())
  WITH CHECK ("tenant_id" = app_current_tenant_id());
GRANT SELECT, INSERT ON "audit_exports" TO sfdh_app;

CREATE TRIGGER audit_exports_append_only
  BEFORE UPDATE OR DELETE ON "audit_exports"
  FOR EACH ROW EXECUTE FUNCTION audit_refuse_change();
CREATE TRIGGER audit_exports_no_truncate
  BEFORE TRUNCATE ON "audit_exports"
  FOR EACH STATEMENT EXECUTE FUNCTION audit_refuse_change();

-- The daily export job runs for every tenant, so it must list them before it knows any one.
-- It then reads each tenant's events inside Database.withTenant under RLS.
CREATE FUNCTION jobs_list_tenants()
  RETURNS TABLE (tenant_id uuid, created_at timestamptz)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
  AS $$ SELECT t.id, t.created_at FROM tenants t ORDER BY t.created_at $$;

REVOKE ALL ON FUNCTION jobs_list_tenants() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION jobs_list_tenants() TO sfdh_app;
