-- Roles per project: an admin can limit a user to selected projects, with a role in each. Users
-- with project_scoped = false keep their workspace role in every project, as before.

-- CreateEnum
CREATE TYPE "project_role" AS ENUM ('release_manager', 'developer', 'viewer');

-- AlterTable
ALTER TABLE "users" ADD COLUMN "project_scoped" BOOLEAN NOT NULL DEFAULT false,
  -- Admins always have access to every project.
  ADD CONSTRAINT "users_admin_not_project_scoped" CHECK (NOT ("project_scoped" AND "role" = 'admin'));

-- CreateTable
CREATE TABLE "project_memberships" (
    "tenant_id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "role" "project_role" NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "project_memberships_pkey" PRIMARY KEY ("user_id","project_id")
);

-- CreateIndex
CREATE UNIQUE INDEX "users_id_tenant_id_key" ON "users"("id", "tenant_id");

-- CreateIndex
CREATE INDEX "project_memberships_project_id_idx" ON "project_memberships"("project_id");

-- CreateIndex
CREATE INDEX "project_memberships_tenant_id_idx" ON "project_memberships"("tenant_id");

-- AddForeignKey
ALTER TABLE "project_memberships" ADD CONSTRAINT "project_memberships_project_id_tenant_id_fkey" FOREIGN KEY ("project_id", "tenant_id") REFERENCES "projects"("id", "tenant_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "project_memberships" ADD CONSTRAINT "project_memberships_user_id_tenant_id_fkey" FOREIGN KEY ("user_id", "tenant_id") REFERENCES "users"("id", "tenant_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Row-level security and grants. Saving a user's projects replaces their list.
ALTER TABLE "project_memberships" ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "project_memberships"
  USING ("tenant_id" = app_current_tenant_id())
  WITH CHECK ("tenant_id" = app_current_tenant_id());
GRANT SELECT, INSERT, DELETE ON "project_memberships" TO sfdh_app;

-- Authentication returns project_scoped with the user, so the permission guard needs no extra
-- query for users who are not limited to selected projects. A function's result columns can only
-- change by dropping it.
DROP FUNCTION auth_find_user_by_id(uuid);
DROP FUNCTION auth_find_users_by_email(text);
DROP FUNCTION auth_find_session(text);

CREATE FUNCTION auth_find_user_by_id(p_user_id uuid)
  RETURNS TABLE (id uuid, tenant_id uuid, email text, role "role", status "user_status", project_scoped boolean)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
  AS $$ SELECT u.id, u.tenant_id, u.email, u.role, u.status, u.project_scoped FROM users u WHERE u.id = p_user_id $$;

CREATE FUNCTION auth_find_users_by_email(p_email text)
  RETURNS TABLE (id uuid, tenant_id uuid, email text, role "role", status "user_status", project_scoped boolean)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
  AS $$ SELECT u.id, u.tenant_id, u.email, u.role, u.status, u.project_scoped FROM users u WHERE u.email = lower(p_email) $$;

CREATE FUNCTION auth_find_session(p_token_hash text)
  RETURNS TABLE (
    session_id uuid, tenant_id uuid, user_id uuid, mfa_pending boolean,
    created_at timestamptz, last_seen_at timestamptz, expires_at timestamptz, revoked_at timestamptz,
    email text, role "role", status "user_status", project_scoped boolean
  )
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
  AS $$
    SELECT s.id, s.tenant_id, s.user_id, s.mfa_pending,
           s.created_at, s.last_seen_at, s.expires_at, s.revoked_at,
           u.email, u.role, u.status, u.project_scoped
    FROM sessions s JOIN users u ON u.id = s.user_id AND u.tenant_id = s.tenant_id
    WHERE s.token_hash = p_token_hash
  $$;

REVOKE ALL ON FUNCTION auth_find_user_by_id(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION auth_find_users_by_email(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION auth_find_session(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION auth_find_user_by_id(uuid) TO sfdh_app;
GRANT EXECUTE ON FUNCTION auth_find_users_by_email(text) TO sfdh_app;
GRANT EXECUTE ON FUNCTION auth_find_session(text) TO sfdh_app;
