import { useState, type FormEvent } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Send } from "lucide-react";
import { ApiErrorPanel } from "@/components/feedback/api-error-panel";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Dialog, DialogContent, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { inviteUser, invitationSchema, type UserRole } from "@/lib/users-api";
import { ApiError } from "@/lib/api-client";
import { RoleSelect } from "./role-select";
import type { UserLink } from "./user-row";

export function InviteForm({ onLink }: { onLink: (link: UserLink | undefined) => void }) {
  const [open, setOpen] = useState(false);
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<UserRole>("developer");
  const [error, setError] = useState<unknown>();
  const client = useQueryClient();
  const mutation = useMutation({
    mutationFn: inviteUser,
    gcTime: 0,
    onSuccess: (result) => {
      onLink({
        kind: "invitation",
        email: result.user.email,
        url: result.inviteUrl,
        expiresAt: result.expiresAt,
        delivery: result.email,
      });
      setOpen(false);
      setEmail("");
      mutation.reset();
      void client.invalidateQueries({ queryKey: ["users"] });
    },
    onError: (error) => {
      setError(error);
      mutation.reset();
    },
  });
  const submit = (event: FormEvent) => {
    event.preventDefault();
    setError(undefined);
    const parsed = invitationSchema.safeParse({ email, role });
    if (!parsed.success) {
      setError(
        new ApiError(
          "The invitation email or role is not valid.",
          "Enter a valid email of at most 254 characters and choose a role.",
        ),
      );
      return;
    }
    onLink(undefined);
    mutation.mutate(parsed.data);
  };
  return (
    <>
      <Button
        onClick={() => {
          setError(undefined);
          setOpen(true);
        }}
      >
        <Send />
        Invite
      </Button>
      <Dialog
        open={open}
        onOpenChange={(open) => {
          if (!mutation.isPending) setOpen(open);
        }}
      >
        <DialogContent>
          <DialogTitle>Invite a user</DialogTitle>
          <DialogDescription>Invite someone to this workspace.</DialogDescription>
          <form className="space-y-5" onSubmit={submit}>
            <div className="space-y-2">
              <Label htmlFor="invite-email">Email</Label>
              <Input
                id="invite-email"
                type="email"
                required
                maxLength={254}
                value={email}
                onChange={(event) => setEmail(event.target.value)}
              />
            </div>
            <div className="space-y-2">
              <Label>Role</Label>
              <RoleSelect label="Invitation role" value={role} onChange={setRole} />
            </div>
            {error != null && (
              <ApiErrorPanel
                error={error}
                onRetry={() => setError(undefined)}
                retrying={mutation.isPending}
              />
            )}
            <Button type="submit" disabled={mutation.isPending}>
              <Send />
              {mutation.isPending ? "Sending…" : "Send invitation"}
            </Button>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
}
