import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { LogOut } from "lucide-react";
import { Button } from "@/components/ui/button";
import { toApiError } from "@/lib/api-client";
import { operatorLogout, operatorMeQuery } from "@/lib/operator-api";

/** The signed-in operator, with the console's own sign-out. */
export function OperatorSessionMenu() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const me = useQuery(operatorMeQuery);
  const [error, setError] = useState<unknown>();
  const signOut = useMutation({
    mutationFn: operatorLogout,
    gcTime: 0,
    onSuccess: async () => {
      await navigate({ to: "/operator/login" });
      // Nothing the operator loaded may stay for the next person at this browser.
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
        {me.data.operator.email}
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
