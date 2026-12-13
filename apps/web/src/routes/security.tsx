import { useState, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { TriangleAlert } from "lucide-react";
import { AppHeader } from "@/components/app-header";
import { ApiErrorPanel } from "@/components/api-error-panel";
import { CodeField } from "@/components/auth/code-field";
import { RecoveryCodesPanel } from "@/components/auth/recovery-codes-panel";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ApiError } from "@/lib/api-client";
import { generateRecoveryCodes, recoveryCodesAreLow } from "@/lib/mfa-api";
import { meQuery } from "@/lib/password-reset-api";

export const Route = createFileRoute("/security")({
  head: () => ({ meta: [{ title: "Security · Salesforce Prod Deployment Helper" }] }),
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
    <div className="min-h-screen">
      <AppHeader />
      <main className="mx-auto max-w-2xl px-4 py-10 sm:px-8">
        <h1 className="text-3xl font-semibold">Security</h1>
        {me.data && <p className="mt-2 break-all text-muted-foreground">{me.data.user.email}</p>}
        {me.isError ? (
          <div className="mt-6 space-y-4">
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
          <p role="status" className="mt-6">
            Loading your account…
          </p>
        ) : (
          <section className="mt-8" aria-labelledby="recovery-heading">
            <h2 id="recovery-heading" className="text-xl font-semibold">
              Recovery codes
            </h2>
            {codes ? (
              <div className="mt-4">
                <p role="status" className="mb-4 font-medium">
                  Your new codes are ready. All earlier codes have stopped working.
                </p>
                <RecoveryCodesPanel
                  codes={codes}
                  doneLabel="Done"
                  onDone={() => setCodes(undefined)}
                />
              </div>
            ) : !usesAuthenticator ? (
              <p className="mt-4 text-muted-foreground">
                Recovery codes are only for signing in with email, password and an authenticator
                app, which this account does not use.
              </p>
            ) : (
              <>
                <p className="mt-4" role="status">
                  You have{" "}
                  <strong>
                    {remaining} of 10 recovery {remaining === 1 ? "code" : "codes"}
                  </strong>{" "}
                  left. Each one signs you in once if you lose your phone.
                </p>
                {recoveryCodesAreLow(remaining) && (
                  <p className="mt-4 flex items-start gap-2 rounded-lg border border-warning/40 bg-warning/10 p-4 text-sm">
                    <TriangleAlert size={18} aria-hidden="true" className="mt-0.5 shrink-0" />
                    <span>You are running low. Generate a new set now.</span>
                  </p>
                )}
                <form onSubmit={submit} className="mt-8 max-w-md space-y-5">
                  <div>
                    <h3 className="font-semibold">Generate new codes</h3>
                    <p className="mt-1 text-sm text-muted-foreground">
                      You get 10 new codes, and every earlier code stops working, used or not.
                      Confirm with your password and a code from your authenticator app.
                    </p>
                  </div>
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
              </>
            )}
          </section>
        )}
      </main>
    </div>
  );
}
