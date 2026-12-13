import { useState, type FormEvent } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { ApiErrorPanel } from "@/components/api-error-panel";
import { AuthShell } from "@/components/auth/auth-shell";
import { SignInCodeSteps } from "@/components/auth/sign-in-code-steps";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ApiError } from "@/lib/api-client";
import { acceptInvitation, type LoginResult } from "@/lib/mfa-api";

export const Route = createFileRoute("/invite/$token")({
  head: () => ({
    meta: [
      { title: "Accept invitation · Salesforce Prod Deployment Helper" },
      { name: "referrer", content: "no-referrer" },
    ],
  }),
  component: InvitePage,
});

function InvitePage() {
  const { token } = Route.useParams();
  return <InviteForm key={token} token={token} />;
}

function InviteForm({ token }: { token: string }) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [name, setName] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [withSso, setWithSso] = useState(false);
  const [error, setError] = useState<unknown>();
  const [codeStep, setCodeStep] = useState<LoginResult>();
  const [leaving, setLeaving] = useState(false);
  const accept = useMutation({
    mutationFn: acceptInvitation,
    gcTime: 0,
    onSuccess: (result) => {
      setPassword("");
      setConfirm("");
      accept.reset();
      if (result.status === "accepted") {
        setLeaving(true);
        // A full-page navigation: the identity provider answers with redirects.
        window.location.assign(result.ssoStartUrl);
      } else setCodeStep(result);
    },
    onError: (value) => {
      setError(value);
      accept.reset();
    },
  });
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!withSso && password !== confirm) {
      setError(
        new ApiError("The passwords do not match.", "Enter the same password in both fields."),
      );
      return;
    }
    setError(undefined);
    const trimmed = name.trim();
    accept.mutate({
      token,
      ...(trimmed ? { name: trimmed } : {}),
      ...(withSso ? {} : { password }),
    });
  };

  if (codeStep) {
    return (
      <SignInCodeSteps
        setup={codeStep.status === "mfa_setup_required" ? codeStep : undefined}
        onSignedIn={() => {
          queryClient.clear();
          void navigate({ to: "/" });
        }}
        // The invitation is already used, so the way back in is the sign-in page.
        onStartOver={() => void navigate({ to: "/login" })}
      />
    );
  }
  // An unknown, expired or used link cannot be retried from here.
  const terminal = error instanceof ApiError && error.status === 404;
  return (
    <AuthShell heading="Accept your invitation">
      {error != null && (
        <div className="mt-6 space-y-4">
          <ApiErrorPanel
            error={error}
            retrying={accept.isPending}
            onRetry={() => setError(undefined)}
          />
          {terminal && (
            <Button asChild variant="outline">
              <Link to="/login">Go to sign in</Link>
            </Button>
          )}
        </div>
      )}
      {leaving ? (
        <p role="status" className="mt-6 text-muted-foreground">
          Invitation accepted. Taking you to your single sign-on page…
        </p>
      ) : (
        !terminal && (
          <form onSubmit={submit} className="mt-6 space-y-5">
            <div className="space-y-2">
              <Label htmlFor="name">Your name (optional)</Label>
              <Input
                id="name"
                autoComplete="name"
                maxLength={200}
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
            </div>
            {withSso ? (
              <p className="text-sm text-muted-foreground">
                You will sign in through your workspace's single sign-on, without a password here.
              </p>
            ) : (
              <>
                <div className="space-y-2">
                  <Label htmlFor="new-password">Password</Label>
                  <Input
                    id="new-password"
                    type="password"
                    autoComplete="new-password"
                    minLength={12}
                    maxLength={1024}
                    required
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                  />
                  <p className="text-xs text-muted-foreground">12–1,024 characters</p>
                </div>
                <div className="space-y-2">
                  <Label htmlFor="confirm-password">Confirm password</Label>
                  <Input
                    id="confirm-password"
                    type="password"
                    autoComplete="new-password"
                    minLength={12}
                    maxLength={1024}
                    required
                    value={confirm}
                    onChange={(e) => setConfirm(e.target.value)}
                  />
                </div>
              </>
            )}
            <div className="space-y-1">
              <Button type="submit" disabled={accept.isPending}>
                {accept.isPending
                  ? "Accepting…"
                  : withSso
                    ? "Accept and sign in with SSO"
                    : "Accept invitation"}
              </Button>
              <Button
                type="button"
                variant="link"
                className="block px-0"
                onClick={() => {
                  setWithSso((value) => !value);
                  setError(undefined);
                }}
              >
                {withSso ? "Set a password instead" : "My workspace uses single sign-on"}
              </Button>
            </div>
          </form>
        )
      )}
    </AuthShell>
  );
}
