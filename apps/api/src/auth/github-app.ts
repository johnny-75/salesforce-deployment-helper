import { createHmac, timingSafeEqual } from 'node:crypto';
import { Logger } from '@nestjs/common';

/**
 * The GitHub App, the auth module's part: build the install URL, verify that the person who
 * installed the app may see the installation (an OAuth code exchange, as for Salesforce), and
 * verify webhook signatures. Nothing here reads repositories; the worker does that with an
 * installation token it mints per job.
 */

export interface GitHubAppConfig {
  /** The app's URL name (github.com/apps/<slug>). Null: installing is off. */
  slug: string | null;
  /** The app's OAuth client ID and secret, used once per install to verify the installer. */
  clientId: string | null;
  clientSecret: string | null;
  /** Webhook secret set in the app's settings. Null: webhooks are refused. */
  webhookSecret: string | null;
  /** https://github.com, or a GitHub Enterprise Server host. */
  webUrl: string;
  /** https://api.github.com, or https://<host>/api/v3 for GitHub Enterprise Server. */
  apiUrl: string;
  /** Registered as the app's Callback URL. */
  callbackUrl: string;
  /** Tests only: accept plain-http hosts on 127.0.0.1 / localhost. */
  allowHttp: boolean;
}

export const GITHUB_APP_CONFIG = Symbol('GITHUB_APP_CONFIG');

export const GITHUB_CALLBACK_PATH = '/v1/git-installations/github/callback';

const REQUEST_TIMEOUT_MS = 15_000;
/** /user/installations lists installations of this app the user can see; 10 pages of 100 is plenty. */
const MAX_INSTALLATION_PAGES = 10;
const API_VERSION = '2022-11-28';

/** A problem installing the app, shown on the web app's page with its cause and next step. */
export class GitConnectError extends Error {
  constructor(
    readonly code: string,
    override readonly cause: string,
    readonly fix: string,
  ) {
    super(cause);
    this.name = 'GitConnectError';
  }
}

/** Drops trailing slashes. A loop, not /\/+$/, which is quadratic on long runs of slashes. */
function trimUrl(value: string): string {
  let end = value.length;
  while (end > 0 && value[end - 1] === '/') end -= 1;
  return value.slice(0, end);
}

function validBaseUrl(url: string, allowHttp: boolean): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (parsed.username || parsed.password || parsed.search || parsed.hash) return false;
  if (allowHttp && parsed.protocol === 'http:') {
    return parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost';
  }
  return parsed.protocol === 'https:';
}

export function loadGitHubAppConfig(
  apiPublicUrl: string,
  env: NodeJS.ProcessEnv = process.env,
): GitHubAppConfig {
  const allowHttp = env.NODE_ENV === 'test';
  const config: GitHubAppConfig = {
    slug: env.GITHUB_APP_SLUG?.trim() || null,
    clientId: env.GITHUB_APP_CLIENT_ID?.trim() || null,
    clientSecret: env.GITHUB_APP_CLIENT_SECRET?.trim() || null,
    webhookSecret: env.GITHUB_WEBHOOK_SECRET?.trim() || null,
    webUrl: trimUrl(env.GITHUB_URL?.trim() || 'https://github.com'),
    apiUrl: trimUrl(env.GITHUB_API_URL?.trim() || 'https://api.github.com'),
    callbackUrl: `${apiPublicUrl}${GITHUB_CALLBACK_PATH}`,
    allowHttp,
  };
  for (const url of [config.webUrl, config.apiUrl]) {
    if (!validBaseUrl(url, allowHttp)) throw new Error(`GitHub URL ${url} is not an https URL.`);
  }
  if (config.slug && !/^[a-z0-9][a-z0-9-]{0,99}$/i.test(config.slug)) {
    throw new Error(`GITHUB_APP_SLUG ${config.slug} is not a GitHub App URL name.`);
  }
  if (env.NODE_ENV !== 'test') {
    const logger = new Logger('GitHubApp');
    if (!installConfigured(config)) {
      logger.warn(
        'GITHUB_APP_SLUG, GITHUB_APP_CLIENT_ID or GITHUB_APP_CLIENT_SECRET is not set; installing the GitHub App is turned off.',
      );
    }
    if (!config.webhookSecret) {
      logger.warn('GITHUB_WEBHOOK_SECRET is not set; GitHub webhooks are refused.');
    }
  }
  return config;
}

export function installConfigured(config: GitHubAppConfig): boolean {
  return Boolean(config.slug && config.clientId && config.clientSecret);
}

export function notConfigured(): GitConnectError {
  return new GitConnectError(
    'github_not_configured',
    'Connecting GitHub repositories is not set up on this server.',
    'Ask whoever runs this deployment to register the GitHub App and set GITHUB_APP_SLUG, GITHUB_APP_CLIENT_ID and GITHUB_APP_CLIENT_SECRET (see the runbook).',
  );
}

/** Where to send the browser to install the app. GitHub passes `state` back to the callback. */
export function installUrl(config: GitHubAppConfig, state: string): string {
  if (!config.slug) throw notConfigured();
  const params = new URLSearchParams({ state });
  return `${config.webUrl}/apps/${encodeURIComponent(config.slug)}/installations/new?${params.toString()}`;
}

/** The installation as the installing user sees it. */
export interface VerifiedInstallation {
  id: string;
  accountLogin: string;
  accountType: 'Organization' | 'User';
  repositorySelection: 'all' | 'selected';
}

