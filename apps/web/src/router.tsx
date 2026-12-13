import { MutationCache, QueryCache, QueryClient } from "@tanstack/react-query";
import { createRouter } from "@tanstack/react-router";
import type { ApiError } from "./lib/api-client";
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
  const reason = signedOutReason(error);
  if (!reason) return;
  const { pathname, href } = router.state.location;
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

declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router;
  }
}
