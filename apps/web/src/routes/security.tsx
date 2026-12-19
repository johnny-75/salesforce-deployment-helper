import { useState, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { TriangleAlert } from "lucide-react";
import { LoadingRows, Page, Panel } from "@/components/layout/page";
import { ApiErrorPanel } from "@/components/feedback/api-error-panel";
import { CodeField } from "@/components/auth/code-field";
import { RecoveryCodesPanel } from "@/components/auth/recovery-codes-panel";
import { Button } from "@/components/ui/button";
import { StatusIndicator, type StatusTone } from "@/components/ui/status-indicator";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ApiError } from "@/lib/api-client";
import { generateRecoveryCodes, recoveryCodesAreLow } from "@/lib/mfa-api";
import { meQuery } from "@/lib/password-reset-api";
import { pageHead } from "@/lib/page-head";

export const Route = createFileRoute("/security")({
  head: pageHead("Security"),
  component: SecurityPage,
});

function SecurityPage() {
  const queryClient = useQueryClient();
  const me = useQuery(meQuery);
  const [codes, setCodes] = useState<string[]>();
  const [error, setError] = useState<unknown>();
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const generate = useMutation({
    mutationFn: generateRecoveryCodes,
    gcTime: 0,
    onSuccess: (result) => {
      setPassword("");
      setCode("");
      setCodes(result.recoveryCodes);
      generate.reset();
      void queryClient.invalidateQueries({ queryKey: meQuery.queryKey });
    },
    onError: (value) => {
      setError(value);
      generate.reset();
    },
  });
  const submit = (event: FormEvent) => {
    event.preventDefault();
    setError(undefined);
    generate.mutate({ password, code: code.trim() });
  };
  const signedOut = me.error instanceof ApiError && me.error.status === 401;
  const usesAuthenticator = me.data?.user.hasPassword && me.data.user.mfaEnabled;
  const remaining = me.data?.recoveryCodesRemaining ?? 0;

  return (
    <Page title="Security" description={me.data?.user.email}>
      {me.isError ? (
        <div className="space-y-4">
          <ApiErrorPanel
            error={me.error}
            retrying={me.isFetching}
            onRetry={() => void me.refetch()}
          />
          {signedOut && (
            <Button asChild>
              <Link to="/login">Sign in</Link>
            </Button>
          )}
        </div>
      ) : me.isPending ? (
        <LoadingRows label="Loading your account" />
      ) : (
        <div className="grid items-start gap-6 lg:grid-cols-2 2xl:grid-cols-3">
          <Panel title="Your sign-in">
            <dl className="grid grid-cols-2 gap-x-6 gap-y-4 text-sm">
              <Detail label="Workspace" value={me.data.tenant.name} />
              <Detail label="Role" value={me.data.user.role.replace("_", " ")} capitalize />
              <Detail
                label="Sign-in method"
                value={me.data.user.hasPassword ? "Email and password" : "Single sign-on"}
              />
              <Detail
                label="Authenticator app"
                value={me.data.user.mfaEnabled ? "Set up" : "Not set up"}
                tone={
                  me.data.user.mfaEnabled
                    ? "success"
                    : me.data.user.hasPassword
                      ? "warning"
                      : "neutral"
                }
              />
            </dl>
          </Panel>
          {codes ? (
            <Panel title="Recovery codes" className="lg:col-span-2 2xl:col-span-2">
              <p role="status" className="mb-4 font-medium">
                Your new codes are ready. All earlier codes have stopped working.
              </p>
              <RecoveryCodesPanel
                codes={codes}
                doneLabel="Done"
                onDone={() => setCodes(undefined)}
              />
            </Panel>
          ) : !usesAuthenticator ? (
            <Panel title="Recovery codes">
              <p className="text-muted-foreground">
                Recovery codes are only for signing in with email, password and an authenticator
                app, which this account does not use.
              </p>
            </Panel>
          ) : (
            <>
              <Panel title="Recovery codes">
                <p role="status">
                  You have{" "}
                  <strong>
                    {remaining} of 10 recovery {remaining === 1 ? "code" : "codes"}
                  </strong>{" "}
                  left. Each one signs you in once if you lose your phone.
                </p>
                <div aria-hidden="true" className="mt-4 grid grid-cols-10 gap-1.5">
                  {Array.from({ length: 10 }, (_, index) => (
                    <span
                      key={index}
                      className={
                        index < remaining
                          ? recoveryCodesAreLow(remaining)
                            ? "h-2 rounded-full bg-warning"
                            : "h-2 rounded-full bg-primary"
                          : "h-2 rounded-full bg-muted"
                      }
                    />
                  ))}
                </div>
                {recoveryCodesAreLow(remaining) && (
                  <p className="mt-4 flex items-start gap-2 rounded-lg border border-warning/40 bg-warning/10 p-4 text-sm">
                    <TriangleAlert size={18} aria-hidden="true" className="mt-0.5 shrink-0" />
                    <span>You are running low. Generate a new set now.</span>
                  </p>
                )}
              </Panel>
              <Panel
                title="Generate new codes"
                description="You get 10 new codes, and every earlier code stops working, used or not. Confirm with your password and a code from your authenticator app."
              >
                <form onSubmit={submit} className="space-y-5">
                  {error != null && (
                    <ApiErrorPanel
                      error={error}
                      retrying={generate.isPending}
                      onRetry={() => setError(undefined)}
                    />
                  )}
                  <div className="space-y-2">
                    <Label htmlFor="current-password">Current password</Label>
                    <Input
                      id="current-password"
                      type="password"
                      autoComplete="current-password"
                      maxLength={1024}
                      required
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                    />
                  </div>
                  <CodeField value={code} onChange={setCode} recovery={false} />
                  <Button type="submit" disabled={generate.isPending}>
                    {generate.isPending ? "Generating…" : "Generate new codes"}
                  </Button>
                </form>
              </Panel>
            </>
          )}
        </div>
      )}
    </Page>
  );
}

function Detail({
  label,
  value,
  capitalize,
  tone,
}: {
  label: string;
  value: string;
  capitalize?: boolean;
  tone?: StatusTone;
}) {
  return (
    <div className="min-w-0">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className={capitalize ? "mt-0.5 break-words capitalize" : "mt-0.5 break-words"}>
        {tone ? <StatusIndicator tone={tone}>{value}</StatusIndicator> : value}
      </dd>
    </div>
  );
}
