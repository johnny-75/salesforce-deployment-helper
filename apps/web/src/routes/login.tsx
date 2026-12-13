import { useState, type FormEvent } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, useNavigate, useRouter } from "@tanstack/react-router";
import { z } from "zod";
import { ApiErrorPanel } from "@/components/api-error-panel";
import { AuthShell } from "@/components/auth/auth-shell";
import { SignInCodeSteps } from "@/components/auth/sign-in-code-steps";
import { WorkspaceSso } from "@/components/auth/workspace-sso";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ApiError } from "@/lib/api-client";
import { discoverSso, login, type LoginResult, type SsoDiscovery } from "@/lib/mfa-api";
import { safeReturnTo, ssoUrlWithReturn } from "@/lib/session";

const text = z.string().optional().catch(undefined);
const searchSchema = z.object({
  /** The page to open after signing in. */
  returnTo: text,
  /** Prefilled after a password reset. */
  email: text,
  workspace: text,
  /** Why the person landed here: a session that ended, or a failed SSO sign-in. */
  error: text,
  cause: text,
  fix: text,
  /** The password was already accepted; only the code is missing. */
  mfa: z.boolean().optional().catch(undefined),
});

export const Route = createFileRoute("/login")({
  validateSearch: (search) => searchSchema.parse(search),
  head: () => ({
    meta: [
      { title: "Sign in · Salesforce Prod Deployment Helper" },
      { name: "referrer", content: "no-referrer" },
    ],
  }),
  component: LoginPage,
});

type Step =
  | { name: "email" }
  | { name: "password"; sso: SsoDiscovery }
  | { name: "code"; setup?: Extract<LoginResult, { status: "mfa_setup_required" }> };

