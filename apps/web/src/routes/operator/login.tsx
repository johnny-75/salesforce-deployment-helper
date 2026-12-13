import { useState, type FormEvent } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { z } from "zod";
import { ApiErrorPanel } from "@/components/api-error-panel";
import { SignInCodeSteps } from "@/components/auth/sign-in-code-steps";
import { OperatorAuthShell } from "@/components/operator/operator-auth-shell";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { operatorLogin, operatorVerify, type OperatorMfaStep } from "@/lib/operator-api";

const text = z.string().optional().catch(undefined);
const searchSchema = z.object({
  /** Why the operator landed here, such as a session that ended after an hour without activity. */
  cause: text,
  fix: text,
  /** The password was already accepted; only the code is missing. */
  mfa: z.boolean().optional().catch(undefined),
});

export const Route = createFileRoute("/operator/login")({
  validateSearch: (search) => searchSchema.parse(search),
  head: () => ({
    meta: [
      { title: "Sign in · Operator console" },
      { name: "referrer", content: "no-referrer" },
      { name: "robots", content: "noindex" },
    ],
  }),
  component: OperatorLoginPage,
});

type Setup = Extract<OperatorMfaStep, { status: "mfa_setup_required" }>;
type Step = { name: "password" } | { name: "code"; setup?: Setup | undefined };

function OperatorLoginPage() {
  const search = Route.useSearch();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [step, setStep] = useState<Step>(search.mfa ? { name: "code" } : { name: "password" });
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<unknown>();
  const signIn = useMutation({
    mutationFn: operatorLogin,
    gcTime: 0,
    onSuccess: (result) => {
      setPassword("");
      signIn.reset();
      setStep({
        name: "code",
        setup: result.status === "mfa_setup_required" ? result : undefined,
      });
    },
    onError: (value) => {
      setError(value);
      signIn.reset();
    },
  });
  const submit = (event: FormEvent) => {
    event.preventDefault();
    setError(undefined);
    signIn.mutate({ email, password });
  };

  if (step.name === "code") {
    return (
      <SignInCodeSteps
        setup={step.setup}
        verifyCode={operatorVerify}
        authenticatorOnly
        shell={OperatorAuthShell}
        onSignedIn={() => {
          queryClient.clear();
          void navigate({ to: "/operator", replace: true });
        }}
        onStartOver={(value) => {
          setError(value);
          setStep({ name: "password" });
          void navigate({ to: "/operator/login", replace: true });
        }}
      />
    );
  }
  return (
    <OperatorAuthShell heading="Operator sign-in">
      <p className="mt-2 text-sm text-muted-foreground">
        For platform staff. To sign in to your company's workspace, use{" "}
        <a href="/login" className="font-medium underline">
          the workspace sign-in
        </a>
        .
      </p>
      {search.cause && error == null && (
        <p role="status" className="mt-6 rounded-lg border bg-muted/50 p-4 text-sm">
          {search.cause} {search.fix}
        </p>
      )}
      {error != null && (
        <div className="mt-6">
          <ApiErrorPanel
            error={error}
            retrying={signIn.isPending}
            onRetry={() => setError(undefined)}
          />
        </div>
      )}
      <form onSubmit={submit} className="mt-6 space-y-5">
        <div className="space-y-2">
          <Label htmlFor="operator-email">Email</Label>
          <Input
            id="operator-email"
            type="email"
            autoComplete="username"
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
          />
        </div>
        <div className="space-y-2">
          <Label htmlFor="operator-password">Password</Label>
          <Input
            id="operator-password"
            type="password"
            autoComplete="current-password"
            required
            maxLength={1024}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
        </div>
        <Button type="submit" disabled={signIn.isPending}>
          {signIn.isPending ? "Checking…" : "Continue"}
        </Button>
        <p className="text-xs text-muted-foreground">
          An authenticator code is always asked for next. Lost your phone or password? Ask another
          operator for a new setup link.
        </p>
      </form>
    </OperatorAuthShell>
  );
}
