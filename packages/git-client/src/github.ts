import { createAppAuth } from '@octokit/auth-app';
import { Octokit } from '@octokit/rest';
import {
  type GitInstallationInfo,
  type GitProvider,
  GitProviderError,
  type GitRepository,
  type GitRepositoryReader,
  type GitTreeFile,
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

  openRepository(installationId: string, fullName: string): GitRepositoryReader {
    const [owner, repo] = repositoryName(fullName);
    return new GitHubRepositoryReader(
      this.#client(installationNumber(installationId)),
      owner,
      repo,
    );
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

function repositoryName(fullName: string): [string, string] {
  const match = /^([A-Za-z0-9_.-]{1,100})\/([A-Za-z0-9_.-]{1,100})$/.exec(fullName);
  if (!match?.[1] || !match[2]) throw new Error(`Not a GitHub repository name: ${fullName}`);
  return [match[1], match[2]];
}

/**
 * One repository, read with one Octokit client: the installation token is minted on the first call
 * and reused for the rest (Octokit refreshes it if a long job outlives it).
 */
class GitHubRepositoryReader implements GitRepositoryReader {
  constructor(
    private readonly octokit: Octokit,
    private readonly owner: string,
    private readonly repo: string,
  ) {}

  async branchHead(branch: string): Promise<string | null> {
    try {
      const { data } = await this.octokit.rest.repos.getBranch({
        owner: this.owner,
        repo: this.repo,
        branch,
      });
      return data.commit.sha;
    } catch (err) {
      if (statusOf(err) === 404) return null;
      throw describeRepositoryError(err);
    }
  }

  async resolveCommit(sha: string): Promise<string | null> {
    if (!/^[0-9a-f]{4,40}$/i.test(sha)) return null;
    try {
      // The `sha` media type answers with the full SHA as text, without the commit's file list.
      const { data } = await this.octokit.rest.repos.getCommit({
        owner: this.owner,
        repo: this.repo,
        ref: sha,
        mediaType: { format: 'sha' },
      });
      const full = String(data).trim();
      return /^[0-9a-f]{40}$/i.test(full) ? full.toLowerCase() : null;
    } catch (err) {
      // 422: "No commit found for SHA"; 404: unknown ref. Both mean the same to the user.
      const status = statusOf(err);
      if (status === 404 || status === 422) return null;
      throw describeRepositoryError(err);
    }
  }

  async listFiles(commitSha: string): Promise<GitTreeFile[]> {
    try {
      const { data } = await this.octokit.rest.git.getTree({
        owner: this.owner,
        repo: this.repo,
        tree_sha: commitSha,
        recursive: 'true',
      });
      if (data.truncated) {
        throw new GitProviderError(
          'repository_too_large',
          'GitHub could not list every file of the commit: its tree has more than 100,000 files or 7 MB of entries.',
          'Split the Salesforce metadata into its own repository, or contact support so we can read the commit another way.',
          false,
        );
      }
      return data.tree
        .filter((entry) => entry.type === 'blob' && entry.path && entry.sha)
        .map((entry) => ({ path: entry.path as string, sha: entry.sha as string }));
    } catch (err) {
      if (statusOf(err) === 404) {
        throw new GitProviderError(
          'commit_not_found',
          `GitHub has no commit ${commitSha.slice(0, 12)} in ${this.owner}/${this.repo}.`,
          'Check that the commit was pushed and was not removed by a force push, then build again.',
          false,
        );
      }
      throw describeRepositoryError(err);
    }
  }

  async readFile(commitSha: string, path: string): Promise<string | null> {
    try {
      const { data } = await this.octokit.rest.repos.getContent({
        owner: this.owner,
        repo: this.repo,
        path,
        ref: commitSha,
        mediaType: { format: 'raw' },
      });
      // A folder at that path answers with a JSON listing instead of text.
      return typeof data === 'string' ? data : null;
    } catch (err) {
      if (statusOf(err) === 404) return null;
      throw describeRepositoryError(err);
    }
  }
}

/** Like {@link describeGitHubError}, for calls on a repository the installation should read. */
function describeRepositoryError(err: unknown): GitProviderError {
  const status = statusOf(err);
  const message = err instanceof Error ? err.message : String(err);
  if (status === 403 && !/rate limit|suspended/i.test(message)) {
    return new GitProviderError(
      'repository_not_accessible',
      'The GitHub App is not allowed to read this repository’s code.',
      'Ask an owner of the GitHub account to give the app access to the repository with Contents: read (Repositories → Manage on GitHub).',
      false,
    );
  }
  return describeGitHubError(err);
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
