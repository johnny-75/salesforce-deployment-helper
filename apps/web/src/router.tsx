import { MutationCache, QueryCache, QueryClient } from "@tanstack/react-query";
import { createRouter } from "@tanstack/react-router";
import type { ApiError } from "./lib/api-client";
import { isOperatorPath, isOperatorPublicPath, operatorSignedOutReason } from "./lib/operator-api";
import { isPublicPath, safeReturnTo, signedOutReason } from "./lib/session";
import { routeTree } from "./routeTree.gen";

// Any request the API refuses because the session ended sends the person to sign in.
export const queryClient = new QueryClient({
  queryCache: new QueryCache({ onError: (error) => sendToSignIn(error) }),
  mutationCache: new MutationCache({ onError: (error) => sendToSignIn(error) }),
});

export const router = createRouter({
  routeTree,
  context: { queryClient },
  scrollRestoration: true,
  defaultPreload: "intent",
  // Lets Query own freshness; set caching defaults on the QueryClient, not the router.
  defaultPreloadStaleTime: 0,
});

/** Opens the sign-in page with the API's reason and the page to come back to. */
export function sendToSignIn(error: unknown): void {
  const { pathname, href } = router.state.location;
  if (isOperatorPath(pathname)) return sendToOperatorSignIn(error, pathname);
  const reason = signedOutReason(error);
  if (!reason) return;
  if (isPublicPath(pathname)) return;
  const returnTo = safeReturnTo(href);
  const back = returnTo === "/" ? {} : { returnTo };
  const { reason: cause, nextStep: fix } = error as ApiError;
  void router.navigate({
    to: "/login",
    search:
      reason === "mfa_required" ? { ...back, mfa: true } : { ...back, error: reason, cause, fix },
    replace: true,
  });
}

/** The operator console has its own session and sign-in page; a customer session never opens it. */
function sendToOperatorSignIn(error: unknown, pathname: string): void {
  const reason = operatorSignedOutReason(error);
  if (!reason || isOperatorPublicPath(pathname)) return;
  const { reason: cause, nextStep: fix } = error as ApiError;
  void router.navigate({
    to: "/operator/login",
    search: reason === "mfa_required" ? { mfa: true } : { cause, fix },
    replace: true,
  });
}

declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router;
  }
}
