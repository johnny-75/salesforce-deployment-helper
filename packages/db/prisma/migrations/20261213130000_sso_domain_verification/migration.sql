-- Email domain ownership for SSO. A domain claimed by a workspace stays pending until the
-- workspace publishes a DNS TXT record; only verified domains route sign-in or count for SSO
-- enforcement. Several workspaces may hold pending claims; the first to verify wins.
--
-- Existing domains become pending, so production starts clean. Staging grandfathers its
-- domains with `sfdh-db grandfather-sso-domains --staging` (see the deployment runbook).

-- CreateEnum
CREATE TYPE "sso_domain_status" AS ENUM ('pending', 'verified');

-- CreateEnum
CREATE TYPE "sso_domain_check_result" AS ENUM ('found', 'missing', 'lookup_failed');

-- The domain was the primary key (one owner, first come first served). It becomes a claim row.
ALTER TABLE "sso_domains" DROP CONSTRAINT "sso_domains_pkey";

ALTER TABLE "sso_domains"
  ADD COLUMN "id" UUID,
  ADD COLUMN "status" "sso_domain_status" NOT NULL DEFAULT 'pending',
  ADD COLUMN "verification_token" TEXT,
  ADD COLUMN "verified_at" TIMESTAMPTZ(3),
  ADD COLUMN "last_checked_at" TIMESTAMPTZ(3),
  ADD COLUMN "last_check_result" "sso_domain_check_result",
  ADD COLUMN "record_missing_since" TIMESTAMPTZ(3),
  ADD COLUMN "verification_lost_at" TIMESTAMPTZ(3);

-- Backfill: 64 random hex characters per existing claim (the API derives tokens for new ones).
UPDATE "sso_domains"
SET "id" = gen_random_uuid(),
    "verification_token" = replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', '');

ALTER TABLE "sso_domains"
  ALTER COLUMN "id" SET NOT NULL,
  ALTER COLUMN "verification_token" SET NOT NULL,
  ADD CONSTRAINT "sso_domains_pkey" PRIMARY KEY ("id");

-- CreateIndex
CREATE UNIQUE INDEX "sso_domains_tenant_id_domain_key" ON "sso_domains"("tenant_id", "domain");

-- CreateIndex
CREATE INDEX "sso_domains_domain_idx" ON "sso_domains"("domain");

-- One verified claim per domain across all workspaces: the race between two workspaces verifying
-- at the same moment is settled here.
CREATE UNIQUE INDEX "sso_domains_verified_domain_key" ON "sso_domains"("domain") WHERE "status" = 'verified';

-- The worker records check results and changes the status; nothing else on a claim changes.
GRANT UPDATE ("status", "verified_at", "last_checked_at", "last_check_result",
              "record_missing_since", "verification_lost_at") ON "sso_domains" TO sfdh_app;

-- Sign-in discovery ignores pending claims.
CREATE OR REPLACE FUNCTION auth_find_sso_domain(p_domain text)
  RETURNS TABLE (tenant_id uuid, connection_id uuid)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
  AS $$
    SELECT d.tenant_id, d.connection_id FROM sso_domains d
    WHERE d.domain = lower(p_domain) AND d.status = 'verified'
  $$;

-- Adding a domain another workspace has already verified is refused. Answers yes or no only, so
-- an admin cannot learn which workspace owns it.
CREATE FUNCTION sso_domain_verified_elsewhere(p_domain text, p_tenant_id uuid)
  RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
  AS $$
    SELECT EXISTS (
      SELECT 1 FROM sso_domains d
      WHERE d.domain = lower(p_domain) AND d.status = 'verified' AND d.tenant_id <> p_tenant_id
    )
  $$;

-- The hourly re-check runs for every workspace's domains, so it lists them before it knows any
-- one tenant. Each check then reads and updates its claim inside Database.withTenant under RLS.
CREATE FUNCTION jobs_list_sso_domains()
  RETURNS TABLE (id uuid, tenant_id uuid, domain text, status "sso_domain_status")
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
  AS $$ SELECT d.id, d.tenant_id, d.domain, d.status FROM sso_domains d ORDER BY d.created_at $$;

-- When one workspace verifies a domain, the worker removes the other workspaces' claims on it.
CREATE FUNCTION jobs_list_sso_domain_claims(p_domain text)
  RETURNS TABLE (id uuid, tenant_id uuid, status "sso_domain_status")
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
  AS $$ SELECT d.id, d.tenant_id, d.status FROM sso_domains d WHERE d.domain = lower(p_domain) $$;

REVOKE ALL ON FUNCTION sso_domain_verified_elsewhere(text, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION jobs_list_sso_domains() FROM PUBLIC;
REVOKE ALL ON FUNCTION jobs_list_sso_domain_claims(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION sso_domain_verified_elsewhere(text, uuid) TO sfdh_app;
GRANT EXECUTE ON FUNCTION jobs_list_sso_domains() TO sfdh_app;
GRANT EXECUTE ON FUNCTION jobs_list_sso_domain_claims(text) TO sfdh_app;
