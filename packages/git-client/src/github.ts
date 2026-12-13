import { createAppAuth } from '@octokit/auth-app';
import { Octokit } from '@octokit/rest';
import {
  type GitInstallationInfo,
  type GitProvider,
  GitProviderError,
  type GitRepository,
} from './provider.js';

/** The GitHub App the worker signs in as. The private key comes from Secrets Manager. */
export interface GitHubAppCredentials {
  /** The App ID (a number, from the app's settings page). */
  appId: string;
  /** The app's PEM private key. Literal `\n` sequences (one-line env vars) are accepted. */
  privateKey: string;
  /** REST API base URL. Default https://api.github.com; GitHub Enterprise Server uses https://<host>/api/v3. */
  apiUrl?: string | undefined;
}

export const GITHUB_API_URL = 'https://api.github.com';

const REQUEST_TIMEOUT_MS = 20_000;

/** Drops trailing slashes. A loop, not /\/+$/, which is quadratic on long runs of slashes. */
function trimUrl(value: string): string {
  let end = value.length;
  while (end > 0 && value[end - 1] === '/') end -= 1;
  return value.slice(0, end);
}

const silent = { debug() {}, info() {}, warn() {}, error() {} };

function installationNumber(id: string): number {
  if (!/^[0-9]{1,15}$/.test(id)) throw new Error(`Not a GitHub installation ID: ${id}`);
  return Number(id);
}

/**
 * GitHub through a GitHub App. App-level calls are signed with a JWT from the private key;
 * repository calls use an installation token minted for the call and discarded with it (Octokit
 * keeps it in memory only, inside the client created for that call).
 */
export class GitHubAppProvider implements GitProvider {
  readonly name = 'github' as const;
  readonly #appId: number;
  readonly #privateKey: string;
  readonly #apiUrl: string;
  readonly #fetch: typeof fetch;

  constructor(credentials: GitHubAppCredentials, options: { fetch?: typeof fetch } = {}) {
    if (!/^[0-9]+$/.test(credentials.appId)) throw new Error('GITHUB_APP_ID must be a number.');
    this.#appId = Number(credentials.appId);
    this.#privateKey = credentials.privateKey.replace(/\\n/g, '\n');
    this.#apiUrl = trimUrl(credentials.apiUrl || GITHUB_API_URL);
    const base = options.fetch ?? fetch;
    // A timeout per request (not per client), so listing many pages is not cut short.
    this.#fetch = (input, init) =>
      base(input, { ...init, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS), redirect: 'error' });
  }

  async getInstallation(installationId: string): Promise<GitInstallationInfo | null> {
    const octokit = this.#client();
    try {
      const { data } = await octokit.rest.apps.getInstallation({
        installation_id: installationNumber(installationId),
      });
      const account = (data.account ?? {}) as { login?: string; slug?: string; type?: string };
      return {
        id: String(data.id),
        accountLogin: account.login ?? account.slug ?? '',
        accountType: account.type === 'User' ? 'User' : 'Organization',
        repositorySelection: data.repository_selection === 'all' ? 'all' : 'selected',
        permissions: Object.fromEntries(
          Object.entries(data.permissions ?? {}).filter(([, level]) => typeof level === 'string'),
        ) as Record<string, string>,
        suspended: Boolean(data.suspended_at),
      };
    } catch (err) {
      if (statusOf(err) === 404) return null;
      throw describeGitHubError(err);
    }
  }

  async listRepositories(installationId: string): Promise<GitRepository[]> {
    const octokit = this.#client(installationNumber(installationId));
    try {
      const repos = await octokit.paginate(octokit.rest.apps.listReposAccessibleToInstallation, {
        per_page: 100,
      });
      return repos.map((repo) => ({
        id: String(repo.id),
        fullName: repo.full_name,
        defaultBranch: repo.default_branch,
        private: repo.private,
      }));
    } catch (err) {
      throw describeGitHubError(err);
    }
  }

  #client(installationId?: number): Octokit {
    return new Octokit({
      authStrategy: createAppAuth,
      auth: {
        appId: this.#appId,
        privateKey: this.#privateKey,
        ...(installationId !== undefined && { installationId }),
      },
      baseUrl: this.#apiUrl,
      log: silent,
      request: { fetch: this.#fetch },
    });
  }
}

function statusOf(err: unknown): number | undefined {
  const status = (err as { status?: unknown } | null)?.status;
  return typeof status === 'number' ? status : undefined;
}

/** Turns an Octokit error into a problem with a cause and next step. Never includes a token. */
export function describeGitHubError(err: unknown): GitProviderError {
  if (err instanceof GitProviderError) return err;
  const status = statusOf(err);
  const message = err instanceof Error ? err.message : String(err);
  if (status === 401 || /private key|secretOrPrivateKey|PEM|DECODER/i.test(message)) {
    return new GitProviderError(
      'github_app_credentials_invalid',
      'GitHub did not accept the app’s credentials, so the worker could not sign in as the GitHub App.',
      'Whoever runs this deployment should check that GITHUB_APP_ID and GITHUB_APP_PRIVATE_KEY belong to the same GitHub App, and that the key has not been deleted on GitHub.',
      false,
    );
  }
  if (status === 403 && /suspended/i.test(message)) {
    return new GitProviderError(
      'installation_suspended',
      'The GitHub App installation is suspended, so its repositories cannot be read.',
      'Ask an owner of the GitHub account to unsuspend the app under Settings → GitHub Apps.',
      false,
    );
  }
  if (status === 429 || (status === 403 && /rate limit/i.test(message))) {
    return new GitProviderError(
      'github_rate_limited',
      'GitHub’s API rate limit was reached.',
      'Wait a few minutes; the app retries on its own.',
      true,
    );
  }
  if (status === 404) {
    return new GitProviderError(
      'installation_not_found',
      'GitHub no longer knows this installation; the app was probably uninstalled.',
      'Install the GitHub App again from the Repositories page.',
      false,
    );
  }
  if (status === undefined || status >= 500) {
    return new GitProviderError(
      'github_unreachable',
      'GitHub could not be reached.',
      'Try again in a few minutes. Check www.githubstatus.com if it keeps happening.',
      true,
    );
  }
  return new GitProviderError(
    'github_error',
    `GitHub answered with an error (HTTP ${status}).`,
    'Try again. If it keeps happening, check the GitHub App’s settings and permissions.',
    false,
  );
}
