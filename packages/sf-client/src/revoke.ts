import { SalesforceError } from './errors.js';

export type RevokeOutcome =
  /** Salesforce revoked the token (and every access token issued from it). */
  | 'revoked'
  /** Salesforce no longer knew the token: already revoked or expired. Nothing left to revoke. */
  | 'already_invalid';

/** The one thing revoking needs; `fetch` in production, a stub in tests. */
export type FetchLike = (url: string, init: RequestInit) => Promise<Response>;

export const REVOKE_TIMEOUT_MS = 30_000;

/**
 * Revokes a refresh token at the org's OAuth host (`POST /services/oauth2/revoke`). Revoking a
 * refresh token also revokes the access tokens issued with it, so the app loses all access to the
 * org. Needs no client credentials. Network failures and Salesforce outages throw, so the caller
 * can retry; the token never appears in what is thrown.
 */
export async function revokeRefreshToken(
  loginUrl: string,
  refreshToken: string,
  fetchImpl: FetchLike = fetch,
): Promise<RevokeOutcome> {
  const url = `${loginUrl.replace(/\/+$/, '')}/services/oauth2/revoke`;
  const res = await fetchImpl(url, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ token: refreshToken }).toString(),
    redirect: 'error',
    signal: AbortSignal.timeout(REVOKE_TIMEOUT_MS),
  });
  if (res.ok) return 'revoked';
  const body = await res.text().catch(() => '');
  // Salesforce answers 400 {"error":"invalid_token"} (or "unsupported_token_type") for a token it
  // does not know, which is what an already revoked or expired token is.
  if (res.status === 400 && /invalid_token|unsupported_token_type/.test(body)) {
    return 'already_invalid';
  }
  if (res.status >= 500 || res.status === 429) {
    throw new SalesforceError({
      code: 'salesforce_unreachable',
      cause: `Salesforce did not revoke the app’s access (it answered HTTP ${res.status}).`,
      fix: 'The app tries again automatically. Check status.salesforce.com if it keeps happening.',
      retryable: true,
    });
  }
  throw new SalesforceError({
    code: 'revoke_refused',
    cause: `Salesforce refused to revoke the app’s access (HTTP ${res.status}).`,
    fix: 'The app tries again every 6 hours. To cut access now, a Salesforce admin can revoke it in Setup → Connected Apps OAuth Usage.',
    retryable: false,
  });
}
