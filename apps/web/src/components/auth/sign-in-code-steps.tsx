import { useEffect, useState, type FormEvent } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { TriangleAlert } from "lucide-react";
import QRCode from "qrcode";
import { ApiErrorPanel } from "@/components/feedback/api-error-panel";
import { AuthShell } from "@/components/auth/auth-shell";
import { CodeField } from "@/components/auth/code-field";
import { RecoveryCodesPanel } from "@/components/auth/recovery-codes-panel";
import { Button } from "@/components/ui/button";
import { ApiError } from "@/lib/api-client";
import { recoveryCodesAreLow, verifyMfa, type VerifyResult } from "@/lib/mfa-api";

type Step =
  | { name: "code" }
  | { name: "new-codes"; codes: string[] }
  | { name: "codes-left"; remaining: number };

/**
 * Step 2 of signing in, after a password or an accepted invitation: the code (with the QR code
 * on first use), then the recovery codes shown once, or how many are left after using one.
 */
export function SignInCodeSteps({
  setup,
  onSignedIn,
  onStartOver,
  verifyCode = verifyMfa,
  authenticatorOnly = false,
  shell: Shell = AuthShell,
}: {
  /** Present on first sign-in, when the authenticator app still has to be set up. */
  setup?: { otpauthUrl: string; secret: string } | undefined;
  onSignedIn: () => void;
  /** The code step can no longer finish (it ran out or the account locked), or the user gave up. */
  onStartOver: (error?: unknown) => void;
  /** The operator console checks codes at its own endpoint. */
  verifyCode?: (input: { code: string } | { recoveryCode: string }) => Promise<VerifyResult>;
  /** Operators have no recovery codes. */
  authenticatorOnly?: boolean;
  shell?: typeof AuthShell;
}) {
  const queryClient = useQueryClient();
  const [step, setStep] = useState<Step>({ name: "code" });
  const [error, setError] = useState<unknown>();
  const [code, setCode] = useState("");
  const [recovery, setRecovery] = useState(false);
  const verify = useMutation({
    mutationFn: verifyCode,
    gcTime: 0,
    onSuccess: (result) => {
      setCode("");
      verify.reset();
      if (result.recoveryCodes) setStep({ name: "new-codes", codes: result.recoveryCodes });
      else if (result.recoveryCodesRemaining !== undefined)
        setStep({ name: "codes-left", remaining: result.recoveryCodesRemaining });
      else onSignedIn();
    },
    onError: (value) => {
      verify.reset();
      // The 10 minutes ran out or the account locked: the password step has to be redone.
      if (
        value instanceof ApiError &&
        (value.code === "unauthenticated" ||
          value.code === "operator_unauthenticated" ||
          value.status === 429)
      )
        onStartOver(value);
      else setError(value);
    },
  });
  const submit = (event: FormEvent) => {
    event.preventDefault();
    setError(undefined);
    verify.mutate(recovery ? { recoveryCode: code.trim() } : { code: code.trim() });
  };

  if (step.name === "new-codes") {
    return (
      <Shell heading="Save your recovery codes">
        <div className="mt-6">
          <RecoveryCodesPanel codes={step.codes} doneLabel="Continue" onDone={onSignedIn} />
        </div>
      </Shell>
    );
  }
  if (step.name === "codes-left") {
    return (
      <Shell heading="You're signed in">
        <div className="mt-6 space-y-5">
          <p role="status">
            That recovery code is now used up. You have{" "}
            <strong>
              {step.remaining} recovery {step.remaining === 1 ? "code" : "codes"}
            </strong>{" "}
            left.
          </p>
          {recoveryCodesAreLow(step.remaining) && (
            <p className="flex items-start gap-2 rounded-lg border border-warning/40 bg-warning/10 p-4 text-sm">
              <TriangleAlert size={18} aria-hidden="true" className="mt-0.5 shrink-0" />
              <span>
                You are running low. Generate a new set on the{" "}
                <Link
                  to="/security"
                  className="font-medium underline"
                  onClick={() => queryClient.clear()}
                >
                  Security page
                </Link>{" "}
                once you have your authenticator app again.
              </span>
            </p>
          )}
          <Button type="button" onClick={onSignedIn}>
            Continue
          </Button>
        </div>
      </Shell>
    );
  }
  return (
    <Shell heading={setup ? "Set up your authenticator app" : "Enter your code"}>
      {error != null && (
        <div className="mt-6">
          <ApiErrorPanel
            error={error}
            retrying={verify.isPending}
            onRetry={() => setError(undefined)}
          />
        </div>
      )}
      <form onSubmit={submit} className="mt-6 space-y-5">
        {setup ? (
          <AuthenticatorSetup otpauthUrl={setup.otpauthUrl} secret={setup.secret} />
        ) : (
          <p className="text-sm text-muted-foreground">
            {recovery
              ? "Enter one of the recovery codes you saved. Each code works once."
              : "Enter the 6-digit code from your authenticator app."}
          </p>
        )}
        <CodeField
          value={code}
          onChange={setCode}
          recovery={recovery}
          // Recovery codes only exist once MFA setup is confirmed.
          onToggleRecovery={
            setup || authenticatorOnly
              ? undefined
              : () => {
                  setRecovery((value) => !value);
                  setCode("");
                  setError(undefined);
                }
          }
        />
        <div className="flex flex-wrap gap-2">
          <Button type="submit" disabled={verify.isPending}>
            {verify.isPending ? "Checking…" : "Sign in"}
          </Button>
          <Button type="button" variant="ghost" onClick={() => onStartOver()}>
            Start again
          </Button>
        </div>
      </form>
    </Shell>
  );
}

function AuthenticatorSetup({ otpauthUrl, secret }: { otpauthUrl: string; secret: string }) {
  const [qr, setQr] = useState<string>();
  useEffect(() => {
    let active = true;
    // Drawn in the browser: the secret is never sent to another service.
    QRCode.toDataURL(otpauthUrl, { margin: 1, width: 200 })
      .then((value) => {
        if (active) setQr(value);
      })
      .catch(() => {
        if (active) setQr(undefined);
      });
    return () => {
      active = false;
    };
  }, [otpauthUrl]);
  return (
    <div className="space-y-4">
      <p className="text-sm text-muted-foreground">
        Scan this QR code with an authenticator app, then enter the 6-digit code it shows.
      </p>
      {qr && (
        <img
          src={qr}
          alt="QR code for your authenticator app"
          width={200}
          height={200}
          className="rounded-lg border bg-white p-2"
        />
      )}
      <div>
        <p className="text-sm font-medium">Or type this key into the app</p>
        <p className="mt-1 break-all font-mono text-sm">{secret}</p>
      </div>
    </div>
  );
}
