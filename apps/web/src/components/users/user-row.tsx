import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import {
  FolderKanban,
  KeyRound,
  LogOut,
  MoreHorizontal,
  RotateCcw,
  Send,
  ShieldCheck,
  UserRoundCheck,
  UserRoundX,
  X,
} from "lucide-react";
import { ApiErrorPanel } from "@/components/feedback/api-error-panel";
import { Button } from "@/components/ui/button";
import { StatusIndicator } from "@/components/ui/status-indicator";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { TableCell, TableRow } from "@/components/ui/table";
import { Dialog, DialogContent, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { RoleSelect } from "./role-select";
import { ProjectAccessDialog } from "./project-access-dialog";
import {
  changeUserRole,
  resetUserMfa,
  signOutUser,
  inviteUser,
  deactivateUser,
  reactivateUser,
  cancelUserInvitation,
  projectAccessSummary,
  userLifecycleAction,
  type UserLifecycleAction,
  type WorkspaceUser,
} from "@/lib/users-api";
import { canIssuePasswordReset, issueResetLink } from "@/lib/password-reset-api";
import { SuccessNotice } from "@/components/feedback/success-notice";
import { StackedCell, StackedTable } from "@/components/layout/stacked-table";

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
  const [confirm, setConfirm] = useState<"role" | "sign-out" | "mfa" | UserLifecycleAction | null>(
    null,
  );
  const [selectedRole, setSelectedRole] = useState(user.role);
  const [editingProjects, setEditingProjects] = useState(false);
  const [error, setError] = useState<unknown>();
  const [message, setMessage] = useState("");
  const action = useMutation({
    mutationFn: async (
      command:
        | { type: "role"; role: WorkspaceUser["role"] }
        | { type: "sign-out" | "mfa" | "reset" | "resend" | UserLifecycleAction },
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
      if (command.type === "deactivate") {
        await deactivateUser(user.id);
        onLink(undefined);
        return "User deactivated. All sessions have ended and open password reset links are cancelled.";
      }
      if (command.type === "reactivate") {
        await reactivateUser(user.id);
        return "User reactivated. They can sign in with their existing credentials or receive a new password reset link.";
      }
      if (command.type === "cancel-invitation") {
        await cancelUserInvitation(user.id);
        onLink(undefined);
        return "Invitation cancelled.";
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
      void client.invalidateQueries({ queryKey: ["audit-events"] });
    },
    onError: (error) => {
      setError(error);
      action.reset();
    },
  });
  const manage = permissions.includes("users.manage");
  const projects = projectAccessSummary(user);
  const lifecycle = userLifecycleAction(permissions, user.status);
  const lifecycleLabel =
    lifecycle === "deactivate"
      ? "Deactivate"
      : lifecycle === "reactivate"
        ? "Reactivate"
        : "Cancel invitation";
  const confirmationTitle =
    confirm === "role"
      ? "Update role"
      : confirm === "mfa"
        ? "Reset MFA"
        : confirm === "sign-out"
          ? "Sign out everywhere"
          : confirm === "deactivate"
            ? "Deactivate user"
            : confirm === "reactivate"
              ? "Reactivate user"
              : "Cancel invitation";
  const confirmationDescription =
    confirm === "role"
      ? `Choose the workspace role for ${user.email}.`
      : confirm === "mfa"
        ? `All sessions for ${user.email} will end. Their authenticator and recovery codes will stop working. They must sign in and set up a new authenticator app straight away.`
        : confirm === "sign-out"
          ? `All sessions for ${user.email} will end. They must sign in again in every browser.`
          : confirm === "deactivate"
            ? `${user.email} will lose access immediately. All sessions will end and open password reset links will stop working permanently. Their role, sign-in credentials and history are kept.`
            : confirm === "reactivate"
              ? `${user.email} can sign in again with their existing password and authenticator, or single sign-on. Ended sessions and cancelled reset links will not be restored.`
              : `The invitation for ${user.email} will stop working and they will disappear from the users list. You can invite this email again with a new link.`;
  return (
    <>
      <TableRow>
        <StackedCell className="min-w-48">
          <p className="font-medium">{user.name ?? user.email}</p>
          {user.name && <p className="text-xs text-muted-foreground">{user.email}</p>}
        </StackedCell>
        <StackedCell label="Role" className="whitespace-nowrap">
          {user.role.replaceAll("_", " ")}
        </StackedCell>
        <StackedCell label="Projects" className="max-w-72">
          <span className={projects.all ? "text-muted-foreground" : "break-words"}>
            {projects.text}
          </span>
        </StackedCell>
        <StackedCell label="Status">
          <StatusIndicator
            className="capitalize"
            tone={
              user.status === "active"
                ? "success"
                : user.status === "disabled"
                  ? "danger"
                  : "warning"
            }
          >
            {user.status === "disabled" ? "Inactive" : user.status}
          </StatusIndicator>
          {user.status === "invited" && (
            <p className="mt-1 text-xs text-muted-foreground">
              Expires {user.inviteExpiresAt ? new Date(user.inviteExpiresAt).toLocaleString() : "—"}
            </p>
          )}
        </StackedCell>
        <StackedCell label="MFA" className="whitespace-nowrap">
          <StatusIndicator
            tone={user.mfaEnabled ? "success" : user.hasPassword ? "warning" : "neutral"}
          >
            {user.mfaEnabled ? "Set up" : "Not set up"}
          </StatusIndicator>
        </StackedCell>
        <StackedCell label="Last sign-in" className="whitespace-nowrap">
          {user.lastLoginAt ? new Date(user.lastLoginAt).toLocaleString() : "Never"}
        </StackedCell>
        {manage && (
          <StackedCell actions className="w-16 text-right">
            <DropdownMenu>
              <Tooltip>
                <TooltipTrigger asChild>
                  <DropdownMenuTrigger asChild>
                    <Button
                      size="icon"
                      variant="ghost"
                      className="size-10 shrink-0"
                      aria-label={`Actions for ${user.email}`}
                      disabled={action.isPending}
                    >
                      <MoreHorizontal />
                    </Button>
                  </DropdownMenuTrigger>
                </TooltipTrigger>
                <TooltipContent>User actions</TooltipContent>
              </Tooltip>
              <DropdownMenuContent
                align="end"
                className="w-56 max-w-[calc(100vw-2rem)] [&_[role=menuitem]]:min-h-10"
              >
                <DropdownMenuItem
                  disabled={action.isPending}
                  onSelect={() => {
                    setError(undefined);
                    setSelectedRole(user.role);
                    setConfirm("role");
                  }}
                >
                  <ShieldCheck />
                  Update role
                </DropdownMenuItem>
                <DropdownMenuItem
                  disabled={action.isPending}
                  onSelect={() => {
                    setError(undefined);
                    setMessage("");
                    setEditingProjects(true);
                  }}
                >
                  <FolderKanban />
                  Projects and roles
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                {user.status === "invited" ? (
                  <DropdownMenuItem
                    disabled={action.isPending}
                    onSelect={() => action.mutate({ type: "resend" })}
                  >
                    <Send />
                    Send again
                  </DropdownMenuItem>
                ) : user.status === "active" ? (
                  <>
                    <DropdownMenuItem
                      disabled={
                        !canIssuePasswordReset(permissions, user.status) || action.isPending
                      }
                      onSelect={() => action.mutate({ type: "reset" })}
                    >
                      <KeyRound />
                      Reset password
                    </DropdownMenuItem>
                    <DropdownMenuItem
                      disabled={action.isPending}
                      onSelect={() => {
                        setError(undefined);
                        setConfirm("sign-out");
                      }}
                    >
                      <LogOut />
                      Sign out everywhere
                    </DropdownMenuItem>
                    <DropdownMenuItem
                      disabled={action.isPending}
                      onSelect={() => {
                        setError(undefined);
                        setConfirm("mfa");
                      }}
                    >
                      <RotateCcw />
                      Reset MFA
                    </DropdownMenuItem>
                  </>
                ) : null}
                {lifecycle && (
                  <>
                    {user.status !== "disabled" && <DropdownMenuSeparator />}
                    <DropdownMenuItem
                      className={
                        lifecycle === "reactivate"
                          ? undefined
                          : "text-destructive focus:bg-destructive/10 focus:text-destructive"
                      }
                      disabled={action.isPending}
                      onSelect={() => {
                        setError(undefined);
                        setConfirm(lifecycle);
                      }}
                    >
                      {lifecycle === "deactivate" ? (
                        <UserRoundX />
                      ) : lifecycle === "reactivate" ? (
                        <UserRoundCheck />
                      ) : (
                        <X />
                      )}
                      {lifecycleLabel}
                    </DropdownMenuItem>
                  </>
                )}
              </DropdownMenuContent>
            </DropdownMenu>
          </StackedCell>
        )}
      </TableRow>
      {((error != null && !confirm) || message) && (
        <TableRow>
          <TableCell colSpan={manage ? 7 : 6}>
            {error != null && !confirm ? (
              <ApiErrorPanel error={error} onRetry={() => setError(undefined)} retrying={false} />
            ) : (
              <SuccessNotice>{message}</SuccessNotice>
            )}
          </TableCell>
        </TableRow>
      )}
      {editingProjects && (
        <ProjectAccessDialog
          user={user}
          onClose={() => setEditingProjects(false)}
          onSaved={(text) => {
            setEditingProjects(false);
            setMessage(text);
          }}
        />
      )}
      <Dialog
        open={confirm !== null}
        onOpenChange={(open) => {
          if (!open && !action.isPending) setConfirm(null);
        }}
      >
        <DialogContent className="max-h-[90dvh] overflow-y-auto">
          <DialogTitle>{confirmationTitle}</DialogTitle>
          <DialogDescription>{confirmationDescription}</DialogDescription>
          {confirm === "role" && (
            <RoleSelect
              value={selectedRole}
              label={`Role for ${user.email}`}
              disabled={action.isPending}
              onChange={setSelectedRole}
            />
          )}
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
              variant={confirm === "reactivate" || confirm === "role" ? "default" : "destructive"}
              disabled={action.isPending || (confirm === "role" && selectedRole === user.role)}
              onClick={() => {
                if (confirm === "role") action.mutate({ type: "role", role: selectedRole });
                else if (confirm) action.mutate({ type: confirm });
              }}
            >
              {action.isPending ? "Working…" : confirm === "role" ? "Save role" : "Confirm"}
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
