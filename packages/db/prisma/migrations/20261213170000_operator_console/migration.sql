-- Operator console: platform staff create workspaces and, in an emergency, recover a workspace's
-- admin access. Operators live outside every workspace: none of these tables has a tenant_id, and
-- the app role can never create an operator (only `sfdh-db create-operator`, as the schema owner).

-- An operator action written to a workspace's audit log.
ALTER TYPE "audit_actor_type" ADD VALUE 'operator';

-- CreateTable
CREATE TABLE "operators" (
    "id" UUID NOT NULL,
    "email" TEXT NOT NULL,
    "name" TEXT,
    "password_hash" TEXT,
    "mfa_secret" TEXT,
    "mfa_enabled_at" TIMESTAMPTZ(3),
    "mfa_last_step" BIGINT,
    "failed_logins" INTEGER NOT NULL DEFAULT 0,
    "locked_until" TIMESTAMPTZ(3),
    "setup_token_hash" TEXT,
    "setup_expires_at" TIMESTAMPTZ(3),
    "last_login_at" TIMESTAMPTZ(3),
    "disabled_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "operators_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "operator_sessions" (
    "id" UUID NOT NULL,
    "operator_id" UUID NOT NULL,
    "token_hash" TEXT NOT NULL,
    "mfa_pending" BOOLEAN NOT NULL DEFAULT false,
    "ip" TEXT,
    "user_agent" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "last_seen_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expires_at" TIMESTAMPTZ(3) NOT NULL,
    "revoked_at" TIMESTAMPTZ(3),

    CONSTRAINT "operator_sessions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "operator_audit_events" (
    "id" UUID NOT NULL,
    "action" TEXT NOT NULL,
    "operator_id" UUID,
    "operator_email" TEXT,
    "target_type" TEXT,
    "target_id" TEXT,
    "target_label" TEXT,
    "metadata" JSONB,
    "ip" TEXT,
    "user_agent" TEXT,
    "request_id" TEXT,
    "occurred_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "operator_audit_events_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "operators_email_key" ON "operators"("email");

-- CreateIndex
CREATE UNIQUE INDEX "operators_setup_token_hash_key" ON "operators"("setup_token_hash");

-- CreateIndex
CREATE UNIQUE INDEX "operator_sessions_token_hash_key" ON "operator_sessions"("token_hash");

-- CreateIndex
CREATE INDEX "operator_sessions_operator_id_idx" ON "operator_sessions"("operator_id");

-- CreateIndex
CREATE INDEX "operator_audit_events_occurred_at_id_idx" ON "operator_audit_events"("occurred_at" DESC, "id" DESC);

-- CreateIndex
CREATE INDEX "operator_audit_events_target_type_target_id_idx" ON "operator_audit_events"("target_type", "target_id");

-- AddForeignKey
ALTER TABLE "operator_sessions" ADD CONSTRAINT "operator_sessions_operator_id_fkey" FOREIGN KEY ("operator_id") REFERENCES "operators"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- =====================================================================================
-- Grants. Customer requests never touch these tables: only the operator guard and the
-- operator console's services read them.
-- =====================================================================================

-- No INSERT or DELETE: operators are created and disabled by the `sfdh-db` command as the schema
-- owner. Sign-in only maintains credentials, MFA and lockout.
GRANT SELECT ON "operators" TO sfdh_app;
GRANT UPDATE ("password_hash", "mfa_secret", "mfa_enabled_at", "mfa_last_step", "failed_logins",
              "locked_until", "setup_token_hash", "setup_expires_at", "last_login_at", "updated_at")
  ON "operators" TO sfdh_app;

-- Revoked, never deleted, like customer sessions.
GRANT SELECT, INSERT, UPDATE ("last_seen_at", "mfa_pending", "revoked_at") ON "operator_sessions" TO sfdh_app;

-- Append-only, with the database clock, exactly like audit_events.
GRANT SELECT, INSERT ON "operator_audit_events" TO sfdh_app;

CREATE TRIGGER operator_audit_events_stamp_time
  BEFORE INSERT ON "operator_audit_events"
  FOR EACH ROW EXECUTE FUNCTION audit_stamp_time();
CREATE TRIGGER operator_audit_events_append_only
  BEFORE UPDATE OR DELETE ON "operator_audit_events"
  FOR EACH ROW EXECUTE FUNCTION audit_refuse_change();
CREATE TRIGGER operator_audit_events_no_truncate
  BEFORE TRUNCATE ON "operator_audit_events"
  FOR EACH STATEMENT EXECUTE FUNCTION audit_refuse_change();

-- =====================================================================================
-- Creating a workspace. The app role has no INSERT on tenants; this function is the one narrow
-- way in. It only creates the tenant the calling transaction is already scoped to
-- (Database.createTenant sets app.tenant_id first), so the first admin, the audit events and the
-- tenant itself commit or roll back together, all under RLS except this one insert.
-- =====================================================================================

CREATE FUNCTION operator_create_tenant(p_id uuid, p_name text, p_slug text)
  RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public
  AS $$
BEGIN
  IF p_id IS NULL OR p_id IS DISTINCT FROM app_current_tenant_id() THEN
    RAISE EXCEPTION 'operator_create_tenant: the transaction must be scoped to the new tenant'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  -- The API checks these too, with friendlier errors; the database has the last word.
  IF p_slug IS NULL OR p_slug !~ '^[a-z0-9](?:[a-z0-9-]{1,38})[a-z0-9]$' THEN
    RAISE EXCEPTION 'operator_create_tenant: invalid slug' USING ERRCODE = 'check_violation';
  END IF;
  IF p_name IS NULL OR length(btrim(p_name)) = 0 OR length(p_name) > 100 THEN
    RAISE EXCEPTION 'operator_create_tenant: invalid name' USING ERRCODE = 'check_violation';
  END IF;
  INSERT INTO tenants (id, name, slug, created_at, updated_at)
  VALUES (p_id, btrim(p_name), p_slug, now(), now());
END
$$;

-- The console's workspace list: details only (name, slug, user count, first admin), never
-- anything from inside a workspace. The first admin is the earliest admin user, who is the one
-- the console invited.
CREATE FUNCTION operator_list_tenants()
  RETURNS TABLE (
    tenant_id uuid, name text, slug text, created_at timestamptz, user_count bigint,
    first_admin_id uuid, first_admin_email text, first_admin_status "user_status",
    first_admin_invite_expires_at timestamptz
  )
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
  AS $$
    SELECT t.id, t.name, t.slug, t.created_at,
           (SELECT count(*) FROM users u WHERE u.tenant_id = t.id),
           fa.id, fa.email, fa.status, fa.invite_expires_at
    FROM tenants t
    LEFT JOIN LATERAL (
      SELECT u.id, u.email, u.status, u.invite_expires_at FROM users u
      WHERE u.tenant_id = t.id AND u.role = 'admin'
      ORDER BY u.created_at, u.id LIMIT 1
    ) fa ON true
    ORDER BY t.created_at DESC, t.id DESC
  $$;

REVOKE ALL ON FUNCTION operator_create_tenant(uuid, text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION operator_list_tenants() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION operator_create_tenant(uuid, text, text) TO sfdh_app;
GRANT EXECUTE ON FUNCTION operator_list_tenants() TO sfdh_app;