const unreachable = () =>
  new GitConnectError(
    'github_unreachable',
    'GitHub could not be reached to finish installing the app.',
    'Try again in a few minutes. Check www.githubstatus.com if it keeps happening.',
  );

async function request(
  fetchFn: typeof fetch,
  url: string,
  init: RequestInit,
): Promise<{ status: number; json: Record<string, unknown> }> {
  try {
    const response = await fetchFn(url, {
      ...init,
      redirect: 'error',
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    const text = await response.text();
    const json = text ? (JSON.parse(text) as Record<string, unknown>) : {};
    return { status: response.status, json };
  } catch {
    throw unreachable();
  }
}

/**
 * Exchanges the OAuth code GitHub adds to the callback (the app asks for user authorization
 * during installation) for a user token. The token is used to verify the installer, then revoked.
 */
export async function exchangeUserCode(
  config: GitHubAppConfig,
  code: string,
  fetchFn: typeof fetch = fetch,
): Promise<string> {
  if (!config.clientId || !config.clientSecret) throw notConfigured();
  const { status, json } = await request(fetchFn, `${config.webUrl}/login/oauth/access_token`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify({
      client_id: config.clientId,
      client_secret: config.clientSecret,
      code,
    }),
  });
  // GitHub answers 200 with an `error` field for a bad code.
  if (typeof json.error === 'string' || status >= 400) {
    const error = String(json.error ?? status);
    if (error === 'bad_verification_code') {
      throw new GitConnectError(
        'authorization_code_invalid',
        'GitHub did not accept the approval. It may have expired or already been used.',
        'Click Install GitHub App and finish on GitHub again.',
      );
    }
    if (error === 'incorrect_client_credentials') {
      throw new GitConnectError(
        'github_app_credentials_invalid',
        'GitHub did not recognise this app’s client ID and secret.',
        'Whoever runs this deployment should check GITHUB_APP_CLIENT_ID and GITHUB_APP_CLIENT_SECRET against the GitHub App’s settings.',
      );
    }
    throw new GitConnectError(
      'github_token_error',
      `GitHub refused to verify the installation (${error}).`,
      'Install the app again. If it keeps happening, check the GitHub App’s settings in the runbook.',
    );
  }
  if (typeof json.access_token !== 'string' || json.access_token === '') {
    throw new GitConnectError(
      'github_response_invalid',
      'GitHub’s answer could not be verified.',
      'Install the app again. If it keeps happening, check the GitHub App’s settings in the runbook.',
    );
  }
  return json.access_token;
}

function userHeaders(token: string): Record<string, string> {
  return {
    authorization: `Bearer ${token}`,
    accept: 'application/vnd.github+json',
    'x-github-api-version': API_VERSION,
  };
}

/**
 * The installation, if the user behind `token` can see it (they installed it, or administer the
 * account). Null otherwise: an installation ID in a callback URL proves nothing by itself.
 */
export async function findUserInstallation(
  config: GitHubAppConfig,
  token: string,
  installationId: string,
  fetchFn: typeof fetch = fetch,
): Promise<VerifiedInstallation | null> {
  for (let page = 1; page <= MAX_INSTALLATION_PAGES; page += 1) {
    const { status, json } = await request(
      fetchFn,
      `${config.apiUrl}/user/installations?per_page=100&page=${page}`,
      { method: 'GET', headers: userHeaders(token) },
    );
    if (status >= 400) {
      throw status >= 500 ? unreachable() : invalidResponse();
    }
    const list = Array.isArray(json.installations) ? json.installations : [];
    for (const item of list as Record<string, unknown>[]) {
      if (String(item.id) !== installationId) continue;
      const account = (item.account ?? {}) as Record<string, unknown>;
      const login = typeof account.login === 'string' ? account.login : null;
      if (!login) throw invalidResponse();
      return {
        id: installationId,
        accountLogin: login,
        accountType: account.type === 'User' ? 'User' : 'Organization',
        repositorySelection: item.repository_selection === 'all' ? 'all' : 'selected',
      };
    }
    if (list.length < 100) return null;
  }
  return null;
}

/** Revokes the user token right after use. Best effort: it also expires on its own. */
export async function revokeUserToken(
  config: GitHubAppConfig,
  token: string,
  fetchFn: typeof fetch = fetch,
): Promise<void> {
  if (!config.clientId || !config.clientSecret) return;
  const basic = Buffer.from(`${config.clientId}:${config.clientSecret}`).toString('base64');
  try {
    await request(fetchFn, `${config.apiUrl}/applications/${config.clientId}/token`, {
      method: 'DELETE',
      headers: {
        authorization: `Basic ${basic}`,
        accept: 'application/vnd.github+json',
        'content-type': 'application/json',
        'x-github-api-version': API_VERSION,
      },
      body: JSON.stringify({ access_token: token }),
    });
  } catch {
    // Expires by itself; nothing was stored.
  }
}

function invalidResponse(): GitConnectError {
  return new GitConnectError(
    'github_response_invalid',
    'GitHub’s answer could not be verified.',
    'Install the app again. If it keeps happening, check the GitHub App’s settings in the runbook.',
  );
}

/** Checks `X-Hub-Signature-256` (HMAC-SHA256 of the raw body with the webhook secret). */
export function validWebhookSignature(
  secret: string,
  rawBody: Buffer,
  header: string | undefined,
): boolean {
  if (!header?.startsWith('sha256=')) return false;
  const given = Buffer.from(header.slice('sha256='.length), 'hex');
  const expected = createHmac('sha256', secret).update(rawBody).digest();
  return given.length === expected.length && timingSafeEqual(given, expected);
}
