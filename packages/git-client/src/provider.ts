/**
 * The provider interface every Git host implements. GitHub (a GitHub App) first; GitLab and
 * Bitbucket plug in behind the same interface later, so the worker never branches on the host.
 */

export type GitProviderName = 'github' | 'gitlab' | 'bitbucket';

/** An app installation on an account, as the provider reports it. */
export interface GitInstallationInfo {
  /** The provider's installation ID, as text. */
  id: string;
  /** The account the app is installed on, e.g. "acme". */
  accountLogin: string;
  accountType: 'Organization' | 'User';
  /** `selected`: chosen repositories only. `all`: every repository of the account. */
  repositorySelection: 'all' | 'selected';
  /** Granted permissions, e.g. `{ contents: 'read', checks: 'write' }`. */
  permissions: Record<string, string>;
  suspended: boolean;
}

/** A repository the installation can read. */
export interface GitRepository {
  /** The provider's repository ID, as text (stable across renames). */
  id: string;
  /** "owner/name". */
  fullName: string;
  defaultBranch: string;
  private: boolean;
}

export interface GitProvider {
  readonly name: GitProviderName;
  /** The installation, or null when it no longer exists (uninstalled). */
  getInstallation(installationId: string): Promise<GitInstallationInfo | null>;
  /**
   * Every repository the installation can read. Signs in as the installation with a short-lived
   * token that lives only for this call.
   */
  listRepositories(installationId: string): Promise<GitRepository[]>;
  /**
   * Reads one repository's code. Every call through the reader shares one short-lived installation
   * token, so a job opens the repository once and drops the reader when it is done.
   */
  openRepository(installationId: string, fullName: string): GitRepositoryReader;
}

/** A file in a commit: repository path (posix, from the root) and Git blob SHA. */
export interface GitTreeFile {
  path: string;
  sha: string;
}

export interface GitRepositoryReader {
  /** The commit SHA the branch points at, or null when the branch does not exist. */
  branchHead(branch: string): Promise<string | null>;
  /** The full SHA of a commit given a full or short SHA, or null when there is no such commit. */
  resolveCommit(sha: string): Promise<string | null>;
  /** Every file of the commit (submodules and folders left out). */
  listFiles(commitSha: string): Promise<GitTreeFile[]>;
  /** A file's text at a commit, or null when the file does not exist there. */
  readFile(commitSha: string, path: string): Promise<string | null>;
}

/** A provider problem with a cause and next step; `retryable` problems are worth another try. */
export class GitProviderError extends Error {
  constructor(
    readonly code: string,
    override readonly cause: string,
    readonly fix: string,
    readonly retryable: boolean,
  ) {
    super(cause);
    this.name = 'GitProviderError';
  }
}
