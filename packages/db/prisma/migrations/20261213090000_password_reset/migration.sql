-- Password reset links issued by an admin (or the runbook command). Only the token's SHA-256 is
-- stored; issuing a new link overwrites it.
ALTER TABLE "users"
  ADD COLUMN "password_reset_token_hash" TEXT,
  ADD COLUMN "password_reset_expires_at" TIMESTAMPTZ(3),
  ADD COLUMN "password_reset_failures" INTEGER NOT NULL DEFAULT 0;

CREATE UNIQUE INDEX "users_password_reset_token_hash_key" ON "users"("password_reset_token_hash");

-- The person opening a reset link is not signed in, so the tenant is not known yet: look it up
-- by token hash, the same way invitation acceptance does.
CREATE FUNCTION auth_find_password_reset_tenant(p_token_hash text)
  RETURNS TABLE (tenant_id uuid)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
  AS $$ SELECT u.tenant_id FROM users u WHERE u.password_reset_token_hash = p_token_hash $$;

REVOKE ALL ON FUNCTION auth_find_password_reset_tenant(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION auth_find_password_reset_tenant(text) TO sfdh_app;
