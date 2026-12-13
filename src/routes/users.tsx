import { useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { KeyRound, X } from "lucide-react";
import { AppHeader } from "@/components/app-header";
import { ApiErrorPanel } from "@/components/api-error-panel";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  canIssuePasswordReset,
  issueResetLink,
  meQuery,
  usersQuery,
} from "@/lib/password-reset-api";

export const Route = createFileRoute("/users")({
  head: () => ({ meta: [{ title: "Users · Salesforce Prod Deployment Helper" }] }),
  component: UsersPage,
});

function UsersPage() {
  const me = useQuery(meQuery);
  const users = useQuery({ ...usersQuery, enabled: me.isSuccess });
  const [link, setLink] = useState<Awaited<ReturnType<typeof issueResetLink>>>();
  const [error, setError] = useState<unknown>();
  const reset = useMutation({
    mutationFn: issueResetLink,
    gcTime: 0,
    onSuccess: (value) => {
      setLink(value);
      reset.reset();
    },
    onError: (value) => {
      setError(value);
      reset.reset();
    },
  });
  const queryError = me.error ?? users.error;
  const permissions = me.data?.permissions ?? [];
  return (
    <div className="min-h-screen">
      <AppHeader />
      <main className="mx-auto max-w-5xl px-4 py-10 sm:px-8">
        <h1 className="text-3xl font-semibold">Users</h1>
        {me.data && <p className="mt-2 text-muted-foreground">{me.data.tenant.name}</p>}
        {queryError ? (
          <div className="mt-6">
            <ApiErrorPanel
              error={queryError}
              retrying={me.isFetching || users.isFetching}
              onRetry={() => void (me.isError ? me.refetch() : users.refetch())}
            />
          </div>
        ) : me.isPending || users.isPending ? (
          <p role="status" className="mt-6">
            Loading users…
          </p>
        ) : (
          <>
            {error != null && (
              <div className="mt-6">
                <ApiErrorPanel
                  error={error}
                  retrying={reset.isPending}
                  onRetry={() => setError(undefined)}
                />
              </div>
            )}
            {link && (
              <section className="my-6 border-y py-5" aria-label="Password reset link">
                <div className="flex items-center justify-between gap-3">
                  <h2 className="font-semibold">Reset link for {link.user.email}</h2>
                  <Button
                    variant="ghost"
                    size="icon"
                    aria-label="Dismiss reset link"
                    onClick={() => setLink(undefined)}
                  >
                    <X />
                  </Button>
                </div>
                <Label htmlFor="reset-link" className="mt-4 block">
                  One-time reset link
                </Label>
                <Input
                  id="reset-link"
                  className="mt-2"
                  readOnly
                  value={link.resetUrl}
                  onFocus={(e) => e.target.select()}
                />
                <p className="mt-2 text-sm text-muted-foreground">
                  Share only with this user over a trusted channel. Expires{" "}
                  {new Date(link.expiresAt).toLocaleString()}. Issuing another link cancels this
                  one.
                </p>
              </section>
            )}
            <div className="mt-6 rounded-lg border">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>User</TableHead>
                    <TableHead>Role</TableHead>
                    <TableHead>Status</TableHead>
                    {permissions.includes("users.manage") && <TableHead>Actions</TableHead>}
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {users.data?.users.map((user) => (
                    <TableRow key={user.id}>
                      <TableCell>
                        <p>{user.name ?? user.email}</p>
                        {user.name && <p className="text-xs text-muted-foreground">{user.email}</p>}
                      </TableCell>
                      <TableCell>{user.role.replaceAll("_", " ")}</TableCell>
                      <TableCell>{user.status}</TableCell>
                      {permissions.includes("users.manage") && (
                        <TableCell>
                          <Button
                            variant="outline"
                            size="sm"
                            disabled={
                              !canIssuePasswordReset(permissions, user.status) || reset.isPending
                            }
                            onClick={() => {
                              setLink(undefined);
                              setError(undefined);
                              reset.mutate(user.id);
                            }}
                          >
                            <KeyRound />
                            Reset password
                          </Button>
                        </TableCell>
                      )}
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
            {users.data?.users.length === 0 && (
              <p className="mt-6 text-muted-foreground">No users found.</p>
            )}
          </>
        )}
      </main>
    </div>
  );
}
