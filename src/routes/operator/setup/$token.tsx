import { useEffect, useState, type FormEvent } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { ApiErrorPanel } from "@/components/api-error-panel";
import { SignInCodeSteps } from "@/components/auth/sign-in-code-steps";
import { OperatorAuthShell } from "@/components/operator/operator-auth-shell";
import { formatDateTime } from "@/components/releases/labels";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ApiError } from "@/lib/api-client";
import {
  checkSetupLink,
  completeSetup,
  OPERATOR_PASSWORD_MIN,
  operatorVerify,
  type OperatorMfaStep,
  type OperatorSetupLink,
} from "@/lib/operator-api";

export const Route = createFileRoute("/operator/setup/$token")({
  head: () => ({
    meta: [
      { title: "Set up your operator account · Operator console" },
      { name: "referrer", content: "no-referrer" },
      { name: "robots", content: "noindex" },
    ],
  }),
  component: OperatorSetupPage,
});

type Setup = Extract<OperatorMfaStep, { status: "mfa_setup_required" }>;

function OperatorSetupPage() {
  const { token } = Route.useParams();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  // The token, the password and the authenticator secret stay in this page's memory only.
  const [link, setLink] = useState<OperatorSetupLink>();
  const [linkError, setLinkError] = useState<unknown>();
  const [attempt, setAttempt] = useState(0);
  const [password, setPassword] = useState("");
  const [again, setAgain] = useState("");
  const [error, setError] = useState<unknown>();
  const [code, setCode] = useState<{ setup?: Setup | undefined }>();

  useEffect(() => {
    let active = true;
    setLinkError(undefined);
    checkSetupLink(token)
      .then((value) => active && setLink(value))
      .catch((value: unknown) => active && setLinkError(value));
    return () => {
      active = false;
    };
  }, [token, attempt]);

  const save = useMutation({
    mutationFn: completeSetup,
    gcTime: 0,
    onSuccess: (result) => {
      setPassword("");
      setAgain("");
      save.reset();
      setCode({ setup: result.status === "mfa_setup_required" ? result : undefined });
    },
    onError: (value) => {
      setError(value);
      save.reset();
    },
  });
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (password !== again) {
      setError(
        new ApiError("The two passwords are not the same.", "Type the same password twice."),
      );
      return;
    }
    setError(undefined);
    save.mutate({ token, password });
  };

  if (code) {
    return (
      <SignInCodeSteps
        setup={code.setup}
        verifyCode={operatorVerify}
        authenticatorOnly
        shell={OperatorAuthShell}
        onSignedIn={() => {
          queryClient.clear();
          void navigate({ to: "/operator", replace: true });
        }}
        // The link is used up once the password is saved: carry on from the sign-in page.
        onStartOver={() => void navigate({ to: "/operator/login", replace: true })}
      />
    );
  }
  const invalid = linkError instanceof ApiError && linkError.status === 404 ? linkError : undefined;
  if (invalid) {
    return (
      <OperatorAuthShell heading="This setup link doesn't work">
        <div role="alert" className="mt-6 space-y-2 text-sm">
          <p>{invalid.reason}</p>
          <p className="text-muted-foreground">{invalid.nextStep}</p>
        </div>
        <Button asChild variant="outline" className="mt-6">
          <Link to="/operator/login">Go to operator sign-in</Link>
        </Button>
      </OperatorAuthShell>
    );
  }
  return (
    <OperatorAuthShell heading="Set up your operator account">
      {linkError != null ? (
        <div className="mt-6">
          <ApiErrorPanel
            error={linkError}
            retrying={false}
            onRetry={() => setAttempt((value) => value + 1)}
          />
        </div>
      ) : !link ? (
        <p role="status" className="mt-6 text-sm text-muted-foreground">
          Checking your setup link…
        </p>
      ) : (
        <>
          <p className="mt-2 text-sm text-muted-foreground">
            {link.name ? `${link.name}, ` : ""}
            <span className="break-all font-medium text-foreground">{link.email}</span>. This link
            works once, until {formatDateTime(link.expiresAt)}.
          </p>
          {error != null && (
            <div className="mt-6">
              <ApiErrorPanel
                error={error}
                retrying={save.isPending}
                onRetry={() => setError(undefined)}
              />
            </div>
          )}
          <form onSubmit={submit} className="mt-6 space-y-5">
            <div className="space-y-2">
              <Label htmlFor="operator-new-password">Password</Label>
              <Input
                id="operator-new-password"
                type="password"
                autoComplete="new-password"
                required
                minLength={OPERATOR_PASSWORD_MIN}
                maxLength={1024}
                aria-describedby="operator-password-help"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
              />
              <p id="operator-password-help" className="text-xs text-muted-foreground">
                At least {OPERATOR_PASSWORD_MIN} characters.
              </p>
            </div>
            <div className="space-y-2">
              <Label htmlFor="operator-password-again">Password again</Label>
              <Input
                id="operator-password-again"
                type="password"
                autoComplete="new-password"
                required
                maxLength={1024}
                value={again}
                onChange={(e) => setAgain(e.target.value)}
              />
            </div>
            <Button type="submit" disabled={save.isPending}>
              {save.isPending ? "Saving…" : "Save and set up authenticator"}
            </Button>
          </form>
        </>
      )}
    </OperatorAuthShell>
  );
}
