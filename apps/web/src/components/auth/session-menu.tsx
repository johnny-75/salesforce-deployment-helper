import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { LogOut } from "lucide-react";
import { Button } from "@/components/ui/button";
import { toApiError } from "@/lib/api-client";
import { logout } from "@/lib/mfa-api";
import { meQuery } from "@/lib/password-reset-api";

/** Who is signed in, with the sign-out button. Renders nothing until the API names the user. */
export function SessionMenu() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const me = useQuery(meQuery);
  const [error, setError] = useState<unknown>();
  const signOut = useMutation({
    mutationFn: logout,
    gcTime: 0,
    onSuccess: async () => {
      await navigate({ to: "/login" });
      // Nothing the signed-in person loaded may stay for the next one.
      queryClient.clear();
    },
    onError: (value) => {
      setError(value);
      signOut.reset();
    },
  });
  if (!me.data) return null;
  const failure = error == null ? null : toApiError(error);
  return (
    <div className="ml-auto flex min-w-0 flex-wrap items-center justify-end gap-x-3 gap-y-1 text-sm">
      <span className="hidden min-w-0 truncate text-muted-foreground sm:inline">
        {me.data.user.email}
      </span>
      <Button
        variant="outline"
        size="sm"
        disabled={signOut.isPending}
        onClick={() => {
          setError(undefined);
          signOut.mutate();
        }}
      >
        <LogOut aria-hidden="true" />
        {signOut.isPending ? "Signing out…" : "Sign out"}
      </Button>
      {failure && (
        <p role="alert" className="basis-full text-right text-xs text-destructive">
          You are still signed in. {failure.reason} {failure.nextStep}
        </p>
      )}
    </div>
  );
}
