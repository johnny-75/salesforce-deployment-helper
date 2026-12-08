/**
 * Git provider client. GitHub (Octokit via a GitHub App) first; GitLab/Bitbucket later.
 * Only apps/worker may import this package. Implemented from SFDH-203 onwards.
 */
export type GitProviderName = 'github' | 'gitlab' | 'bitbucket';

export interface GitProvider {
  readonly name: GitProviderName;
}
