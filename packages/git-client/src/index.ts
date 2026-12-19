/**
 * Git provider client. GitHub (Octokit via a GitHub App) first; GitLab/Bitbucket later, behind
 * the same {@link GitProvider} interface. Only apps/worker may import this package.
 */
export {
  type GitInstallationInfo,
  type GitProvider,
  GitProviderError,
  type GitProviderName,
  type GitRepository,
  type GitRepositoryReader,
  type GitTreeFile,
} from './provider.js';
export {
  describeGitHubError,
  GITHUB_API_URL,
  type GitHubAppCredentials,
  GitHubAppProvider,
} from './github.js';
