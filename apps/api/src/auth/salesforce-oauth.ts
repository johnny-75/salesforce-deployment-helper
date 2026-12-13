import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { Logger } from '@nestjs/common';
import { type OrgType, SALESFORCE_OAUTH_SCOPES } from '@sfdh/types';

/**
 * Salesforce OAuth 2.0 web server flow with PKCE, the auth module's part of connecting an org:
 * build the authorize URL and exchange the authorization code for a refresh token. Nothing here
 * calls Salesforce's data or metadata APIs; the worker does that with the stored refresh token.
 */

export interface SalesforceOAuthConfig {
  /** Consumer key of the connected app or external client app. Null: connecting orgs is off. */
  clientId: string | null;
  /** Consumer secret. Optional: an app set up for PKCE without a secret works without it. */
  clientSecret: string | null;
  /** OAuth host for production orgs (default https://login.salesforce.com). */
  productionLoginUrl: string;
  /** OAuth host for sandboxes (default https://test.salesforce.com). */
  sandboxLoginUrl: string;
  /** Registered as the callback URL in the connected app. */
  callbackUrl: string;
  /** Tests only: accept plain-http hosts on 127.0.0.1 / localhost. */
  allowHttp: boolean;
}

export const SALESFORCE_OAUTH_CONFIG = Symbol('SALESFORCE_OAUTH_CONFIG');

export const SALESFORCE_CALLBACK_PATH = '/v1/org-connections/oauth/callback';

const TOKEN_TIMEOUT_MS = 15_000;

/** A problem connecting an org, shown on the web app's page with its cause and next step. */
export class OrgConnectError extends Error {
  constructor(
    readonly code: string,
    override readonly cause: string,
    readonly fix: string,
  ) {
    super(cause);
    this.name = 'OrgConnectError';
  }
}

/** Drops trailing slashes. A loop, not /\/+$/, which is quadratic on long runs of slashes. */
function trimUrl(value: string): string {
  let end = value.length;
  while (end > 0 && value[end - 1] === '/') end -= 1;
  return value.slice(0, end);
}

export function loadSalesforceOAuthConfig(
  apiPublicUrl: string,
  env: NodeJS.ProcessEnv = process.env,
): SalesforceOAuthConfig {
  const allowHttp = env.NODE_ENV === 'test';
  const config: SalesforceOAuthConfig = {
    clientId: env.SALESFORCE_CLIENT_ID?.trim() || null,
    clientSecret: env.SALESFORCE_CLIENT_SECRET?.trim() || null,
    productionLoginUrl: trimUrl(env.SALESFORCE_LOGIN_URL || 'https://login.salesforce.com'),
    sandboxLoginUrl: trimUrl(env.SALESFORCE_SANDBOX_LOGIN_URL || 'https://test.salesforce.com'),
    callbackUrl: `${apiPublicUrl}${SALESFORCE_CALLBACK_PATH}`,
    allowHttp,
  };
  for (const url of [config.productionLoginUrl, config.sandboxLoginUrl]) {
    if (!isSalesforceHost(url, allowHttp)) {
      throw new Error(`Salesforce login URL ${url} is not an https Salesforce host.`);
    }
  }
  if (!config.clientId && env.NODE_ENV !== 'test') {
    new Logger('SalesforceOAuth').warn(
      'SALESFORCE_CLIENT_ID is not set; connecting Salesforce orgs is turned off.',
    );
  }
  return config;
}

/** Salesforce-owned hosts the app will send an authorization code (and client secret) to. */
const SALESFORCE_HOST = /^(?:[a-z0-9-]+\.)*(?:salesforce\.com|force\.com|cloudforce\.com)$/;

/** A My Domain login host, e.g. acme.my.salesforce.com or acme--uat.sandbox.my.salesforce.com. */
const MY_DOMAIN_HOST =
  /^[a-z0-9][a-z0-9-]{0,79}(?:\.(sandbox|develop|scratch|demo|trailblaze))?\.my\.salesforce\.com$/;

export function isSalesforceHost(url: string, allowHttp = false): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (parsed.username || parsed.password || parsed.search || parsed.hash) return false;
  if (parsed.pathname !== '/' && parsed.pathname !== '') return false;
  if (allowHttp && parsed.protocol === 'http:') {
    return parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost';
  }
  return parsed.protocol === 'https:' && !parsed.port && SALESFORCE_HOST.test(parsed.hostname);
}

/**
 * The OAuth host to send the user to. A My Domain is used as given (orgs that block
 * login.salesforce.com need it); otherwise production orgs use login.salesforce.com and
 * sandboxes test.salesforce.com.
 */
