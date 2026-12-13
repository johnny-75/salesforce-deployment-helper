-- An admin can cancel an invitation sent by mistake. The invited row is removed, so the person
-- disappears from the users list and inviting the same email later starts afresh.
--
-- Users who ever accepted stay forever: they are deactivated, never deleted, so releases,
-- approvals and audit history keep pointing at them. The restrictive policy below makes the
-- database enforce that: the app role can delete only rows that are still `invited`.

GRANT DELETE ON "users" TO sfdh_app;

CREATE POLICY delete_only_invited ON "users"
  AS RESTRICTIVE
  FOR DELETE
  USING ("status" = 'invited');
