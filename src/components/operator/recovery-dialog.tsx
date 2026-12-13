import { useState, type FormEvent } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { KeyRound, MailPlus, TriangleAlert } from "lucide-react";
import { ApiErrorPanel } from "@/components/api-error-panel";
import { formatDateTime } from "@/components/releases/labels";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  CONFIRMATION_MIN,
  inviteReplacementAdmin,
  recoverAdminPassword,
  recoveryAdminsQuery,
  recoveryInvitationLink,
  recoveryResetLink,
  type OneTimeLink,
  type OperatorWorkspace,
} from "@/lib/operator-api";

type Command = { type: "reset"; userId: string } | { type: "invite"; email: string };

/**
 * Emergency admin recovery: the only way an operator touches a workspace's users. It needs a note
 * on how the request was confirmed, and offers exactly two actions.
 */
export function RecoveryDialog({
  workspace,
  onClose,
  onLink,
}: {
  workspace: OperatorWorkspace;
  onClose: () => void;
  onLink: (link: OneTimeLink) => void;
}) {
  const admins = useQuery(recoveryAdminsQuery(workspace.id));
  const [confirmation, setConfirmation] = useState("");
  const [email, setEmail] = useState("");
  const [error, setError] = useState<unknown>();
  const action = useMutation({
    mutationFn: async (command: Command) =>
      command.type === "reset"
        ? recoveryResetLink(
            workspace.slug,
            await recoverAdminPassword(workspace.id, { userId: command.userId, confirmation }),
          )
        : recoveryInvitationLink(
            workspace.slug,
            await inviteReplacementAdmin(workspace.id, { email: command.email, confirmation }),
          ),
    gcTime: 0,
    onSuccess: (link) => {
      action.reset();
      onLink(link);
      onClose();
    },
    onError: (value) => {
      setError(value);
      action.reset();
    },
  });
  const run = (command: Command) => {
    setError(undefined);
    action.mutate(command);
  };
  const noted = confirmation.trim().length >= CONFIRMATION_MIN;
  const invite = (event: FormEvent) => {
    event.preventDefault();
    run({ type: "invite", email });
  };
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !action.isPending) onClose();
      }}
    >
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-2xl">
        <DialogTitle>Emergency admin recovery: {workspace.name}</DialogTitle>
        <DialogDescription>
          Use this only when no admin of this workspace can sign in. It is written to the
          workspace's audit log and the operator audit log with your note, and every active admin of
          the workspace is emailed about it.
        </DialogDescription>
        <div className="space-y-1.5">
          <Label htmlFor="recovery-confirmation">How did you confirm this request?</Label>
          <Textarea
            id="recovery-confirmation"
            required
            rows={3}
            maxLength={1000}
            placeholder="Support ticket SUP-1042; called back the CTO on the number in the contract"
            aria-describedby="recovery-confirmation-help"
            value={confirmation}
            onChange={(e) => setConfirmation(e.target.value)}
          />
          <p id="recovery-confirmation-help" className="text-xs text-muted-foreground">
            Required, at least {CONFIRMATION_MIN} characters. The workspace's admins will see this
            note.
          </p>
        </div>
        {error != null && (
          <ApiErrorPanel error={error} onRetry={() => setError(undefined)} retrying={false} />
        )}
        <section aria-label="Reset an admin's password and MFA" className="space-y-3">
          <h3 className="font-semibold">Reset an admin's password and MFA</h3>
          <p className="text-sm text-muted-foreground">
            For an active admin. Their authenticator app and recovery codes stop working, and you
            get a 1-hour reset link to pass on.
          </p>
          {admins.isPending ? (
            <p role="status" className="text-sm">
              Loading this workspace's admins…
            </p>
          ) : admins.isError ? (
            <ApiErrorPanel
              error={admins.error}
              onRetry={() => void admins.refetch()}
              retrying={admins.isFetching}
            />
          ) : admins.data.admins.length === 0 ? (
            <p className="text-sm">This workspace has no admin. Invite a replacement below.</p>
          ) : (
            <ul className="divide-y rounded-lg border">
              {admins.data.admins.map((admin) => (
                <li
                  key={admin.id}
                  className="flex flex-wrap items-center justify-between gap-3 p-3"
                >
                  <div className="min-w-0 text-sm">
                    <p className="break-all font-medium">{admin.name ?? admin.email}</p>
                    {admin.name && (
                      <p className="break-all text-xs text-muted-foreground">{admin.email}</p>
                    )}
                    <p className="mt-0.5 text-xs text-muted-foreground">
                      <span className="capitalize">{admin.status}</span> · MFA{" "}
                      {admin.mfaEnabled ? "set up" : "not set up"} · Last sign-in{" "}
                      {formatDateTime(admin.lastLoginAt) ?? "never"}
                    </p>
                    {admin.status !== "active" && (
                      <p className="mt-1 text-xs text-muted-foreground">
                        {admin.status === "invited"
                          ? "Hasn't accepted yet: send their invitation again or invite a replacement."
                          : "Deactivated: operators can't reactivate them. Invite a replacement."}
                      </p>
                    )}
                  </div>
                  <Button
                    size="sm"
                    variant="destructive"
                    disabled={!noted || admin.status !== "active" || action.isPending}
                    aria-label={`Reset password and MFA for ${admin.email}`}
                    onClick={() => run({ type: "reset", userId: admin.id })}
                  >
                    <KeyRound aria-hidden="true" />
                    Reset password and MFA
                  </Button>
                </li>
              ))}
            </ul>
          )}
        </section>
        <form onSubmit={invite} aria-label="Invite a replacement admin" className="space-y-3">
          <h3 className="font-semibold">Invite a replacement admin</h3>
          <p className="text-sm text-muted-foreground">
            For someone who is not yet a member of this workspace. An existing member can't be
            promoted or reactivated this way.
          </p>
          <div className="flex flex-wrap items-end gap-2">
            <div className="min-w-0 flex-1 space-y-1.5">
              <Label htmlFor="recovery-email">Replacement admin's email</Label>
              <Input
                id="recovery-email"
                type="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
              />
            </div>
            <Button type="submit" disabled={!noted || action.isPending}>
              <MailPlus aria-hidden="true" />
              Invite as admin
            </Button>
          </div>
        </form>
        {!noted && (
          <p className="flex items-start gap-2 text-sm text-muted-foreground">
            <TriangleAlert size={16} aria-hidden="true" className="mt-0.5 shrink-0" />
            Both actions stay off until you say how you confirmed the request.
          </p>
        )}
        <div className="flex justify-end">
          <Button variant="outline" disabled={action.isPending} onClick={onClose}>
            Cancel
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