export function resolveLoginUrl(
  config: SalesforceOAuthConfig,
  orgType: OrgType,
  myDomain: string | undefined,
): string {
  if (!myDomain) {
    return orgType === 'sandbox' ? config.sandboxLoginUrl : config.productionLoginUrl;
  }
  const host = trimUrl(
    myDomain
      .trim()
      .toLowerCase()
      .replace(/^https:\/\//, ''),
  );
  const match = MY_DOMAIN_HOST.exec(host);
  if (!match) {
    throw new OrgConnectError(
      'my_domain_invalid',
      `${myDomain} is not a Salesforce My Domain login address.`,
      'Enter the address from Setup → My Domain, like acme.my.salesforce.com or acme--uat.sandbox.my.salesforce.com, or leave it empty.',
    );
  }
  const sandboxDomain = match[1] === 'sandbox';
  if (sandboxDomain !== (orgType === 'sandbox')) {
    throw new OrgConnectError(
      'my_domain_type_mismatch',
      sandboxDomain
        ? `${host} is a sandbox address, but you chose a production org.`
        : `${host} is not a sandbox address, but you chose a sandbox.`,
      'Choose the org type that matches the address, or correct the address.',
    );
  }
  return `https://${host}`;
}

export interface Pkce {
  verifier: string;
  challenge: string;
}

export function createPkce(): Pkce {
  const verifier = randomBytes(48).toString('base64url');
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  return { verifier, challenge };
}

export function authorizeUrl(
  config: SalesforceOAuthConfig,
  loginUrl: string,
  state: string,
  codeChallenge: string,
): string {
  if (!config.clientId) throw notConfigured();
  const params = new URLSearchParams({
    response_type: 'code',
    client_id: config.clientId,
    redirect_uri: config.callbackUrl,
    scope: SALESFORCE_OAUTH_SCOPES.join(' '),
    state,
    code_challenge: codeChallenge,
    code_challenge_method: 'S256',
    // Always show the login page, so the admin can pick the integration user rather than
    // silently reusing whoever is signed in to Salesforce in this browser.
    prompt: 'login consent',
  });
  return `${loginUrl}/services/oauth2/authorize?${params.toString()}`;
}

export function notConfigured(): OrgConnectError {
  return new OrgConnectError(
    'salesforce_not_configured',
    'Connecting Salesforce orgs is not set up on this server.',
    'Ask whoever runs this deployment to create the Salesforce connected app and set SALESFORCE_CLIENT_ID (see the runbook).',
  );
}

/** What the code exchange yields. The access token is dropped: only the worker calls Salesforce. */
export interface SalesforceGrant {
  refreshToken: string;
  instanceUrl: string;
  /** 18-character org ID (00D…). */
  orgId: string;
  /** 18-character user ID (005…). */
  userId: string;
  scopes: string[];
}

interface TokenResponse {
  access_token?: unknown;
  refresh_token?: unknown;
  instance_url?: unknown;
  id?: unknown;
  issued_at?: unknown;
  signature?: unknown;
  scope?: unknown;
  error?: unknown;
  error_description?: unknown;
}

/** The identity URL is https://<login host>/id/<org ID>/<user ID>. */
const IDENTITY_PATH = /\/id\/(00D[0-9A-Za-z]{15})\/(005[0-9A-Za-z]{15})\/?$/;

/** Exchanges an authorization code (with its PKCE verifier) for tokens and checks the answer. */
export async function exchangeCode(
  config: SalesforceOAuthConfig,
  loginUrl: string,
  code: string,
  codeVerifier: string,
  fetchFn: typeof fetch = fetch,
): Promise<SalesforceGrant> {
  if (!config.clientId) throw notConfigured();
  if (!isSalesforceHost(loginUrl, config.allowHttp)) throw invalidResponse('login host');
  const body = new URLSearchParams({
    grant_type: 'authorization_code',
    code,
    client_id: config.clientId,
    redirect_uri: config.callbackUrl,
    code_verifier: codeVerifier,
  });
  if (config.clientSecret) body.set('client_secret', config.clientSecret);

  let response: Response;
  let json: TokenResponse;
  try {
    response = await fetchFn(`${loginUrl}/services/oauth2/token`, {
      method: 'POST',
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
        accept: 'application/json',
      },
      body,
      redirect: 'error',
      signal: AbortSignal.timeout(TOKEN_TIMEOUT_MS),
    });
    json = (await response.json()) as TokenResponse;
  } catch {
    throw new OrgConnectError(
      'salesforce_unreachable',
      'Salesforce could not be reached to finish connecting the org.',
      'Try connecting again in a few minutes. Check status.salesforce.com if it keeps happening.',
    );
  }
  if (!response.ok || typeof json.error === 'string') {
    throw tokenError(String(json.error ?? response.status), json.error_description);
  }

  const refreshToken = json.refresh_token;
  if (typeof refreshToken !== 'string' || refreshToken === '') {
    throw new OrgConnectError(
      'refresh_token_missing',
      'Salesforce did not issue a refresh token, so the app could not keep the connection.',
      'Ask a Salesforce admin to add the "Perform requests at any time (refresh_token, offline_access)" scope to the connected app, then connect again.',
    );
  }
  const instanceUrl = typeof json.instance_url === 'string' ? trimUrl(json.instance_url) : '';
  if (!isSalesforceHost(instanceUrl, config.allowHttp)) throw invalidResponse('instance URL');
  const identity = typeof json.id === 'string' ? IDENTITY_PATH.exec(json.id) : null;
  if (!identity?.[1] || !identity[2]) throw invalidResponse('identity URL');
  if (config.clientSecret && !validSignature(config.clientSecret, json)) {
    throw invalidResponse('signature');
  }
  const scopes = typeof json.scope === 'string' ? json.scope.split(/\s+/).filter(Boolean) : [];
  if (scopes.length > 0 && !scopes.includes('api')) {
    throw new OrgConnectError(
      'api_scope_missing',
      'Salesforce did not grant API access to the app.',
      'Ask a Salesforce admin to add the "Manage user data via APIs (api)" scope to the connected app, then connect again.',
    );
  }
  return { refreshToken, instanceUrl, orgId: identity[1], userId: identity[2], scopes };
}

