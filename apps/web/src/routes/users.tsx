import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { MailPlus, ShieldAlert, UserCheck, Users, X } from "lucide-react";
import { LoadingRows, Page, Panel, StatCard, StatGrid } from "@/components/layout/page";
import { ApiErrorPanel } from "@/components/feedback/api-error-panel";
import { CopyField } from "@/components/auth/copy-field";
import { Button } from "@/components/ui/button";
import { StackedTable } from "@/components/layout/stacked-table";
import { Table, TableBody, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { InviteForm } from "@/components/users/invite-form";
import { UserRow, type UserLink } from "@/components/users/user-row";
import { meQuery, usersQuery } from "@/lib/password-reset-api";
import { canManageUsers } from "@/lib/users-api";
import { pageHead } from "@/lib/page-head";

export const Route = createFileRoute("/users")({
  head: pageHead("Users"),
  component: UsersPage,
});
function UsersPage() {
  const me = useQuery(meQuery);
  const users = useQuery({ ...usersQuery, enabled: me.isSuccess });
  const [link, setLink] = useState<UserLink>();
  const permissions = me.data?.permissions ?? [];
  const manage = canManageUsers(permissions);
  const error = me.error ?? users.error;
  const list = users.data?.users ?? [];
  const noMfa = list.filter(
    (user) => user.status === "active" && user.hasPassword && !user.mfaEnabled,
  ).length;
  return (
    <Page
      title="Users"
      description={
        me.data
          ? `Everyone with access to ${me.data.tenant.name}, their role and how they sign in.`
          : undefined
      }
      actions={manage && <InviteForm onLink={setLink} />}
    >
      {error ? (
        <ApiErrorPanel
          error={error}
          retrying={me.isFetching || users.isFetching}
          onRetry={() => void (me.isError ? me.refetch() : users.refetch())}
        />
      ) : me.isPending || users.isPending ? (
        <LoadingRows label="Loading users" />
      ) : (
        <>
          <StatGrid>
            <StatCard label="Users" value={list.length} icon={Users} />
            <StatCard
              label="Active"
              value={list.filter((user) => user.status === "active").length}
              icon={UserCheck}
              tone="success"
            />
            <StatCard
              label="Invited"
              value={list.filter((user) => user.status === "invited").length}
              hint="Waiting to accept"
              icon={MailPlus}
            />
            <StatCard
              label="Without MFA"
              value={noMfa}
              hint="Active password users"
              icon={ShieldAlert}
              tone={noMfa > 0 ? "warning" : "default"}
            />
          </StatGrid>
          {link && (
            <section
              className="space-y-4 rounded-xl border border-primary/30 bg-accent/60 p-5"
              aria-label={link.kind === "invitation" ? "Invitation link" : "Password reset link"}
            >
              <div className="flex items-center justify-between gap-3">
                <h2 className="min-w-0 break-all font-semibold">
                  {link.kind === "invitation" ? "Invitation" : "Password reset"} for {link.email}
                </h2>
                <Button
                  variant="ghost"
                  size="icon"
                  aria-label="Dismiss link"
                  onClick={() => setLink(undefined)}
                >
                  <X />
                </Button>
              </div>
              {link.kind === "invitation" && (
                <p role="status" className="text-sm">
                  {link.delivery === "queued"
                    ? "The invitation email is queued for delivery."
                    : "The email could not be queued. Share this link with the user over a trusted channel."}
                </p>
              )}
              <CopyField
                key={link.url}
                label={
                  link.kind === "invitation" ? "One-time invitation link" : "One-time reset link"
                }
                value={link.url}
              />
              <p className="text-sm text-muted-foreground">
                This link cannot be shown again after you leave or dismiss it. Expires{" "}
                {new Date(link.expiresAt).toLocaleString()}. Sending another link cancels this one.
              </p>
            </section>
          )}
          <Panel flush aria-label="All users">
            <StackedTable>
              <TableHeader>
                <TableRow>
                  <TableHead>User</TableHead>
                  <TableHead>Role</TableHead>
                  <TableHead>Projects</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead>MFA</TableHead>
                  <TableHead>Last sign-in</TableHead>
                  {manage && <TableHead className="w-16 text-right">Actions</TableHead>}
                </TableRow>
              </TableHeader>
              <TableBody>
                {users.data?.users.map((user) => (
                  <UserRow key={user.id} user={user} permissions={permissions} onLink={setLink} />
                ))}
              </TableBody>
            </StackedTable>
            {list.length === 0 && <p className="p-5 text-muted-foreground">No users found.</p>}
          </Panel>
        </>
      )}
    </Page>
  );
}
