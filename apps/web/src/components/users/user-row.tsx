import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { KeyRound, LogOut, RotateCcw, Send } from "lucide-react";
import { ApiErrorPanel } from "@/components/api-error-panel";
import { Button } from "@/components/ui/button";
import { TableCell, TableRow } from "@/components/ui/table";
import { Dialog, DialogContent, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { RoleSelect } from "./role-select";
import {
  changeUserRole,
  resetUserMfa,
  signOutUser,
  inviteUser,
  type WorkspaceUser,
} from "@/lib/users-api";
import { canIssuePasswordReset, issueResetLink } from "@/lib/password-reset-api";

export type UserLink = {
  kind: "invitation" | "reset";
  email: string;
  url: string;
  expiresAt: string;
  delivery?: "queued" | "not_queued";
};
export function UserRow({
  user,
  permissions,
  onLink,
}: {
  user: WorkspaceUser;
  permissions: string[];
  onLink: (link: UserLink | undefined) => void;
}) {
  const client = useQueryClient();
  const [confirm, setConfirm] = useState<"sign-out" | "mfa" | null>(null);
  const [error, setError] = useState<unknown>();
  const [message, setMessage] = useState("");
  const action = useMutation({
    mutationFn: async (
      command:
        | { type: "role"; role: WorkspaceUser["role"] }
        | { type: "sign-out" | "mfa" | "reset" | "resend" },
    ) => {
      setError(undefined);
      setMessage("");
      if (command.type === "role") {
        await changeUserRole(user.id, command.role);
        return "Role updated.";
      }
      if (command.type === "sign-out") {
        const result = await signOutUser(user.id);
        return `${result.revokedSessions} ${result.revokedSessions === 1 ? "session" : "sessions"} ended.`;
      }
      if (command.type === "mfa") {
        await resetUserMfa(user.id);
        return "MFA reset. Ask the user to sign in and set up their authenticator straight away.";
      }
      onLink(undefined);
      if (command.type === "reset") {
        const result = await issueResetLink(user.id);
        onLink({
          kind: "reset",
          email: user.email,
          url: result.resetUrl,
          expiresAt: result.expiresAt,
        });
        return "Password reset link created.";
      }
      const result = await inviteUser({ email: user.email, role: user.role });
      onLink({
        kind: "invitation",
        email: result.user.email,
        url: result.inviteUrl,
        expiresAt: result.expiresAt,
        delivery: result.email,
      });
      return "Invitation replaced. The previous link no longer works.";
    },
    gcTime: 0,
    onSuccess: (message) => {
      setMessage(message);
      setConfirm(null);
      action.reset();
      void client.invalidateQueries({ queryKey: ["users"] });
      void client.invalidateQueries({ queryKey: ["me"] });
    },
    onError: (error) => {
      setError(error);
      action.reset();
    },
  });
  const manage = permissions.includes("users.manage");
  return (
    <>
      <TableRow>
        <TableCell className="min-w-48">
          <p className="font-medium">{user.name ?? user.email}</p>
          {user.name && <p className="text-xs text-muted-foreground">{user.email}</p>}
        </TableCell>
        <TableCell>
          {manage ? (
            <RoleSelect
              value={user.role}
              label={`Role for ${user.email}`}
              disabled={action.isPending}
              onChange={(role) => action.mutate({ type: "role", role })}
            />
          ) : (
            user.role.replaceAll("_", " ")
          )}
        </TableCell>
        <TableCell>
          <p className="capitalize">{user.status}</p>
          {user.status === "invited" && (
            <p className="mt-1 text-xs text-muted-foreground">
              Expires {user.inviteExpiresAt ? new Date(user.inviteExpiresAt).toLocaleString() : "—"}
            </p>
          )}
        </TableCell>
        <TableCell className="whitespace-nowrap">
          {user.mfaEnabled ? "Set up" : "Not set up"}
        </TableCell>
        <TableCell className="whitespace-nowrap">
          {user.lastLoginAt ? new Date(user.lastLoginAt).toLocaleString() : "Never"}
        </TableCell>
        {manage && (
          <TableCell>
            <div className="flex min-w-52 flex-wrap gap-2 2xl:flex-nowrap">
              {user.status === "invited" ? (
                <Button
                  size="sm"
                  variant="outline"
                  disabled={action.isPending}
                  onClick={() => action.mutate({ type: "resend" })}
                >
                  <Send />
                  Send again
                </Button>
              ) : (
                <>
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={!canIssuePasswordReset(permissions, user.status) || action.isPending}
                    onClick={() => action.mutate({ type: "reset" })}
                  >
                    <KeyRound />
                    Reset password
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={action.isPending}
                    onClick={() => {
                      setError(undefined);
                      setConfirm("sign-out");
                    }}
                  >
                    <LogOut />
                    Sign out everywhere
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={action.isPending}
                    onClick={() => {
                      setError(undefined);
                      setConfirm("mfa");
                    }}
                  >
                    <RotateCcw />
                    Reset MFA
                  </Button>
                </>
              )}
            </div>
          </TableCell>
        )}
      </TableRow>
      {((error != null && !confirm) || message) && (
        <TableRow>
          <TableCell colSpan={manage ? 6 : 5}>
            {error != null && !confirm ? (
              <ApiErrorPanel error={error} onRetry={() => setError(undefined)} retrying={false} />
            ) : (
              <p role="status" className="text-sm text-success">
                {message}
              </p>
            )}
          </TableCell>
        </TableRow>
      )}
      <Dialog
        open={confirm !== null}
        onOpenChange={(open) => {
          if (!open && !action.isPending) setConfirm(null);
        }}
      >
        <DialogContent className="max-h-[90dvh] overflow-y-auto">
          <DialogTitle>{confirm === "mfa" ? "Reset MFA" : "Sign out everywhere"}</DialogTitle>
          <DialogDescription>
            {confirm === "mfa"
              ? `All sessions for ${user.email} will end. Their authenticator and recovery codes will stop working. They must sign in and set up a new authenticator app straight away.`
              : `All sessions for ${user.email} will end. They must sign in again in every browser.`}
          </DialogDescription>
          {error != null && (
            <ApiErrorPanel
              error={error}
              onRetry={() => setError(undefined)}
              retrying={action.isPending}
            />
          )}
          <div className="flex flex-wrap justify-end gap-2">
            <Button variant="outline" disabled={action.isPending} onClick={() => setConfirm(null)}>
              Cancel
            </Button>
            <Button
              variant="destructive"
              disabled={action.isPending}
              onClick={() => {
                if (confirm) action.mutate({ type: confirm === "mfa" ? "mfa" : "sign-out" });
              }}
            >
              {action.isPending ? "Working…" : "Confirm"}
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
