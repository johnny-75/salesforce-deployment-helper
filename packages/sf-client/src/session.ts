import { Connection, OAuth2 } from 'jsforce';

/** API version used until a project sets its own (project settings choose the org's latest). */
export const DEFAULT_API_VERSION = '62.0';

/** The app's connected app (or external client app) credentials. */
export interface SalesforceAppCredentials {
  clientId: string;
  /** Optional: an app set up for PKCE without a secret refreshes without one. */
  clientSecret?: string | null;
}

export interface OrgSessionInput {
  /** The OAuth host the org was connected through (login, test or a My Domain). */
  loginUrl: string;
  instanceUrl: string;
  /** Decrypted for this job only; never store it on the job or return it. */
  refreshToken: string;
  apiVersion?: string;
  /**
   * Salesforce can rotate refresh tokens (connected app setting). Called with the new token so
   * the caller can store it; the old one stops working.
   */
  onRefreshTokenRotated?: (refreshToken: string) => Promise<void>;
}

/** The parts of Salesforce's token response the session reads. */
export interface TokenResponse {
  access_token: string;
  instance_url: string;
  refresh_token?: string;
}

/** A Salesforce session for one job. */
export interface OrgSession {
  connection: Connection;
  /** Resolves once every refresh token Salesforce rotated during the session has been stored. */
  rotationsSettled(): Promise<void>;
}

/**
 * Opens a Salesforce session for one job: exchanges the stored refresh token for a fresh access
 * token first, so every job starts with a valid session whatever happened since the last one.
 * If the access token expires mid-job (Salesforce answers 401), jsforce refreshes it again and
 * retries the call. Access tokens are never stored.
 */
export async function openOrgSession(
  app: SalesforceAppCredentials,
  input: OrgSessionInput,
): Promise<OrgSession> {
  const oauth2 = new OAuth2({
    loginUrl: input.loginUrl,
    clientId: app.clientId,
    ...(app.clientSecret && { clientSecret: app.clientSecret }),
    // Unused for refresh, but jsforce requires one.
    redirectUri: `${input.loginUrl}/services/oauth2/success`,
  });
  const first = (await oauth2.refreshToken(input.refreshToken)) as unknown as TokenResponse;
  let refreshToken = input.refreshToken;
  const rotations: Promise<void>[] = [];
  const rotated = (token: string | undefined) => {
    if (!token || token === refreshToken) return;
    refreshToken = token;
    const stored = input.onRefreshTokenRotated?.(token);
    if (stored) rotations.push(stored);
  };
  rotated(first.refresh_token);

  const connection = new Connection({
    oauth2,
    instanceUrl: first.instance_url || input.instanceUrl,
    accessToken: first.access_token,
    refreshToken,
    version: input.apiVersion ?? DEFAULT_API_VERSION,
  });
  connection.on('refresh', (_accessToken: string, res: Partial<TokenResponse> | undefined) => {
    rotated(res?.refresh_token);
  });
  return {
    connection,
    rotationsSettled: async () => {
      await Promise.all(rotations);
    },
  };
}
