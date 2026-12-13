import type { QueryClient } from "@tanstack/react-query";
import {
  Outlet,
  Link,
  createRootRouteWithContext,
  useLocation,
  useRouter,
  HeadContent,
  type ErrorComponentProps,
} from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { useEffect, type ReactNode } from "react";

import { AppShell, OperatorShell } from "../components/layout/app-shell";
import {
  isOperatorPath,
  isOperatorPublicPath,
  operatorMeQuery,
  operatorSignedOutReason,
} from "../lib/operator-api";
import { meQuery } from "../lib/password-reset-api";
import { isPublicPath, signedOutReason } from "../lib/session";
import { sendToSignIn } from "../router";

import { reportLovableError } from "../lib/lovable-error-reporting";

function NotFoundComponent() {
  return (
    <div className="flex min-h-[70vh] flex-1 items-center justify-center px-4">
      <div className="max-w-md text-center">
        <h1 className="text-7xl font-bold text-foreground">404</h1>
        <h2 className="mt-4 text-xl font-semibold text-foreground">Page not found</h2>
        <p className="mt-2 text-sm text-muted-foreground">
          The page you're looking for doesn't exist or has been moved.
        </p>
        <div className="mt-6">
          <Link
            to="/"
            className="inline-flex items-center justify-center rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground transition-colors hover:bg-primary/90"
          >
            Go home
          </Link>
        </div>
      </div>
    </div>
  );
}

function ErrorComponent({ error, reset }: ErrorComponentProps) {
  console.error(error);
  const router = useRouter();
  useEffect(() => {
    reportLovableError(error, { boundary: "tanstack_root_error_component" });
  }, [error]);

  return (
    <div className="flex min-h-screen items-center justify-center bg-background px-4">
      <div className="max-w-md text-center">
        <h1 className="text-xl font-semibold tracking-tight text-foreground">
          This page didn't load
        </h1>
        <p className="mt-2 text-sm text-muted-foreground">
          Something went wrong on our end. You can try refreshing or head back home.
        </p>
        <div className="mt-6 flex flex-wrap justify-center gap-2">
          <button
            onClick={() => {
              router.invalidate();
              reset();
            }}
            className="inline-flex items-center justify-center rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground transition-colors hover:bg-primary/90"
          >
            Try again
          </button>
          <a
            href="/"
            className="inline-flex items-center justify-center rounded-md border border-input bg-background px-4 py-2 text-sm font-medium text-foreground transition-colors hover:bg-accent"
          >
            Go home
          </a>
        </div>
      </div>
    </div>
  );
}

export const Route = createRootRouteWithContext<{ queryClient: QueryClient }>()({
  // charset, viewport and the icon are static in index.html; each page sets its own title.
  head: () => ({
    meta: [
      { title: "Salesforce Prod Deployment Helper" },
      {
        name: "description",
        content: "Checks a Salesforce release before it ships to production.",
      },
    ],
  }),
  component: RootComponent,
  notFoundComponent: NotFoundComponent,
  errorComponent: ErrorComponent,
});

function RootComponent() {
  return (
    <>
      <HeadContent />
      <Gate>
        {/* Required: nested routes render here. Removing <Outlet /> breaks all child routes. */}
        <Outlet />
      </Gate>
    </>
  );
}

/** The operator console and the customer app never share a session, a gate or a frame. */
function Gate({ children }: { children: ReactNode }) {
  const operator = useLocation({ select: (location) => isOperatorPath(location.pathname) });
  return operator ? (
    <OperatorGate>{children}</OperatorGate>
  ) : (
    <SignedInGate>{children}</SignedInGate>
  );
}

/** Console pages need an operator session; a customer session, admins included, is refused by the API. */
function OperatorGate({ children }: { children: ReactNode }) {
  const pathname = useLocation({ select: (location) => location.pathname });
  const needsSession = !isOperatorPublicPath(pathname);
  const me = useQuery({ ...operatorMeQuery, enabled: needsSession });
  const signedOut = operatorSignedOutReason(me.error) !== null;
  useEffect(() => {
    if (needsSession && signedOut) sendToSignIn(me.error);
  }, [needsSession, signedOut, me.error, pathname]);
  if (!needsSession) return children;
  if (me.isPending) {
    return (
      <p
        role="status"
        className="flex min-h-svh items-center justify-center p-8 text-sm text-muted-foreground"
      >
        Checking your operator sign-in…
      </p>
    );
  }
  if (signedOut) return null;
  return <OperatorShell>{children}</OperatorShell>;
}

/** Every page except sign-in, invitation and password reset needs a session; the API decides. */
function SignedInGate({ children }: { children: ReactNode }) {
  const pathname = useLocation({ select: (location) => location.pathname });
  const needsSession = !isPublicPath(pathname);
  const me = useQuery({ ...meQuery, enabled: needsSession });
  const signedOut = signedOutReason(me.error) !== null;
  useEffect(() => {
    if (needsSession && signedOut) sendToSignIn(me.error);
  }, [needsSession, signedOut, me.error, pathname]);
  if (needsSession && me.isPending) {
    return (
      <p
        role="status"
        className="flex min-h-svh items-center justify-center p-8 text-sm text-muted-foreground"
      >
        Checking your sign-in…
      </p>
    );
  }
  // An unreachable API is not "signed out": let the page explain what failed.
  if (needsSession && signedOut) return null;
  // Signed-in pages share the app frame; sign-in, invitation and reset bring their own.
  return needsSession ? <AppShell>{children}</AppShell> : children;
}
