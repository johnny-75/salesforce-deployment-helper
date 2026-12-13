import { useEffect, useState, type FormEvent } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { ShieldCheck } from "lucide-react";
import { ApiErrorPanel } from "@/components/api-error-panel";
import { CodeField } from "@/components/auth/code-field";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ApiError } from "@/lib/api-client";
import { checkResetLink, completeReset, type ResetInfo } from "@/lib/password-reset-api";

export const Route = createFileRoute("/reset-password/$token")({
  head: () => ({
    meta: [
      { title: "Reset password · Salesforce Prod Deployment Helper" },
      { name: "referrer", content: "no-referrer" },
    ],
  }),
  component: ResetPasswordPage,
});

function ResetPasswordPage() {
  const { token } = Route.useParams();
  return <ResetPasswordForm key={token} token={token} />;
}

export function ResetPasswordForm({ token }: { token: string }) {
  const queryClient = useQueryClient();
  const [info, setInfo] = useState<ResetInfo>();
  const [error, setError] = useState<unknown>();
  const [loading, setLoading] = useState(true);
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [code, setCode] = useState("");
  const [recovery, setRecovery] = useState(false);
  const [done, setDone] = useState<{ email: string; workspace: string }>();
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let active = true;
    setLoading(true);
    setInfo(undefined);
    setError(undefined);
    checkResetLink(token)
      .then((value) => {
        if (active) setInfo(value);
      })
      .catch((value) => {
        if (active) setError(value);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [token, attempt]);
  const completion = useMutation({
    mutationFn: completeReset,
    gcTime: 0,
    onSuccess: (result) => {
      setPassword("");
      setConfirm("");
      setCode("");
      setDone({ email: result.email, workspace: result.workspace });
      queryClient.clear();
    },
    onError: (value) => {
      setError(value);
      completion.reset();
    },
  });
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!info) return;
    if (password !== confirm) {
      setError(
        new ApiError("The passwords do not match.", "Enter the same new password in both fields."),
      );
      return;
    }
    setError(undefined);
    completion.mutate({
      token,
      password,
      ...(info.mfaRequired ? (recovery ? { recoveryCode: code } : { code }) : {}),
    });
  };
  const terminal =
    error instanceof ApiError &&
    (error.status === 403 || error.status === 404 || error.status === 410);
  return (
    <main className="mx-auto max-w-lg px-4 py-10 sm:px-8">
      <ShieldCheck className="mb-6 size-8 text-primary" aria-hidden="true" />
      <h1 className="text-3xl font-semibold">{done ? "Password changed" : "Reset password"}</h1>
      {done ? (
        <>
          <p role="status" className="mt-4 text-muted-foreground">
            Your password has changed and your existing sessions have ended. Sign in to{" "}
            {info?.workspace.name} again with your new password.
          </p>
          <Button asChild className="mt-6">
            <Link to="/login" search={{ email: done.email, workspace: done.workspace }}>
              Sign in
            </Link>
          </Button>
        </>
      ) : (
        <>
          {loading && (
            <p role="status" className="mt-6 text-muted-foreground">
              Checking reset link…
            </p>
          )}
          {error != null && (
            <div className="mt-6">
              <ApiErrorPanel
                error={error}
                retrying={loading || completion.isPending}
                onRetry={() => {
                  if (!info || terminal) setAttempt((value) => value + 1);
                  else setError(undefined);
                }}
              />
            </div>
          )}
          {info && !terminal && (
            <form onSubmit={submit} className="mt-6 space-y-5">
              <div>
                <p className="break-all font-medium">{info.email}</p>
                <p className="text-sm text-muted-foreground">
                  {info.workspace.name} · Link expires {new Date(info.expiresAt).toLocaleString()}
                </p>
              </div>
              <div className="space-y-2">
                <Label htmlFor="new-password">New password</Label>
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
                <Label htmlFor="confirm-password">Confirm new password</Label>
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
              {info.mfaRequired && (
                <CodeField
                  value={code}
                  onChange={setCode}
                  recovery={recovery}
                  onToggleRecovery={
                    info.recoveryCodesAvailable
                      ? () => {
                          setRecovery((value) => !value);
                          setCode("");
                        }
                      : undefined
                  }
                />
              )}
              <Button type="submit" disabled={completion.isPending}>
                {completion.isPending ? "Changing password…" : "Change password"}
              </Button>
            </form>
          )}
        </>
      )}
    </main>
  );
}
