import { ApiError } from "./api-client";

/** Pages a signed-out person may open: sign-in, invitation and password reset. */
export function isPublicPath(pathname: string): boolean {
  return (
    pathname === "/login" ||
    pathname.startsWith("/invite/") ||
    pathname.startsWith("/reset-password/")
  );
}

/** Where to land after sign-in: only a plain path inside this app, otherwise the home page. */
export function safeReturnTo(value: unknown): string {
  if (typeof value !== "string" || !value.startsWith("/")) return "/";
  const hasControlCharacter = [...value].some((character) => character.charCodeAt(0) < 32);
  if (value.startsWith("//") || value.includes("\\") || hasControlCharacter) return "/";
  const path = value.split(/[?#]/)[0] ?? "";
  // The operator console has its own sign-in; a customer sign-in never lands there.
  if (path === "/operator" || path.startsWith("/operator/")) return "/";
  return isPublicPath(path) ? "/" : value;
}

/**
 * Why the API says this person must sign in, or null for any other failure.
 * `mfa_required` means the password was accepted and only the code step is left.
 */
export function signedOutReason(error: unknown): "unauthenticated" | "mfa_required" | null {
  if (!(error instanceof ApiError) || error.status !== 401) return null;
  return error.code === "unauthenticated" || error.code === "mfa_required" ? error.code : null;
}

/** The SSO start address with the page to come back to; a full-page navigation, never fetch. */
export function ssoUrlWithReturn(startUrl: string, returnTo: string, origin: string): string {
  const url = new URL(startUrl, origin);
  if (returnTo !== "/") url.searchParams.set("returnTo", returnTo);
  return url.toString();
}