function LoginPage() {
  const search = Route.useSearch();
  const navigate = useNavigate();
  const router = useRouter();
  const queryClient = useQueryClient();
  const returnTo = safeReturnTo(search.returnTo);
  const [step, setStep] = useState<Step>(search.mfa ? { name: "code" } : { name: "email" });
  const [error, setError] = useState<unknown>();
  const [email, setEmail] = useState(search.email ?? "");
  const [password, setPassword] = useState("");
  const [usePassword, setUsePassword] = useState(false);
  const [workspace, setWorkspace] = useState(search.workspace ?? "");
  const [askWorkspace, setAskWorkspace] = useState(Boolean(search.workspace));

  const finish = () => {
    // Everything cached before sign-in belongs to nobody or to someone else.
    queryClient.clear();
    router.history.push(returnTo);
  };
  const discover = useMutation({
    mutationFn: discoverSso,
    gcTime: 0,
    onSuccess: (sso) => {
      setUsePassword(!(sso.sso && sso.enforced));
      setStep({ name: "password", sso });
      discover.reset();
    },
    onError: (value) => {
      setError(value);
      discover.reset();
    },
  });
  const signIn = useMutation({
    mutationFn: login,
    gcTime: 0,
    onSuccess: (result) => {
      setPassword("");
      setStep({
        name: "code",
        ...(result.status === "mfa_setup_required" ? { setup: result } : {}),
      });
      signIn.reset();
    },
    onError: (value) => {
      if (value instanceof ApiError && value.code === "workspace_required") setAskWorkspace(true);
      setError(value);
      signIn.reset();
    },
  });

  if (step.name === "code") {
    return (
      <SignInCodeSteps
        setup={step.setup}
        onSignedIn={finish}
        onStartOver={(value) => {
          setError(value);
          setStep({ name: "email" });
          if (search.mfa) void navigate({ to: "/login", search: { returnTo: search.returnTo } });
        }}
      />
    );
  }

  const submitEmail = (event: FormEvent) => {
    event.preventDefault();
    setError(undefined);
    discover.mutate(email);
  };
  const submitPassword = (event: FormEvent) => {
    event.preventDefault();
    setError(undefined);
    signIn.mutate({ email, password, ...(askWorkspace && workspace ? { workspace } : {}) });
  };
  const sso = step.name === "password" && step.sso.sso ? step.sso : undefined;

  return (
    <AuthShell heading="Sign in">
      {error != null ? (
        <div className="mt-6">
          <ApiErrorPanel
            error={error}
            retrying={discover.isPending || signIn.isPending}
            onRetry={() => setError(undefined)}
          />
        </div>
      ) : search.error === "unauthenticated" ? (
        <p role="status" className="mt-4 text-muted-foreground">
          {search.cause ?? "You are not signed in."} {search.fix ?? ""}
        </p>
      ) : (
        search.error && (
          <div className="mt-6">
            <ApiErrorPanel
              error={
                new ApiError(
                  search.cause ?? "Single sign-on did not finish.",
                  search.fix ?? "Try again, or ask an admin in your workspace for help.",
                )
              }
              retrying={false}
              onRetry={() =>
                void navigate({
                  to: "/login",
                  search: { returnTo: search.returnTo },
                  replace: true,
                })
              }
            />
          </div>
        )
      )}
      {step.name === "email" && (
        <form onSubmit={submitEmail} className="mt-6 space-y-5">
          <div className="space-y-2">
            <Label htmlFor="email">Email</Label>
            <Input
              id="email"
              type="email"
              autoComplete="username"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
            />
          </div>
          <Button type="submit" disabled={discover.isPending}>
            {discover.isPending ? "Checking…" : "Continue"}
          </Button>
        </form>
      )}
      {step.name === "email" && <WorkspaceSso returnTo={returnTo} />}
      {step.name === "password" && (
        <div className="mt-6 space-y-5">
          <div className="flex flex-wrap items-center gap-x-3">
            <p className="min-w-0 break-all font-medium">{email}</p>
            <Button
              type="button"
              variant="link"
              className="px-0"
              onClick={() => {
                setError(undefined);
                setPassword("");
                setStep({ name: "email" });
              }}
            >
              Use another email
            </Button>
          </div>
          {sso?.startUrl && (
            <div className="space-y-2">
              <Button
                type="button"
                variant={usePassword ? "outline" : "default"}
                onClick={() =>
                  // A full-page navigation: the identity provider answers with redirects.
                  window.location.assign(
                    ssoUrlWithReturn(sso.startUrl ?? "", returnTo, window.location.origin),
                  )
                }
              >
                Sign in with SSO
              </Button>
              {sso.enforced && (
                <p className="text-sm text-muted-foreground">
                  Your workspace signs in through single sign-on.
                  {!usePassword && " Only admins can still use a password."}
                </p>
              )}
              {!usePassword && (
                <Button
                  type="button"
                  variant="link"
                  className="block px-0"
                  onClick={() => setUsePassword(true)}
                >
                  Sign in with password
                </Button>
              )}
            </div>
          )}
          {usePassword && (
            <form onSubmit={submitPassword} className="space-y-5">
              <div className="space-y-2">
                <Label htmlFor="password">Password</Label>
                <Input
                  id="password"
                  type="password"
                  autoComplete="current-password"
                  maxLength={1024}
                  required
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                />
              </div>
              {askWorkspace && (
                <div className="space-y-2">
                  <Label htmlFor="workspace">Workspace</Label>
                  <Input
                    id="workspace"
                    autoComplete="organization"
                    placeholder="acme"
                    value={workspace}
                    onChange={(e) => setWorkspace(e.target.value)}
                  />
                  <p className="text-xs text-muted-foreground">
                    The short name of the workspace you want to sign in to.
                  </p>
                </div>
              )}
              <Button
                type="submit"
                variant={sso ? "outline" : "default"}
                disabled={signIn.isPending}
              >
                {signIn.isPending ? "Signing in…" : sso ? "Continue with password" : "Continue"}
              </Button>
            </form>
          )}
        </div>
      )}
    </AuthShell>
  );
}