/** Salesforce signs `id + issued_at` with the consumer secret (HMAC-SHA256, base64). */
function validSignature(secret: string, json: TokenResponse): boolean {
  if (typeof json.signature !== 'string' || typeof json.id !== 'string') return false;
  if (typeof json.issued_at !== 'string') return false;
  const expected = createHmac('sha256', secret)
    .update(json.id + json.issued_at)
    .digest();
  const given = Buffer.from(json.signature, 'base64');
  return given.length === expected.length && timingSafeEqual(given, expected);
}

function invalidResponse(what: string): OrgConnectError {
  return new OrgConnectError(
    'salesforce_response_invalid',
    `Salesforce's answer could not be verified (${what}).`,
    'Connect the org again. If it keeps happening, check that SALESFORCE_CLIENT_ID and SALESFORCE_CLIENT_SECRET belong to the same connected app.',
  );
}

function tokenError(error: string, description: unknown): OrgConnectError {
  const detail = typeof description === 'string' && description ? ` (${description})` : '';
  switch (error) {
    case 'invalid_grant':
      return new OrgConnectError(
        'authorization_code_invalid',
        `Salesforce did not accept the approval${detail}. It may have expired or already been used.`,
        'Click Connect org and approve again.',
      );
    case 'invalid_client_id':
    case 'invalid_client':
    case 'invalid_client_credentials':
      return new OrgConnectError(
        'connected_app_invalid',
        `Salesforce did not recognise this app's credentials${detail}.`,
        'Check SALESFORCE_CLIENT_ID and SALESFORCE_CLIENT_SECRET against the connected app. A new connected app can take up to 10 minutes to work in every org.',
      );
    case 'invalid_app_access':
    case 'inactive_user':
    case 'inactive_org':
      return new OrgConnectError(
        'salesforce_access_refused',
        `Salesforce refused access for this user or org${detail}.`,
        'Check that the user is active and allowed to use the connected app (its OAuth policies and assigned profiles or permission sets), then connect again.',
      );
    default:
      return new OrgConnectError(
        'salesforce_token_error',
        `Salesforce refused to issue tokens (${error})${detail}.`,
        'Connect the org again. If it keeps happening, ask a Salesforce admin to check the connected app’s OAuth settings.',
      );
  }
}

/** Maps the `error` Salesforce puts on the callback URL when the user does not approve. */
export function callbackError(error: string, description: string | undefined): OrgConnectError {
  const detail = description ? ` (${description})` : '';
  if (error === 'access_denied') {
    return new OrgConnectError(
      'access_denied',
      'The connection was not approved in Salesforce.',
      'Click Connect org again and choose Allow on the Salesforce page.',
    );
  }
  return new OrgConnectError(
    'salesforce_refused',
    `Salesforce refused the connection: ${error}${detail}.`,
    'Ask a Salesforce admin to check that the connected app is installed in this org and that your user may use it, then connect again.',
  );
}
